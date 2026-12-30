import { buildSystemPrompt } from "./prompt";
import { noteStaffInbound, resetStaffWindow } from "../bot/staffWindow";
import { setDeliveryEnabled } from "../config/delivery";
import { describe, it, expect } from "vitest";
import { Orchestrator, greetingName, healHistory } from "./orchestrator";
import { MemorySessionStore } from "../sessions/sessionStore";
import { OrderService } from "../orders/orderService";
import { MemoryOrderRepository } from "../orders/memoryOrderRepository";
import { FakeWhatsAppClient } from "../whatsapp/client";
import { MemoryProofStorage } from "../storage/memoryProofStorage";
import type { BotConfig } from "../bot/botConfig";
import type { LlmClient, LlmResponse } from "./llmClient";
import type { ReceiptChecker, ReceiptReading } from "./receiptChecker";

class ScriptedLlm implements LlmClient {
  constructor(private script: LlmResponse[]) {}
  async complete(): Promise<LlmResponse> {
    const next = this.script.shift();
    if (!next) throw new Error("Script exhausted");
    return next;
  }
}

function build(llm: LlmClient, repo = new MemoryOrderRepository()) {
  const store = new MemorySessionStore();
  const orders = new OrderService(repo);
  const whatsapp = new FakeWhatsAppClient();
  const storage = new MemoryProofStorage();
  const config: BotConfig = {
    allowedSenders: "*",
    staffChatIds: ["staff-1"],
    qrImagePath: "/qr.png",
    now: () => new Date(2026, 6, 9, 19, 0), // open hours
  };
  const orch = new Orchestrator(llm, store, orders, whatsapp, storage, config);
  return { orch, store, orders, whatsapp, storage, repo, config };
}

describe("Orchestrator.handleText", () => {
  it("runs a tool then returns the model's final text", async () => {
    const llm = new ScriptedLlm([
      { text: "", toolUses: [{ id: "t1", name: "get_menu", input: {} }], stopReason: "tool_use" },
      { text: "Estos son nuestros combos 🍗", toolUses: [], stopReason: "end" },
    ]);
    const { orch, whatsapp } = build(llm);
    const out = await orch.handleText("57300", "¿qué tienen?");
    expect(out.join(" ")).toContain("combos");
    expect(whatsapp.sent.some((m) => m.kind === "text" && m.text.includes("combos"))).toBe(true);
  });

  it("outside business hours replies with hours and does not call the LLM", async () => {
    const llm = new ScriptedLlm([]); // must not be used
    const store = new MemorySessionStore();
    const orders = new OrderService(new MemoryOrderRepository());
    const whatsapp = new FakeWhatsAppClient();
    const config: BotConfig = {
      allowedSenders: "*",
      staffChatIds: ["staff-1"], qrImagePath: "/qr.png",
      now: () => new Date(2026, 6, 9, 4, 0), // closed
    };
    const orch = new Orchestrator(llm, store, orders, whatsapp, new MemoryProofStorage(), config);
    const out = await orch.handleText("57300", "hola");
    expect(out.join(" ")).toMatch(/horario|p\.m\./i);
  });
});

describe("Orchestrator.handleImage", () => {
  it("stores proof, attaches to awaiting order, notifies staff", async () => {
    const repo = new MemoryOrderRepository();
    const { orch, store, whatsapp } = build(new ScriptedLlm([]), repo);
    const orders = new OrderService(repo);
    const order = await orders.confirm(
      "57300",
      { items: [{ productId: "wings_12", name: "12 alitas BBQ", quantity: 1, unitPriceCop: 32000 }],
        customerName: "Ana", deliveryAddress: "Cra 70", zone: "laureles", deliveryFeeCop: 5000 },
      "transfer",
    );
    const s = store.get("57300");
    s.lastOrderId = order.id;
    store.save(s);

    await orch.handleImage("57300", "media-9");

    const updated = await repo.findById(order.id);
    expect(updated?.status).toBe("pending_review");
    expect(updated?.proofImagePath).toBeDefined();
    expect(whatsapp.sent.some((m) => m.to === "staff-1")).toBe(true);
  });
});

describe("Orchestrator.handleOrder", () => {
  it("adds catalog cart items to the draft and asks for the location without calling the LLM", async () => {
    const { orch, store, whatsapp } = build(new ScriptedLlm([])); // must not be used
    await orch.handleOrder("57300", [
      { retailerId: "grn0mye6y0", quantity: 1, priceCop: 25000 },
      { retailerId: "unknown123", quantity: 2, priceCop: 15000 },
    ]);
    const session = store.get("57300");
    expect(session.draft.items).toEqual([
      { productId: "papas_club", name: "Papa's club", quantity: 1, unitPriceCop: 25000 },
      { productId: "unknown123", name: "Producto del catálogo unknown123", quantity: 2, unitPriceCop: 15000 },
    ]);
    expect(whatsapp.sent.some((m) => m.kind === "text" && m.text.includes("Subtotal: $55.000"))).toBe(true);
    expect(whatsapp.sent.some((m) => m.kind === "location_request")).toBe(true);
    expect(JSON.stringify(session.history)).toContain("[Pedido desde el catálogo]");
  });

  it("outside business hours does not add items", async () => {
    const { orch, store, config } = build(new ScriptedLlm([]));
    config.now = () => new Date(2026, 6, 9, 4, 0);
    await orch.handleOrder("57300", [{ retailerId: "grn0mye6y0", quantity: 1, priceCop: 25000 }]);
    expect(store.get("57300").draft.items).toEqual([]);
  });
});

