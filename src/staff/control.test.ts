import { describe, it, expect } from "vitest";
import { parseStaffCommand, StaffController } from "./control";
import { OrderService } from "../orders/orderService";
import { MemoryOrderRepository } from "../orders/memoryOrderRepository";
import { FakeWhatsAppClient } from "../whatsapp/client";
import { PICKUP_ADDRESS, PICKUP_ZONE, type OrderDraft } from "../domain/order";
import { isDeliveryEnabled, setDeliveryEnabled } from "../config/delivery";
import { isBotPaused, resetBotPause } from "../bot/botPause";
import { effectiveCouriers, effectiveStaff, resetSettings, waitMinutes } from "../config/runtimeSettings";
import { findZone } from "../config/delivery";
import { delayText, isSoldOut } from "../config/menu";
import { MemorySessionStore } from "../sessions/sessionStore";
import { statusText } from "../domain/order";

function draft(): OrderDraft {
  return {
    items: [{ productId: "wings_12", name: "12 alitas BBQ", quantity: 1, unitPriceCop: 32000 }],
    customerName: "Ana", deliveryAddress: "Cra 70", zone: "laureles", deliveryFeeCop: 5000,
  };
}

describe("parseStaffCommand", () => {
  it("parses approve", () => {
    expect(parseStaffCommand("aprobar #12")).toEqual({ action: "approve", orderNumber: 12 });
  });
  it("parses reject with reason", () => {
    expect(parseStaffCommand("rechazar #7 sin cobertura")).toEqual({ action: "reject", orderNumber: 7, reason: "sin cobertura" });
  });
  it("returns null for non-commands", () => {
    expect(parseStaffCommand("hola equipo")).toBeNull();
  });
});

describe("StaffController.handle", () => {
  it("approves an order and notifies the customer", async () => {
    const repo = new MemoryOrderRepository();
    const orders = new OrderService(repo);
    const wa = new FakeWhatsAppClient();
    const order = await orders.confirm("57300", draft(), "cash"); // pending_review
    const ctrl = new StaffController(orders, wa);

    const handled = await ctrl.handle(`aprobar #${order.number}`, "cocina");
    expect(handled).toBe(true);
    expect((await repo.findById(order.id))?.status).toBe("approved");
    expect(wa.sent.some((m) => m.to === "57300" && m.kind === "text")).toBe(true);
  });

  it("rejects and includes the reason to the customer", async () => {
    const repo = new MemoryOrderRepository();
    const orders = new OrderService(repo);
    const wa = new FakeWhatsAppClient();
    const order = await orders.confirm("57300", draft(), "cash");
    const ctrl = new StaffController(orders, wa);

    await ctrl.handle(`rechazar #${order.number} pago no recibido`, "cocina");
    expect((await repo.findById(order.id))?.status).toBe("rejected");
    const msg = wa.sent.find((m) => m.to === "57300");
    expect(msg && msg.kind === "text" && msg.text.includes("pago no recibido")).toBe(true);
  });

  it("returns false for a non-command", async () => {
    const ctrl = new StaffController(new OrderService(new MemoryOrderRepository()), new FakeWhatsAppClient());
    expect(await ctrl.handle("buenas", "cocina")).toBe(false);
  });
});