describe("Orchestrator.handleLocation", () => {

  it("explains what to do when a live location (or another unreadable message) arrives", async () => {
    const { orch, store, whatsapp } = build(new ScriptedLlm([])); // must not be used
    await orch.handleUnsupported("57300");
    expect(whatsapp.sent.some((m) => m.kind === "text" && m.text.includes("ubicación actual"))).toBe(true);
    expect(JSON.stringify(store.get("57300").history)).toContain("tiempo real");
  });

  it("quotes delivery by distance and stores it on the draft", async () => {
    const { orch, store } = build(new ScriptedLlm([]));
    await orch.handleLocation("57300", 6.2564, -75.621668);
    expect(store.get("57300").draft).toMatchObject({ zone: "0.8 km", deliveryFeeCop: 4000 });
  });

  it("clears the delivery quote when the location is out of coverage", async () => {
    const { orch, store } = build(new ScriptedLlm([]));
    Object.assign(store.get("57300").draft, { zone: "0.8 km", deliveryFeeCop: 3000 });
    await orch.handleLocation("57300", 6.2087, -75.5674);
    expect(store.get("57300").draft).toMatchObject({ zone: undefined, deliveryFeeCop: 0 });
  });
});

describe("Orchestrator tool failures", () => {
  it("keeps the conversation going when a tool throws", async () => {
    const llm = new ScriptedLlm([
      { text: "", toolUses: [{ id: "t1", name: "request_location", input: {} }], stopReason: "tool_use" },
      { text: "Escríbeme tu dirección y el local te confirma el domicilio.", toolUses: [], stopReason: "end" },
    ]);
    const { orch, whatsapp } = build(llm);
    whatsapp.sendLocationRequest = async () => { throw new Error("meta 400"); };
    const out = await orch.handleText("57300", "Loma del indio");
    expect(out.join(" ")).toContain("dirección");
  });
});

describe("several open orders in one chat", () => {
  const baseDraft = { customerName: "Ana", deliveryAddress: "Cra 110 # 39B-39", zone: "0.8 km", deliveryFeeCop: 3000, deliveryLat: 6.25, deliveryLng: -75.62 };

  it("attaches the proof to the unpaid order whose total matches the receipt amount", async () => {
    const repo = new MemoryOrderRepository();
    const store = new MemorySessionStore();
    const orders = new OrderService(repo);
    const whatsapp = new FakeWhatsAppClient();
    const checker: ReceiptChecker = { read: async () => ({ isPaymentReceipt: true, amountCop: 37000, bank: "Nequi", date: null, reference: null }) };
    const config: BotConfig = { allowedSenders: "*", staffChatIds: ["staff-1"], qrImagePath: "/qr.png", now: () => new Date(2026, 6, 9, 19, 0) };
    const orch = new Orchestrator(new ScriptedLlm([]), store, orders, whatsapp, new MemoryProofStorage(), config, checker);
    const first = await orders.confirm("57300", { ...baseDraft, items: [{ productId: "alitas_16", name: "Combo 16 alitas", quantity: 1, unitPriceCop: 34000 }] }, "transfer");
    const second = await orders.confirm("57300", { ...baseDraft, items: [{ productId: "taco_mixto", name: "Taco mixto", quantity: 1, unitPriceCop: 15000 }] }, "transfer");
    const s = store.get("57300");
    s.lastOrderId = second.id;
    store.save(s);
    await orch.handleImage("57300", "media-1");
    expect((await repo.findById(first.id))?.status).toBe("pending_review");
    expect((await repo.findById(second.id))?.status).toBe("awaiting_payment");
  });

  it("offers the previous address when a new cart arrives", async () => {
    const store = new MemorySessionStore();
    const whatsapp = new FakeWhatsAppClient();
    const config: BotConfig = { allowedSenders: "*", staffChatIds: ["staff-1"], qrImagePath: "/qr.png", now: () => new Date(2026, 6, 9, 19, 0) };
    const orch = new Orchestrator(new ScriptedLlm([]), store, new OrderService(new MemoryOrderRepository()), whatsapp, new MemoryProofStorage(), config);
    const s = store.get("57300");
    s.draft.previous = { customerName: "Ana", deliveryAddress: "Cra 110 # 39B-39", zone: "0.8 km", deliveryFeeCop: 3000 };
    store.save(s);
    await orch.handleOrder("57300", [{ retailerId: "7qepppebuq", quantity: 1, priceCop: 10000 }]);
    const last = whatsapp.sent[whatsapp.sent.length - 1];
    expect(last.kind === "text" && last.text).toContain("Cra 110 # 39B-39");
    expect(whatsapp.sent.some((m) => m.kind === "location_request")).toBe(false);
  });
});

describe("one reply per turn", () => {
  it("does not send the model's text from a round that goes on to use tools", async () => {
    const store = new MemorySessionStore();
    const whatsapp = new FakeWhatsAppClient();
    const config: BotConfig = { allowedSenders: "*", staffChatIds: ["staff-1"], qrImagePath: "/qr.png", now: () => new Date(2026, 6, 9, 19, 0) };
    const llm = new ScriptedLlm([
      { text: "Listo, un taco. ¿En qué barrio estás?", toolUses: [{ id: "1", name: "add_item", input: { productId: "taco_mixto", quantity: 1 } }], stopReason: "tool_use" },
      { text: "Ya quedó el taco. ¿En qué barrio estás?", toolUses: [], stopReason: "end" },
    ]);
    const orch = new Orchestrator(llm, store, new OrderService(new MemoryOrderRepository()), whatsapp, new MemoryProofStorage(), config);
    store.get("57300").history.push({ role: "user", content: "hola" }, { role: "assistant", content: "¡Hola!" });
    await orch.handleText("57300", "un taco mixto");
    expect(whatsapp.sent.filter((m) => m.kind === "text").map((m) => m.kind === "text" && m.text)).toEqual(["Ya quedó el taco. ¿En qué barrio estás?"]);
  });
});

describe("lessons from the first night open", () => {
  const cfg = (now: Date): BotConfig => ({ allowedSenders: "*", staffChatIds: ["staff-1"], qrImagePath: "/qr.png", now: () => now });
  const open = new Date(2026, 11, 16, 19, 0);
  const closed = new Date(2026, 11, 16, 23, 15);
  const draftBase = { customerName: "Ana", deliveryAddress: "Cra 110 # 39B-39", zone: "0.8 km", deliveryFeeCop: 4000 };
  const item = [{ productId: "taco_mixto", name: "Taco mixto", quantity: 1, unitPriceCop: 15000 }];

  it("still answers when the model's last round has no text (uses what it said before the tool call)", async () => {
    const store = new MemorySessionStore(); const whatsapp = new FakeWhatsAppClient();
    const llm = new ScriptedLlm([
      { text: "Anotadas las salsas. ¿Me compartes tu ubicación?", toolUses: [{ id: "1", name: "add_item", input: { productId: "taco_mixto", quantity: 1 } }], stopReason: "tool_use" },
      { text: "", toolUses: [], stopReason: "end" },
    ]);
    const orch = new Orchestrator(llm, store, new OrderService(new MemoryOrderRepository()), whatsapp, new MemoryProofStorage(), cfg(open));
    store.get("57300").history.push({ role: "user", content: "hola" }, { role: "assistant", content: "¡Hola!" });
    await orch.handleText("57300", "un taco");
    expect(whatsapp.sent.filter((m) => m.kind === "text").map((m) => m.kind === "text" && m.text)).toEqual(["Anotadas las salsas. ¿Me compartes tu ubicación?"]);
  });

  it("a product photo goes to the model as a description instead of being treated as a payment proof", async () => {
    const store = new MemorySessionStore(); const whatsapp = new FakeWhatsAppClient();
    const llm = new ScriptedLlm([{ text: "¿Quieres las Papa's club ($25.000)?", toolUses: [], stopReason: "end" }]);
    const checker: ReceiptChecker = { read: async () => ({ isPaymentReceipt: false, showsPayment: false, amountCop: null, bank: null, date: null, reference: null, description: "Foto de unas papas con queso y tocineta del catálogo" }) };
    const orch = new Orchestrator(llm, store, new OrderService(new MemoryOrderRepository()), whatsapp, new MemoryProofStorage(), cfg(open), checker);
    store.get("57300").history.push({ role: "user", content: "hola" }, { role: "assistant", content: "¡Hola!" });
    await orch.handleImage("57300", "media-1");
    expect(JSON.stringify(store.get("57300").history)).toContain("Foto de unas papas con queso y tocineta");
    expect(whatsapp.sent.some((m) => m.kind === "text" && m.text.includes("Papa's club"))).toBe(true);
    expect(whatsapp.sent.some((m) => m.kind === "text" && m.text.includes("primero necesitamos cerrar el pedido"))).toBe(false);
  });

  it("a payment proof for an order that is already approved reaches staff, and the bot remembers it", async () => {
    const repo = new MemoryOrderRepository(); const orders = new OrderService(repo);
    const store = new MemorySessionStore(); const whatsapp = new FakeWhatsAppClient();
    const checker: ReceiptChecker = { read: async () => ({ isPaymentReceipt: true, amountCop: 19000, bank: "Bancolombia", date: null, reference: null }) };
    const orch = new Orchestrator(new ScriptedLlm([]), store, orders, whatsapp, new MemoryProofStorage(), cfg(open), checker);
    const order = await orders.confirm("57300", { ...draftBase, items: item }, "cash");
    await orders.review(order.id, "approved", "cocina");
    await orch.handleImage("57300", "media-1");
    const alert = whatsapp.sent.find((m) => m.to === "staff-1" && m.kind === "template" && m.name === "bot_necesita_ayuda");
    expect(alert && alert.kind === "template" && alert.bodyParams[1]).toContain(`#${order.number}`);
    expect(whatsapp.sent.some((m) => m.to === "57300" && m.kind === "text" && m.text.includes("se lo pasamos al equipo"))).toBe(true);
    expect(whatsapp.sent.some((m) => m.kind === "text" && m.text.includes("Ya tenemos tu comprobante"))).toBe(false);
    expect(JSON.stringify(store.get("57300").history)).toContain("comprobante");
  });

  it("after closing, a customer with an order in progress is attended instead of getting 'estamos cerrados'", async () => {
    const repo = new MemoryOrderRepository(); const orders = new OrderService(repo);
    const store = new MemorySessionStore(); const whatsapp = new FakeWhatsAppClient();
    const llm = new ScriptedLlm([{ text: "Ya avisé al equipo, te responden por aquí.", toolUses: [], stopReason: "end" }]);
    const orch = new Orchestrator(llm, store, orders, whatsapp, new MemoryProofStorage(), cfg(closed));
    const order = await orders.confirm("57300", { ...draftBase, items: item }, "cash");
    await orders.review(order.id, "approved", "cocina");
    await orch.handleText("57300", "Aún tarda mucho?");
    expect(whatsapp.sent.some((m) => m.kind === "text" && m.text.includes("estamos cerrados"))).toBe(false);
    expect(whatsapp.sent.some((m) => m.kind === "text" && m.text.includes("Ya avisé al equipo"))).toBe(true);
    expect(JSON.stringify(store.get("57300").history)).toContain("ya cerró");
  });

  it("knows what a person from the shop told the customer while the bot was quiet", async () => {
    const store = new MemorySessionStore(); const whatsapp = new FakeWhatsAppClient();
    const llm = new ScriptedLlm([{ text: "Claro, tu pedido quedó en $44.000.", toolUses: [], stopReason: "end" }]);
    const orch = new Orchestrator(llm, store, new OrderService(new MemoryOrderRepository()), whatsapp, new MemoryProofStorage(), cfg(open));
    const s = store.get("57300");
    s.history.push({ role: "user", content: "hola" }, { role: "assistant", content: "¡Hola!" });
    s.updatedAt = new Date(open.getTime() - 60 * 60_000);
    whatsapp.staffMessages.set("57300", [{ at: new Date(open.getTime() - 30 * 60_000), text: "El total serian 44.000" }]);
    await orch.handleText("57300", "Y me cobraron los 44.000");
    expect(JSON.stringify(store.get("57300").history)).toContain("El total serian 44.000");
  });

  it("a test number can try the bot while the shop is closed", async () => {
    const store = new MemorySessionStore(); const whatsapp = new FakeWhatsAppClient();
    const llm = new ScriptedLlm([{ text: "¿Qué te antojas?", toolUses: [], stopReason: "end" }]);
    const orch = new Orchestrator(llm, store, new OrderService(new MemoryOrderRepository()), whatsapp, new MemoryProofStorage(), { ...cfg(closed), testSenders: ["57300"] });
    await orch.handleText("57300", "Hola");
    expect(whatsapp.sent.some((m) => m.kind === "text" && m.text.includes("estamos cerrados"))).toBe(false);
    expect(whatsapp.sent.some((m) => m.kind === "text" && m.text.includes("¿Qué te antojas?"))).toBe(true);
    await orch.handleText("57301", "Hola");
    expect(whatsapp.sent.some((m) => m.to === "57301" && m.kind === "text" && m.text.includes("estamos cerrados"))).toBe(true);
  });

  it("keeps talking when it asks for the location but delivery is off (the request is never sent)", async () => {
    const store = new MemorySessionStore(); const whatsapp = new FakeWhatsAppClient();
    const llm = new ScriptedLlm([
      { text: "", toolUses: [{ id: "1", name: "add_item", input: { productId: "alitas_30", quantity: 2, notes: "BBQ, papas con rosada" } }, { id: "2", name: "request_location", input: {} }], stopReason: "tool_use" },
      { text: "Anotados los dos combos. Hoy no hay domicilio, ¿pasas a recoger?", toolUses: [], stopReason: "end" },
    ]);
    const orch = new Orchestrator(llm, store, new OrderService(new MemoryOrderRepository()), whatsapp, new MemoryProofStorage(), cfg(open));
    store.get("57300").history.push({ role: "user", content: "hola" }, { role: "assistant", content: "¡Hola!" });
    setDeliveryEnabled(false);
    try {
      await orch.handleText("57300", "dos combos de 30 en BBQ, me puedes marcar 📍");
    } finally {
      setDeliveryEnabled(true);
    }
    expect(whatsapp.sent.some((m) => m.kind === "text" && m.text.includes("¿pasas a recoger?"))).toBe(true);
  });

  it("names every product of a catalog cart and ignores the same cart delivered twice", async () => {
    const store = new MemorySessionStore(); const whatsapp = new FakeWhatsAppClient();
    const orch = new Orchestrator(new ScriptedLlm([]), store, new OrderService(new MemoryOrderRepository()), whatsapp, new MemoryProofStorage(), cfg(open));
    const cart = [
      { retailerId: "wcgflg9pfz", quantity: 1, priceCop: 21000 }, { retailerId: "reuwl3erdh", quantity: 1, priceCop: 15000 },
      { retailerId: "8s3viyp0e0", quantity: 1, priceCop: 21000 }, { retailerId: "d25rxq8jst", quantity: 1, priceCop: 15000 },
      { retailerId: "ii49gvfsu4", quantity: 1, priceCop: 21000 }, { retailerId: "o2flq0e4t8", quantity: 1, priceCop: 19000 },
      { retailerId: "grn0mye6y0", quantity: 1, priceCop: 25000 }, { retailerId: "6d55uvqhzl", quantity: 1, priceCop: 14000 },
      { retailerId: "0mwnyt11js", quantity: 1, priceCop: 15000 }, { retailerId: "ky3nzoz0ug", quantity: 1, priceCop: 14000 },
    ];
    await orch.handleOrder("57300", cart, "wamid.cart-1");
    await orch.handleOrder("57300", cart, "wamid.cart-1"); // webhook retry after a restart
    const items = store.get("57300").draft.items;
    expect(items.map((i) => i.name)).toEqual([
      "Hamburguesa quesuda doble", "Hamburguesa quesuda sencilla", "Hamburguesa artesanal doble", "Hamburguesa artesanal sencilla",
      "Papa's gourmet", "Papa's callejera", "Papa's club", "Taco ranchero", "Taco mixto", "Taco paisa",
    ]);
    expect(items.every((i) => i.quantity === 1)).toBe(true);
    expect(whatsapp.sent.filter((m) => m.kind === "text" && m.text.includes("¡Recibido!"))).toHaveLength(1);
  });

  it("sends staff the card only if they wrote to the bot in the last 24h; otherwise the template", async () => {
    resetStaffWindow();
    noteStaffInbound("staff-1", new Date(open.getTime() - 60 * 60 * 1000));
    const orders = new OrderService(new MemoryOrderRepository());
    const store = new MemorySessionStore(); const whatsapp = new FakeWhatsAppClient();
    const orch = new Orchestrator(new ScriptedLlm([]), store, orders, whatsapp, new MemoryProofStorage(), cfg(open));
    const order = await orders.confirm("57300", { ...draftBase, items: item }, "cash");
    await orch.notifyStaffPendingReview(order);
    const card = whatsapp.sent.find((m) => m.to === "staff-1");
    expect(card && card.kind === "buttons" && card.bodyText).toContain("• 1 × Taco mixto");
    expect(card && card.kind === "buttons" && card.buttons).toEqual([{ id: `approve:${order.number}`, title: "Aprobar pedido" }]);
    // WhatsApp accepts the card outside the window and drops it later, so no error would save us.
    whatsapp.sent.length = 0;
    noteStaffInbound("staff-1", new Date(open.getTime() - 25 * 60 * 60 * 1000));
    await orch.notifyStaffPendingReview(order);
    const tpl = whatsapp.sent.find((m) => m.to === "staff-1");
    expect(tpl && tpl.kind === "template" && tpl.name).toBe("pedido_pendiente_revision");
    // Unknown (never wrote, or the bot restarted): template too.
    whatsapp.sent.length = 0;
    resetStaffWindow();
    await orch.notifyStaffPendingReview(order);
    expect(whatsapp.sent.find((m) => m.to === "staff-1")?.kind).toBe("template");
  });

  it("tells the bot to answer plainly that the shop is open", () => {
    expect(buildSystemPrompt()).toMatch(/Sí, estamos\s+atendiendo ahora/);
  });

  it("makes the bot list every product in the summary", () => {
    expect(buildSystemPrompt()).toMatch(/TODOS los productos, uno por línea/);
  });

  it("says 'estamos cerrados' once, not on every message", async () => {
    const store = new MemorySessionStore(); const whatsapp = new FakeWhatsAppClient();
    const orch = new Orchestrator(new ScriptedLlm([]), store, new OrderService(new MemoryOrderRepository()), whatsapp, new MemoryProofStorage(), cfg(closed));
    await orch.handleText("57300", "Hola");
    await orch.handleText("57300", "Hay servicio?");
    await orch.handleText("57300", "??");
    expect(whatsapp.sent.filter((m) => m.kind === "text" && m.text.includes("estamos cerrados"))).toHaveLength(1);
  });
});