describe("pickup orders and delivery switch", () => {
  function pickupDraft(): OrderDraft {
    return { ...draft(), deliveryAddress: PICKUP_ADDRESS, zone: PICKUP_ZONE, deliveryFeeCop: 0 };
  }

  it("approving a pickup order does not call the courier and tells the customer to wait for the ready notice", async () => {
    const orders = new OrderService(new MemoryOrderRepository());
    const wa = new FakeWhatsAppClient();
    const order = await orders.confirm("57300", pickupDraft(), "cash");
    const ctrl = new StaffController(orders, wa, { staffChatIds: ["cocina"], courierChatId: "57999", qrImagePath: "/qr.png", allowedSenders: "*", now: () => new Date() });
    await ctrl.handle(`aprobar #${order.number}`, "cocina");
    expect(wa.sent.some((m) => m.to === "57999")).toBe(false);
    const msg = wa.sent.find((m) => m.to === "57300");
    expect(msg && msg.kind === "text" && msg.text).toContain("te avisamos cuando esté listo");
  });

  it("listo #N tells the customer the order is ready to pick up", async () => {
    const orders = new OrderService(new MemoryOrderRepository());
    const wa = new FakeWhatsAppClient();
    const order = await orders.confirm("57300", pickupDraft(), "cash");
    const ctrl = new StaffController(orders, wa);
    await ctrl.handle(`aprobar #${order.number}`, "cocina");
    wa.sent.length = 0;
    expect(await ctrl.handle(`listo #${order.number}`, "cocina")).toBe(true);
    const msg = wa.sent.find((m) => m.to === "57300");
    expect(msg && msg.kind === "text" && msg.text).toContain("Ya puedes pasar");
  });

  it("listo marks the order as ready so the bot can report it", async () => {
    const repo = new MemoryOrderRepository();
    const orders = new OrderService(repo);
    const order = await orders.confirm("57300", pickupDraft(), "cash");
    const ctrl = new StaffController(orders, new FakeWhatsAppClient());
    await ctrl.handle(`aprobar #${order.number}`, "cocina");
    await ctrl.handle(`listo #${order.number}`, "cocina");
    expect((await repo.findById(order.id))?.status).toBe("ready");
  });

  it("entregado #N marks the order delivered and thanks the customer", async () => {
    const repo = new MemoryOrderRepository();
    const orders = new OrderService(repo);
    const wa = new FakeWhatsAppClient();
    const order = await orders.confirm("57300", draft(), "cash");
    const ctrl = new StaffController(orders, wa);
    await ctrl.handle(`aprobar #${order.number}`, "cocina");
    wa.sent.length = 0;
    expect(await ctrl.handle(`entregado #${order.number}`, "domiciliario")).toBe(true);
    expect((await repo.findById(order.id))?.status).toBe("delivered");
    expect(wa.sent.some((m) => m.to === "57300" && m.kind === "text" && m.text.includes("entregado"))).toBe(true);
  });

  it("listo refuses an order that is not approved yet", async () => {
    const orders = new OrderService(new MemoryOrderRepository());
    const wa = new FakeWhatsAppClient();
    const order = await orders.confirm("57300", pickupDraft(), "cash");
    const ctrl = new StaffController(orders, wa);
    await ctrl.handle(`listo #${order.number}`, "cocina");
    expect(wa.sent.some((m) => m.to === "57300")).toBe(false);
  });

  it("domicilio off / on switches delivery and confirms to staff", async () => {
    const wa = new FakeWhatsAppClient();
    const ctrl = new StaffController(new OrderService(new MemoryOrderRepository()), wa);
    try {
      expect(await ctrl.handle("domicilio off", "cocina")).toBe(true);
      expect(isDeliveryEnabled()).toBe(false);
      expect(await ctrl.handle("Domicilio ON", "cocina")).toBe(true);
      expect(isDeliveryEnabled()).toBe(true);
      expect(wa.sent.filter((m) => m.to === "cocina").length).toBe(2);
    } finally {
      setDeliveryEnabled(true);
    }
  });
});

describe("bot on/off commands", () => {
  it("parses the global and per-chat switches", () => {
    expect(parseStaffCommand("bot off")).toEqual({ action: "bot", on: false });
    expect(parseStaffCommand("Bot ON")).toEqual({ action: "bot", on: true });
    expect(parseStaffCommand("bot off 300 123 4567")).toEqual({ action: "bot", on: false, phone: "573001234567" });
    expect(parseStaffCommand("bot on +57 3001234567")).toEqual({ action: "bot", on: true, phone: "573001234567" });
  });

  it("bot off silences the bot and confirms to staff", async () => {
    resetBotPause();
    const wa = new FakeWhatsAppClient();
    const ctrl = new StaffController(new OrderService(new MemoryOrderRepository()), wa);
    await ctrl.handle("bot off", "cocina");
    expect(await isBotPaused("57300", new Date(), async () => null)).toBe(true);
    await ctrl.handle("bot on", "cocina");
    expect(await isBotPaused("57300", new Date(), async () => null)).toBe(false);
    expect(wa.sent.filter((m) => m.to === "cocina").length).toBe(2);
    resetBotPause();
  });
});

describe("courier of the day and delivery hours", () => {
  it("parses the commands", () => {
    expect(parseStaffCommand("domiciliario 300 123 4567")).toEqual({ action: "courier", phones: ["573001234567"] });
    expect(parseStaffCommand("Domiciliario ninguno")).toEqual({ action: "courier", phones: null });
    expect(parseStaffCommand("domiciliarios 3001234567, 301 987 6543")).toEqual({ action: "courier", phones: ["573001234567", "573019876543"] });
    expect(parseStaffCommand("domiciliario 3001234567 y 3019876543")).toEqual({ action: "courier", phones: ["573001234567", "573019876543"] });
    expect(parseStaffCommand("domiciliario 3001234567 3019876543")).toEqual({ action: "courier", phones: ["573001234567", "573019876543"] });
    expect(parseStaffCommand("domicilio off hasta 10pm")).toEqual({ action: "delivery", on: false, until: { h: 22, m: 0 } });
    expect(parseStaffCommand("domicilio off hasta las 9:30 pm")).toEqual({ action: "delivery", on: false, until: { h: 21, m: 30 } });
    expect(parseStaffCommand("domicilio off hasta 22:15")).toEqual({ action: "delivery", on: false, until: { h: 22, m: 15 } });
    expect(parseStaffCommand("estado")).toEqual({ action: "status" });
  });

  it("domiciliario <número> makes that person receive the next approved order", async () => {
    resetSettings();
    const orders = new OrderService(new MemoryOrderRepository());
    const wa = new FakeWhatsAppClient();
    const ctrl = new StaffController(orders, wa, { staffChatIds: ["cocina"], courierChatId: "57999", qrImagePath: "/qr.png", allowedSenders: "*", now: () => new Date(2026, 11, 16, 18, 0) });
    await ctrl.handle("domiciliario 3001234567", "cocina");
    const order = await orders.confirm("57300", draft(), "cash");
    await ctrl.handle(`aprobar #${order.number}`, "cocina");
    expect(wa.sent.some((m) => m.to === "573001234567" && m.kind === "template")).toBe(true);
    expect(wa.sent.some((m) => m.to === "57999")).toBe(false);
    resetSettings();
  });

  it("with two couriers on shift, both get the approved order and either can report delivery", async () => {
    resetSettings();
    const repo = new MemoryOrderRepository();
    const orders = new OrderService(repo);
    const wa = new FakeWhatsAppClient();
    const ctrl = new StaffController(orders, wa, { staffChatIds: ["cocina"], qrImagePath: "/qr.png", allowedSenders: "*", now: () => new Date(2026, 11, 16, 18, 0) });
    await ctrl.handle("domiciliarios 3001234567, 3019876543", "cocina");
    const order = await orders.confirm("57300", draft(), "cash");
    await ctrl.handle(`aprobar #${order.number}`, "cocina");
    expect(wa.sent.filter((m) => m.kind === "template" && m.name === "domicilio_con_botones").map((m) => m.to)).toEqual(["573001234567", "573019876543"]);
    const note = wa.sent.filter((m) => m.to === "cocina").pop();
    expect(note && note.kind === "text" && note.text).toContain("2 domiciliarios");
    expect(effectiveCouriers(undefined, new Date(2026, 11, 16, 19, 0))).toEqual(["573001234567", "573019876543"]);
    resetSettings();
  });

  it("rejects a courier number that is not a Colombian mobile, and keeps the previous one", async () => {
    resetSettings();
    const wa = new FakeWhatsAppClient();
    const ctrl = new StaffController(new OrderService(new MemoryOrderRepository()), wa, { staffChatIds: ["cocina"], courierChatId: "573009998877", qrImagePath: "/qr.png", allowedSenders: "*", now: () => new Date() });
    await ctrl.handle("domiciliario 30012345", "cocina");
    const msg = wa.sent.find((m) => m.to === "cocina");
    expect(msg && msg.kind === "text" && msg.text).toContain("no parece un celular");
    await ctrl.handle("estado", "cocina");
    expect(wa.sent.some((m) => m.kind === "text" && m.text.includes("+573009998877"))).toBe(true);
    resetSettings();
  });

  it("warns staff when the courier could not be notified", async () => {
    resetSettings();
    const orders = new OrderService(new MemoryOrderRepository());
    const wa = new FakeWhatsAppClient();
    wa.sendTemplate = async () => { throw new Error("not a WhatsApp number"); };
    const ctrl = new StaffController(orders, wa, { staffChatIds: ["cocina"], courierChatId: "573009998877", qrImagePath: "/qr.png", allowedSenders: "*", now: () => new Date() });
    const order = await orders.confirm("57300", draft(), "cash");
    await ctrl.handle(`aprobar #${order.number}`, "cocina");
    const msg = wa.sent.filter((m) => m.to === "cocina").pop();
    expect(msg && msg.kind === "text" && msg.text).toContain("NO se pudo avisar al domiciliario");
    resetSettings();
  });

  it("domicilio off hasta 10pm switches delivery off and says when it returns", async () => {
    resetSettings();
    const wa = new FakeWhatsAppClient();
    const now = new Date(2026, 11, 16, 18, 0);
    const ctrl = new StaffController(new OrderService(new MemoryOrderRepository()), wa, { staffChatIds: ["cocina"], qrImagePath: "/qr.png", allowedSenders: "*", now: () => now });
    await ctrl.handle("domicilio off hasta 10pm", "cocina");
    expect(isDeliveryEnabled(new Date(2026, 11, 16, 21, 0))).toBe(false);
    expect(isDeliveryEnabled(new Date(2026, 11, 16, 22, 0))).toBe(true);
    const msg = wa.sent.find((m) => m.to === "cocina");
    expect(msg && msg.kind === "text" && msg.text).toContain("10:00 p.m.");
    resetSettings();
  });

  it("estado reports the current switches", async () => {
    resetSettings();
    const wa = new FakeWhatsAppClient();
    const ctrl = new StaffController(new OrderService(new MemoryOrderRepository()), wa, { staffChatIds: ["cocina"], courierChatId: "573009998877", qrImagePath: "/qr.png", allowedSenders: "*", now: () => new Date(2026, 11, 16, 18, 0) });
    await ctrl.handle("estado", "cocina");
    const msg = wa.sent.find((m) => m.to === "cocina");
    const text = msg && msg.kind === "text" ? msg.text : "";
    expect(text).toContain("Bot: ACTIVO");
    expect(text).toContain("Domicilios: ACTIVOS");
    expect(text).toContain("+573009998877");
  });
});