describe("fixed-fee sectors", () => {
  it("keeps the sector's fixed fee when the customer also shares a location", async () => {
    const store = new MemorySessionStore();
    const whatsapp = new FakeWhatsAppClient();
    const config: BotConfig = { allowedSenders: "*", staffChatIds: ["staff-1"], qrImagePath: "/qr.png", now: () => new Date(2026, 6, 9, 19, 0) };
    const orch = new Orchestrator(new ScriptedLlm([]), store, new OrderService(new MemoryOrderRepository()), whatsapp, new MemoryProofStorage(), config);
    const s = store.get("57300");
    Object.assign(s.draft, { zone: "Sector Belencito Corazón", deliveryFeeCop: 9000 });
    store.save(s);
    await orch.handleLocation("57300", 6.2087, -75.5674); // far by distance
    const draft = store.get("57300").draft;
    expect(draft.deliveryFeeCop).toBe(9000);
    expect(draft.zone).toBe("Sector Belencito Corazón");
    expect(draft.deliveryLat).toBe(6.2087);
    const reply = whatsapp.sent.find((m) => m.kind === "text");
    expect(reply && reply.kind === "text" && reply.text).toContain("$9.000");
  });
});

describe("Orchestrator.handleImage with receipt reading", () => {
  async function setup(reading: ReceiptReading) {
    const repo = new MemoryOrderRepository();
    const store = new MemorySessionStore();
    const orders = new OrderService(repo);
    const whatsapp = new FakeWhatsAppClient();
    // These tests cover staff outside WhatsApp's 24h window (template path).
    whatsapp.sendButtons = async () => { throw new Error("outside 24h window"); };
    const checker: ReceiptChecker = { read: async () => reading };
    const config: BotConfig = { allowedSenders: "*", staffChatIds: ["staff-1"], qrImagePath: "/qr.png", now: () => new Date(2026, 6, 9, 19, 0) };
    const orch = new Orchestrator(new ScriptedLlm([]), store, orders, whatsapp, new MemoryProofStorage(), config, checker);
    const order = await orders.confirm(
      "57300",
      { items: [{ productId: "alitas_16", name: "Combo 16 alitas", quantity: 1, unitPriceCop: 34000 }],
        customerName: "Ana", deliveryAddress: "Cra 110 # 39B-39", zone: "0.8 km", deliveryFeeCop: 3000,
        deliveryLat: 6.25, deliveryLng: -75.62 },
      "transfer",
    );
    const s = store.get("57300");
    s.lastOrderId = order.id;
    store.save(s);
    await orch.handleImage("57300", "media-1");
    return { repo, whatsapp, order };
  }

  it("asks for a real receipt and does not bother staff when the image is not one", async () => {
    const { repo, whatsapp, order } = await setup({ isPaymentReceipt: false, amountCop: null, bank: null, date: null, reference: null });
    expect((await repo.findById(order.id))?.status).toBe("awaiting_payment");
    expect(whatsapp.sent.some((m) => m.to === "staff-1")).toBe(false);
    expect(whatsapp.sent.some((m) => m.kind === "text" && m.text.includes("no parece un comprobante"))).toBe(true);
  });

  it("accepts a bank movements screenshot when the bank gave no formal receipt", async () => {
    const { repo, whatsapp, order } = await setup({ isPaymentReceipt: false, showsPayment: true, amountCop: 37000, bank: "Bancolombia", date: "16 DIC 2026", reference: null });
    const updated = await repo.findById(order.id);
    expect(updated?.status).toBe("pending_review");
    expect(updated?.proofCheck).toContain("No es un comprobante formal");
    expect(whatsapp.sent.some((m) => m.kind === "text" && m.to === "57300" && m.text.includes("en revisión"))).toBe(true);
    expect(whatsapp.sent.some((m) => m.to === "staff-1")).toBe(true);
  });

  it("tells the customer a movements screenshot also works when the image shows no payment", async () => {
    const { whatsapp } = await setup({ isPaymentReceipt: false, showsPayment: false, amountCop: null, bank: null, date: null, reference: null });
    expect(whatsapp.sent.some((m) => m.kind === "text" && m.text.includes("Movimientos"))).toBe(true);
  });

  it("stores the reading and sends the staff template with map link and buttons", async () => {
    const { repo, whatsapp, order } = await setup({ isPaymentReceipt: true, amountCop: 30000, bank: "Nequi", date: null, reference: null });
    const updated = await repo.findById(order.id);
    expect(updated?.status).toBe("pending_review");
    expect(updated?.proofCheck).toContain("⚠️");
    const tpl = whatsapp.sent.find((m) => m.kind === "template");
    expect(tpl && tpl.kind === "template" && tpl.name).toBe("pedido_pendiente_revision");
    if (tpl?.kind === "template") {
      expect(tpl.to).toBe("staff-1");
      expect(tpl.bodyParams.join(" ")).toContain("https://maps.google.com/?q=6.25,-75.62");
      expect(tpl.buttonPayloads).toEqual([`proof:${order.id}`, `approve:${order.id}`]);
    }
  });
});