describe("StaffController buttons and courier", () => {
  const config = { staffChatIds: ["staff-1"], courierChatId: "courier-1", qrImagePath: "/qr.png", allowedSenders: "*" as const, now: () => new Date() };

  it("'approve' button approves, notifies the courier with the template, and confirms to staff", async () => {
    const repo = new MemoryOrderRepository();
    const orders = new OrderService(repo);
    const wa = new FakeWhatsAppClient();
    const order = await orders.confirm("57300", { ...draft(), deliveryLat: 6.25, deliveryLng: -75.62 }, "cash");
    await new StaffController(orders, wa, config).handleButton(`approve:${order.number}`, "staff-1");

    expect((await repo.findById(order.id))?.status).toBe("approved");
    const tpl = wa.sent.find((m) => m.kind === "template");
    expect(tpl?.to).toBe("courier-1");
    if (tpl?.kind === "template") {
      expect(tpl.name).toBe("domicilio_con_botones");
      if (tpl.kind === "template") expect(tpl.buttonPayloads).toEqual([`onway:${order.number}`, `delivered:${order.number}`]);
      expect(tpl.bodyParams).toContain("Cobrar $37.000 en efectivo");
    }
    expect(wa.sent.some((m) => m.to === "staff-1" && m.kind === "text" && m.text.includes("domiciliario"))).toBe(true);
  });

  it("tells the courier not to charge transfer orders", async () => {
    const repo = new MemoryOrderRepository();
    const orders = new OrderService(repo);
    const wa = new FakeWhatsAppClient();
    const order = await orders.confirm("57300", draft(), "transfer");
    await orders.attachProof(order.id, "/p.jpg");
    await new StaffController(orders, wa, config).handle(`aprobar #${order.number}`, "staff-1");
    const tpl = wa.sent.find((m) => m.kind === "template");
    expect(tpl?.kind === "template" && tpl.bodyParams.some((p) => p.includes("No cobrar"))).toBe(true);
  });

  it("'proof' button sends the stored proof image to staff", async () => {
    const repo = new MemoryOrderRepository();
    const orders = new OrderService(repo);
    const wa = new FakeWhatsAppClient();
    const order = await orders.confirm("57300", draft(), "transfer");
    await orders.attachProof(order.id, "/proofs/1.jpg", "Comprobante leído");
    await new StaffController(orders, wa, config).handleButton(`proof:${order.number}`, "staff-1");
    expect(wa.sent.some((m) => m.to === "staff-1" && m.kind === "image" && m.imagePath === "/proofs/1.jpg")).toBe(true);
  });

  it("does not notify a courier when none is configured", async () => {
    const orders = new OrderService(new MemoryOrderRepository());
    const wa = new FakeWhatsAppClient();
    const order = await orders.confirm("57300", draft(), "cash");
    await new StaffController(orders, wa).handle(`aprobar #${order.number}`, "staff-1");
    expect(wa.sent.some((m) => m.kind === "template")).toBe(false);
  });
});