describe("Orchestrator.handleLocation stores coordinates", () => {
  it("keeps lat/lng on the draft for the courier map link", async () => {
    const { orch, store } = build(new ScriptedLlm([]));
    await orch.handleLocation("57300", 6.2564, -75.621668);
    expect(store.get("57300").draft).toMatchObject({ deliveryLat: 6.2564, deliveryLng: -75.621668 });
  });
});


describe("Orchestrator staff alert fallback", () => {
  it("falls back to plain text when the template cannot be sent", async () => {
    const repo = new MemoryOrderRepository();
    const { orch, whatsapp } = build(new ScriptedLlm([]), repo);
    whatsapp.sendTemplate = async () => { throw new Error("template not approved"); };
    whatsapp.sendButtons = async () => { throw new Error("outside 24h window"); };
    const order = await new OrderService(repo).confirm(
      "57300",
      { items: [{ productId: "alitas_8", name: "Combo 8 alitas", quantity: 1, unitPriceCop: 18000 }],
        customerName: "Ana", deliveryAddress: "Cra 1", zone: "1 km", deliveryFeeCop: 4000 },
      "cash",
    );
    await orch.notifyStaffPendingReview(order);
    expect(whatsapp.sent.some((m) => m.to === "staff-1" && m.kind === "text" && m.text.includes(`aprobar #${order.id}`))).toBe(true);
  });
});