describe("admins of the day", () => {
  const now = new Date(2026, 11, 16, 18, 0);
  const make = () => {
    resetSettings();
    const wa = new FakeWhatsAppClient();
    const ctrl = new StaffController(new OrderService(new MemoryOrderRepository()), wa, { staffChatIds: ["573009990000"], qrImagePath: "/qr.png", allowedSenders: "*", now: () => now });
    const last = () => { const m = wa.sent.filter((x) => x.to === "573009990000").pop(); return m && m.kind === "text" ? m.text : ""; };
    return { ctrl, last };
  };

  it("parses the admin commands", () => {
    expect(parseStaffCommand("admin +57 310 1234567")).toEqual({ action: "staff", op: "add", phones: ["573101234567"] });
    expect(parseStaffCommand("admins 3101234567, 3001234567")).toEqual({ action: "staff", op: "add", phones: ["573101234567", "573001234567"] });
    expect(parseStaffCommand("admin quitar 3101234567")).toEqual({ action: "staff", op: "remove", phones: ["573101234567"] });
    expect(parseStaffCommand("admins")).toEqual({ action: "staff", op: "list", phones: [] });
  });

  it("adds an admin for today and lists them", async () => {
    const { ctrl, last } = make();
    await ctrl.handle("admin 310 123 4567", "573009990000");
    expect(effectiveStaff(["573009990000"], now)).toEqual(["573009990000", "573101234567"]);
    expect(last()).toContain("+573101234567");
    await ctrl.handle("admins", "573009990000");
    expect(last()).toContain("+573009990000");
    expect(last()).toContain("+573101234567");
    await ctrl.handle("estado", "573009990000");
    expect(last()).toContain("+573101234567");
    resetSettings();
  });

  it("refuses a number that is not a Colombian mobile", async () => {
    const { ctrl, last } = make();
    await ctrl.handle("admin 31012345", "573009990000");
    expect(last()).toContain("no parece un celular");
    expect(effectiveStaff(["573009990000"], now)).toEqual(["573009990000"]);
  });

  it("removes an admin of the day but never a fixed one", async () => {
    const { ctrl, last } = make();
    await ctrl.handle("admin 3101234567", "573009990000");
    await ctrl.handle("admin quitar 3101234567", "573009990000");
    expect(effectiveStaff(["573009990000"], now)).toEqual(["573009990000"]);
    await ctrl.handle("admin quitar 3009990000", "573009990000");
    expect(last()).toContain("fijo");
    resetSettings();
  });
});