describe("Orchestrator closed-hours contacts", () => {
  it("remembers who wrote while closed, and forgets them once they write while open", async () => {
    const { MemoryClosedHoursContacts } = await import("../sessions/closedHoursContacts");
    const contacts = new MemoryClosedHoursContacts();
    let now = new Date(2026, 6, 9, 4, 0);
    const config: BotConfig = { allowedSenders: "*", staffChatIds: ["staff-1"], qrImagePath: "/qr.png", now: () => now };
    const orch = new Orchestrator(
      new ScriptedLlm([{ text: "¡Hola!", toolUses: [], stopReason: "end" }]),
      new MemorySessionStore(), new OrderService(new MemoryOrderRepository()), new FakeWhatsAppClient(),
      new MemoryProofStorage(), config, undefined, contacts,
    );
    const out = await orch.handleText("57300", "hola");
    expect(out.join(" ")).toContain("Te escribimos apenas abramos");

    now = new Date(2026, 6, 9, 19, 0);
    await orch.handleText("57300", "ya abrieron?");
    expect(await contacts.drain()).toEqual([]);
  });
});

describe("Orchestrator token savers", () => {
  it("ends the turn after a location request and drops the model's redundant text", async () => {
    const llm = new ScriptedLlm([
      { text: "¿Me compartes tu ubicación?", toolUses: [{ id: "t1", name: "request_location", input: {} }], stopReason: "tool_use" },
      // no second response scripted: a second LLM call would throw "Script exhausted"
    ]);
    const { orch, whatsapp, store } = build(llm);
    store.get("57300").history.push({ role: "user", content: "hola" }, { role: "assistant", content: "¡Hola!" });
    await orch.handleText("57300", "melo");
    expect(whatsapp.sent.map((m) => m.kind)).toEqual(["location_request"]);
  });

  it("replies to a shared location without the LLM", async () => {
    const { orch, whatsapp } = build(new ScriptedLlm([]));
    await orch.handleLocation("57300", 6.2087, -75.5674); // far away
    const reply = whatsapp.sent.find((m) => m.kind === "text");
    expect(reply && reply.kind === "text" && reply.text).toContain("no tenemos cobertura");
    expect(reply && reply.kind === "text" && reply.text).toContain("pasar a recoger");
  });
});