describe("sold out products and sectors", () => {
  const now = new Date(2026, 11, 18, 18, 0);
  const tomorrow = new Date(2026, 11, 19, 17, 0);
  const make = () => {
    resetSettings();
    const wa = new FakeWhatsAppClient();
    const ctrl = new StaffController(new OrderService(new MemoryOrderRepository()), wa, { staffChatIds: ["573009990000"], qrImagePath: "/qr.png", allowedSenders: "*", now: () => now });
    const last = () => { const m = wa.sent.filter((x) => x.to === "573009990000").pop(); return m && m.kind === "text" ? m.text : ""; };
    return { ctrl, last };
  };

  it("marks a product as sold out for today only", async () => {
    const { ctrl, last } = make();
    await ctrl.handle("agotado taco mixto", "573009990000");
    expect(isSoldOut("taco_mixto", now)).toBe(true);
    expect(isSoldOut("taco_paisa", now)).toBe(false);
    expect(isSoldOut("taco_mixto", tomorrow)).toBe(false);
    expect(last()).toContain("Taco mixto");
    await ctrl.handle("disponible taco mixto", "573009990000");
    expect(isSoldOut("taco_mixto", now)).toBe(false);
  });

  it("a family word marks the whole family, and 'papas' is not the wing combos", async () => {
    const { ctrl } = make();
    await ctrl.handle("agotado alitas", "573009990000");
    expect(isSoldOut("alitas_4", now) && isSoldOut("alitas_30", now)).toBe(true);
    await ctrl.handle("disponible todo", "573009990000");
    await ctrl.handle("agotado papas", "573009990000");
    expect(isSoldOut("papas_club", now)).toBe(true);
    expect(isSoldOut("alitas_4", now)).toBe(false);
  });

  it("changes nothing when the product is not on the menu", async () => {
    const { ctrl, last } = make();
    await ctrl.handle("agotado sushi", "573009990000");
    expect(last()).toContain("No encontré");
  });

  it("changes a sector's fee and adds a new sector", async () => {
    const { ctrl, last } = make();
    await ctrl.handle("sector pandora 6.000", "573009990000");
    expect(findZone("Pandora", now)?.feeCop).toBe(6000);
    await ctrl.handle("sector la independencia 9 mil", "573009990000");
    expect(last()).toContain("NUEVO");
    expect(findZone("independencia", tomorrow)).toMatchObject({ name: "La Independencia", feeCop: 9000 });
    await ctrl.handle("sector pandora 70000", "573009990000");
    expect(findZone("Pandora", now)?.feeCop).toBe(6000);
  });

  it("closes a sector until midnight", async () => {
    const { ctrl } = make();
    await ctrl.handle("sector belencito corazon off", "573009990000");
    expect(findZone("Belencito Corazón", now)?.off).toBe(true);
    expect(findZone("Belencito Corazón", tomorrow)?.off).toBe(false);
    await ctrl.handle("sector belencito off", "573009990000");
    await ctrl.handle("sector belencito on", "573009990000");
    expect(findZone("Belencito Corazón", now)?.off).toBe(false);
  });
});