describe("Orchestrator when Claude is down", () => {
  const down: LlmClient = { complete: async () => { throw new Error("overloaded"); } };

  it("apologizes to the customer and alerts staff, once per outage window", async () => {
    const { orch, whatsapp } = build(down);
    await orch.handleText("57300", "hola");
    await orch.handleText("57300", "hola??");
    const apologies = whatsapp.sent.filter((m) => m.to === "57300" && m.kind === "text" && m.text.includes("problema técnico"));
    expect(apologies).toHaveLength(1);
    const alert = whatsapp.sent.find((m) => m.to === "staff-1");
    // Template, so it also reaches staff outside WhatsApp's 24h window.
    expect(alert && alert.kind === "template" && alert.name).toBe("bot_necesita_ayuda");
    expect(alert && alert.kind === "template" && alert.bodyParams[0]).toBe("+57300");
  });

  it("falls back to plain text when the help template cannot be sent", async () => {
    const { orch, whatsapp } = build(down);
    whatsapp.sendTemplate = async () => { throw new Error("template not approved"); };
    await orch.handleText("57300", "hola");
    expect(whatsapp.sent.some((m) => m.to === "staff-1" && m.kind === "text" && m.text.includes("+57300"))).toBe(true);
  });

  it("still quotes delivery and takes catalog carts, which don't need Claude", async () => {
    const { orch, whatsapp } = build(down);
    await orch.handleOrder("57300", [{ retailerId: "grn0mye6y0", quantity: 1, priceCop: 25000 }]);
    await orch.handleLocation("57300", 6.2564, -75.621668);
    expect(whatsapp.sent.some((m) => m.kind === "text" && m.text.includes("Domicilio: $4.000"))).toBe(true);
  });
});

describe("Orchestrator notifies every staff member", () => {
  it("sends the review alert to all staff, even if one of them fails", async () => {
    const repo = new MemoryOrderRepository();
    const whatsapp = new FakeWhatsAppClient();
    const original = whatsapp.sendTemplate.bind(whatsapp);
    whatsapp.sendButtons = async () => { throw new Error("outside 24h window"); };
    whatsapp.sendTemplate = async (to, ...rest) => {
      if (to === "staff-a") throw new Error("boom");
      return original(to, ...rest);
    };
    whatsapp.sendText = async (to) => { if (to === "staff-a") throw new Error("outside 24h"); };
    const config: BotConfig = { allowedSenders: "*", staffChatIds: ["staff-a", "staff-b"], qrImagePath: "/qr.png", now: () => new Date(2026, 6, 9, 19, 0) };
    const orch = new Orchestrator(new ScriptedLlm([]), new MemorySessionStore(), new OrderService(repo), whatsapp, new MemoryProofStorage(), config);
    const order = await new OrderService(repo).confirm(
      "57300",
      { items: [{ productId: "alitas_8", name: "Combo 8 alitas", quantity: 1, unitPriceCop: 18000 }],
        customerName: "Ana", deliveryAddress: "Cra 1", zone: "1 km", deliveryFeeCop: 4000 },
      "cash",
    );
    await orch.notifyStaffPendingReview(order);
    expect(whatsapp.sent.some((m) => m.to === "staff-b" && m.kind === "template")).toBe(true);
  });
});

describe("Orchestrator greeting", () => {
  it("greets by WhatsApp first name on the first message, before the model replies", async () => {
    const llm = new ScriptedLlm([{ text: "", toolUses: [{ id: "t1", name: "request_location", input: {} }], stopReason: "tool_use" }]);
    const { orch, whatsapp, store } = build(llm);
    await orch.handleText("57300", "me mandan unas alitas de 42k", "santiago palacio");
    expect(whatsapp.sent[0]).toMatchObject({ kind: "text", text: "¡Hola Santiago! 👋 Bienvenido/a a Ali~club 🍔🍗" });
    expect(whatsapp.sent[1].kind).toBe("location_request");
    expect(JSON.stringify(store.get("57300").history[0])).toContain("no vuelvas a saludar");
  });

  it("does not greet again later in the conversation", async () => {
    const { orch, whatsapp } = build(new ScriptedLlm([
      { text: "¿Qué te provoca?", toolUses: [], stopReason: "end" },
      { text: "Listo", toolUses: [], stopReason: "end" },
    ]));
    await orch.handleText("57300", "hola", "Ana");
    await orch.handleText("57300", "16 alitas", "Ana");
    expect(whatsapp.sent.filter((m) => m.kind === "text" && m.text.startsWith("¡Hola"))).toHaveLength(1);
  });

  it("uses the name only when it looks like a real name", () => {
    expect(greetingName("Santiago Palacio")).toBe("Santiago");
    expect(greetingName("🌸✨")).toBeNull();
    expect(greetingName(".")).toBeNull();
    expect(greetingName(undefined)).toBeNull();
    expect(greetingName("JOSÉ")).toBe("José");
  });
});

describe("Orchestrator voice notes", () => {
  it("handles the transcript like a typed message, flagged as a voice note", async () => {
    const seen: string[] = [];
    const llm: LlmClient = {
      async complete(_s, history) {
        seen.push(JSON.stringify(history));
        return { text: "Listo, ¿algo más?", toolUses: [], stopReason: "end" };
      },
    };
    const { orch, whatsapp } = build(llm);
    whatsapp.transcripts.set("wamid.v1", "quiero 16 alitas y una gaseosa");
    await orch.handleAudio("57300", "wamid.v1", "Ana");
    expect(seen[0]).toContain("[Nota de voz transcrita] quiero 16 alitas y una gaseosa");
    expect(whatsapp.sent.some((m) => m.kind === "text" && m.text === "Listo, ¿algo más?")).toBe(true);
  });

  it("asks the customer to type when there is no transcript, without calling the LLM", async () => {
    const { orch, whatsapp } = build(new ScriptedLlm([]));
    await orch.handleAudio("57300", "wamid.v2");
    expect(whatsapp.sent).toEqual([{ to: "57300", kind: "text", text: "No pude escuchar bien tu audio 🙉 ¿Me lo escribes, porfa?" }]);
  });
});

describe("reminder for an order left half done", () => {
  it("says once what is missing, and stays quiet when there is nothing to close or the customer spoke last", async () => {
    const { orch, store, whatsapp } = build(new ScriptedLlm([]));
    expect(await orch.nudge("57300")).toBe(false);
    // Asked something, nothing ordered yet: one gentle reminder, and never a reminder of a reminder.
    const quiet = store.get("57301");
    quiet.history.push({ role: "assistant", content: [{ type: "text", text: "¿Qué se te antoja hoy?" }] });
    expect(await orch.nudge("57301")).toBe(true);
    expect(await orch.nudge("57301")).toBe(false);
    const session = store.get("57300");
    session.draft.items.push({ productId: "taco_mixto", name: "Taco mixto", quantity: 1, unitPriceCop: 15000 });
    session.history.push({ role: "user", content: [{ type: "text", text: "un taco mixto" }] });
    expect(await orch.nudge("57300")).toBe(false);
    session.history.push({ role: "assistant", content: [{ type: "text", text: "¿Es a domicilio o recoges?" }] });
    expect(await orch.nudge("57300")).toBe(true);
    expect(whatsapp.sent.at(-1)).toMatchObject({ to: "57300", text: expect.stringContaining("Para poder cerrar y montar tu pedido solo me falta saber si es a domicilio") });
    session.draft.zone = "Sector Filo";
    session.draft.customerName = "Ana";
    session.draft.deliveryAddress = "La mano verde";
    expect(Orchestrator.missingText(session.draft)).toContain("cómo pagas");
    // Chose transfer and never sent the proof.
    const { orch: o2, store: s2, orders: or2, whatsapp: w2 } = build(new ScriptedLlm([]));
    await or2.confirm("57302", { items: [{ productId: "taco_mixto", name: "Taco mixto", quantity: 1, unitPriceCop: 15000 }], customerName: "Ana", deliveryAddress: "x", zone: "Sector Filo", deliveryFeeCop: 4000 }, "transfer");
    s2.get("57302").history.push({ role: "assistant", content: [{ type: "text", text: "Te envié el QR." }] });
    expect(await o2.nudge("57302")).toBe(true);
    expect(w2.sent.at(-1)).toMatchObject({ text: expect.stringContaining("comprobante de la transferencia") });
  });
});

describe("a reply cut off in the middle of a tool call", () => {
  it("does not run the half-written call, asks again and keeps the chat valid", async () => {
    const llm = new ScriptedLlm([
      { text: "", toolUses: [{ id: "t1", name: "add_item", input: { productId: "taco_mixto" } }], stopReason: "end" },
      { text: "Listo, ¿algo más?", toolUses: [], stopReason: "end" },
    ]);
    const { orch, store } = build(llm);
    const out = await orch.handleText("57300", "un taco");
    expect(out).toEqual(["Listo, ¿algo más?"]);
    const h = store.get("57300").history as any[];
    expect(h[2].content[0]).toMatchObject({ type: "tool_result", tool_use_id: "t1" });
    expect(store.get("57300").draft.items).toHaveLength(0);
  });

  it("repairs a chat that was already left with unanswered tool calls", () => {
    const h: any[] = [
      { role: "user", content: [{ type: "text", text: "hola" }] },
      { role: "assistant", content: [{ type: "tool_use", id: "a", name: "remove_item", input: {} }, { type: "tool_use", id: "b", name: "add_item", input: {} }] },
      { role: "user", content: [{ type: "text", text: "Para el salón rojo" }] },
    ];
    healHistory(h);
    expect(h).toHaveLength(4);
    expect(h[2].content.map((b: any) => b.tool_use_id)).toEqual(["a", "b"]);
    healHistory(h);
    expect(h).toHaveLength(4);
  });
});