describe("what the customer is told about the order's progress", () => {
  const setup = async () => {
    const repo = new MemoryOrderRepository();
    const orders = new OrderService(repo);
    const wa = new FakeWhatsAppClient();
    const store = new MemorySessionStore();
    const ctrl = new StaffController(orders, wa, undefined, store);
    const order = await orders.confirm("57300", draft(), "cash");
    const toCustomer = () => wa.sent.filter((m) => m.to === "57300").map((m) => (m.kind === "text" ? m.text : "")).join("\n");
    return { repo, orders, wa, store, ctrl, order, toCustomer };
  };

  it("never says a delivery is on its way until someone says it left", async () => {
    const { repo, ctrl, order, toCustomer } = await setup();
    await ctrl.handle(`aprobar #${order.number}`, "cocina");
    await ctrl.handle(`listo #${order.number}`, "cocina");
    expect(toCustomer()).not.toMatch(/en camino|saliendo|Pronto llega/i);
    expect(statusText((await repo.findById(order.id))!)).toContain("NO va en camino");
    await ctrl.handle(`salio #${order.number}`, "cocina");
    expect((await repo.findById(order.id))?.status).toBe("on_the_way");
    expect(toCustomer()).toContain("va en camino");
    await ctrl.handle(`entregado #${order.number}`, "cocina");
    expect((await repo.findById(order.id))?.status).toBe("delivered");
  });

  it("parses the ways of saying it left", () => {
    expect(parseStaffCommand("salió #9")).toEqual({ action: "onway", orderNumber: 9 });
    expect(parseStaffCommand("en camino 9")).toEqual({ action: "onway", orderNumber: 9 });
  });

  it("leaves the rejection and its reason in the customer's chat history", async () => {
    const { ctrl, order, store } = await setup();
    await ctrl.handle(`rechazar #${order.number} no hay alitas`, "cocina");
    const history = JSON.stringify(store.get("57300").history);
    expect(history).toContain("RECHAZÓ");
    expect(history).toContain("no hay alitas");
    expect(history).toContain("escalate_to_staff");
  });
});

describe("kitchen turn and delayed products", () => {
  const now = new Date(2026, 11, 22, 18, 0);
  const setup = async () => {
    resetSettings();
    const repo = new MemoryOrderRepository();
    const orders = new OrderService(repo);
    const wa = new FakeWhatsAppClient();
    const ctrl = new StaffController(orders, wa, { staffChatIds: ["573009990000"], courierChatId: "573008880000", qrImagePath: "/qr.png", allowedSenders: "*", now: () => now });
    const order = await orders.confirm("57300", draft(), "cash");
    return { repo, wa, ctrl, order };
  };

  it("tells the customer and the courier the turn the kitchen calls out", async () => {
    const { repo, wa, ctrl, order } = await setup();
    await ctrl.handle(`aprobar #${order.number}`, "573009990000");
    await ctrl.handle(`turno ${order.number} 45`, "573009990000");
    expect((await repo.findById(order.id))?.kitchenTurn).toBe("45");
    expect(wa.sent.some((m) => m.to === "57300" && m.kind === "text" && m.text.includes("turno 45"))).toBe(true);
    const toCourier = wa.sent.filter((m) => m.to === "573008880000" && m.kind === "template");
    expect(toCourier).toHaveLength(2);
    expect(JSON.stringify(toCourier[1])).toContain("TURNO COCINA 45");
  });

  it("approves and gives the turn in one step", async () => {
    const { repo, wa, ctrl, order } = await setup();
    await ctrl.handle(`aprobar ${order.number} 45`, "573009990000");
    expect(await repo.findById(order.id)).toMatchObject({ status: "approved", kitchenTurn: "45" });
    expect(wa.sent.some((m) => m.to === "57300" && m.kind === "text" && m.text.includes("turno es el *45*"))).toBe(true);
    const toCourier = wa.sent.filter((m) => m.to === "573008880000" && m.kind === "template");
    expect(toCourier).toHaveLength(1);
    expect(JSON.stringify(toCourier[0])).toContain("TURNO COCINA 45");
  });

  it("marks a product as running late for today, with or without minutes", async () => {
    const { ctrl } = await setup();
    expect(parseStaffCommand("demorado alitas 40")).toEqual({ action: "delay", op: "late", query: "alitas", minutes: 40 });
    await ctrl.handle("demorado alitas 40", "573009990000");
    expect(delayText("alitas_8", now)).toContain("40 minutos");
    expect(delayText("alitas_8", new Date(2026, 11, 23, 18, 0))).toBeNull();
    await ctrl.handle("demorado taco mixto", "573009990000");
    expect(delayText("taco_mixto", now)).toContain("más de lo normal");
    await ctrl.handle("a tiempo alitas", "573009990000");
    expect(delayText("alitas_8", now)).toBeNull();
    expect(delayText("taco_mixto", now)).not.toBeNull();
  });
});

describe("admin writes in their own words", () => {
  const now = new Date(2026, 11, 22, 18, 0);
  const intent = (input: object) => ({ complete: async () => ({ text: "", stopReason: "tool_use" as const, toolUses: [{ id: "t", name: "staff_intent", input }] }) });
  const setup = async (input: object) => {
    resetSettings();
    const repo = new MemoryOrderRepository();
    const orders = new OrderService(repo);
    const wa = new FakeWhatsAppClient();
    const ctrl = new StaffController(orders, wa, { staffChatIds: ["573009990000"], qrImagePath: "/qr.png", allowedSenders: "*", now: () => now }, undefined, intent(input));
    const order = await orders.confirm("57300", draft(), "cash");
    const toAdmin = () => wa.sent.filter((m) => m.to === "573009990000").map((m) => (m.kind === "text" ? m.text : "")).join("\n");
    return { repo, ctrl, order, toAdmin };
  };

  it("runs the commands it understood, and says which", async () => {
    const { repo, ctrl, order, toAdmin } = await setup({ kind: "commands", commands: ["aprobar 1 45", "agotado taco mixto"] });
    expect(await ctrl.handleNatural("aprueba el de Ana con turno 45 y se acabó el taco mixto", "573009990000")).toBe(true);
    expect(await repo.findById(order.id)).toMatchObject({ status: "approved", kitchenTurn: "45" });
    expect(isSoldOut("taco_mixto", now)).toBe(true);
    expect(toAdmin()).toContain("Entendí: aprobar 1 45 · agotado taco mixto");
  });

  it("drops anything that is not a real command", async () => {
    const { repo, ctrl, order, toAdmin } = await setup({ kind: "commands", commands: ["borrar todos los pedidos"] });
    expect(await ctrl.handleNatural("borra todo", "573009990000")).toBe(true);
    expect((await repo.findById(order.id))?.status).toBe("pending_review");
    expect(toAdmin()).toContain("ayuda");
  });

  it("asks when something is missing, and leaves a customer-like message alone", async () => {
    const a = await setup({ kind: "unknown", reply: "¿Cuál pedido quieres aprobar?" });
    expect(await a.ctrl.handleNatural("apruébalo", "573009990000")).toBe(true);
    expect(a.toAdmin()).toContain("¿Cuál pedido quieres aprobar?");
    const b = await setup({ kind: "customer" });
    expect(await b.ctrl.handleNatural("quiero dos hamburguesas", "573009990000")).toBe(false);
  });

  it("lists the open orders and the help", async () => {
    const { ctrl, toAdmin } = await setup({ kind: "customer" });
    await ctrl.handle("pedidos", "573009990000");
    expect(toAdmin()).toContain("#1 · Ana");
    await ctrl.handle("ayuda", "573009990000");
    expect(toAdmin()).toContain("demorado alitas 40");
  });
});

describe("tonight's wait estimate", () => {
  it("is set and cleared from the chat, and ends at midnight", async () => {
    resetSettings();
    const now = new Date(2026, 11, 22, 19, 0);
    const wa = new FakeWhatsAppClient();
    const ctrl = new StaffController(new OrderService(new MemoryOrderRepository()), wa, { staffChatIds: ["573009990000"], qrImagePath: "/qr.png", allowedSenders: "*", now: () => now });
    await ctrl.handle("tiempo 30", "573009990000");
    expect(waitMinutes(now)).toBe(30);
    expect(waitMinutes(new Date(2026, 11, 23, 19, 0))).toBeNull();
    await ctrl.handle("tiempo 500", "573009990000");
    expect(waitMinutes(now)).toBe(30);
    await ctrl.handle("tiempo off", "573009990000");
    expect(waitMinutes(now)).toBeNull();
  });
});
