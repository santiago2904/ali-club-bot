import { resetSettings, setSoldOut, setZoneOff } from "../config/runtimeSettings";
import { describe, it, expect } from "vitest";
import { runTool, TOOL_DEFS, inventedServing, type ToolContext } from "./tools";
import { MemorySessionStore } from "../sessions/sessionStore";
import { OrderService } from "../orders/orderService";
import { MemoryOrderRepository } from "../orders/memoryOrderRepository";
import { FakeWhatsAppClient } from "../whatsapp/client";
import { isPickup, itemLabel } from "../domain/order";
import { CATALOG_ENABLED } from "../config/menu";
import { setDeliveryEnabled } from "../config/delivery";

function ctx(): ToolContext {
  const store = new MemorySessionStore();
  return {
    session: store.get("57300"),
    store,
    orders: new OrderService(new MemoryOrderRepository()),
    whatsapp: new FakeWhatsAppClient(),
    qrImagePath: "/qr.png",
  };
}

describe("runTool", () => {
  it("get_menu lists products", async () => {
    const { result } = await runTool("get_menu", {}, ctx());
    expect(result).toContain("alitas");
  });

  it("request_location sends a location request", async () => {
    const c = ctx();
    await runTool("request_location", {}, c);
    expect((c.whatsapp as FakeWhatsAppClient).sent.some((m) => m.kind === "location_request")).toBe(true);
  });

  it("set_pickup lets the customer order without location or address, with no delivery fee", async () => {
    const c = ctx();
    await runTool("add_item", { productId: "alitas_8", quantity: 1, notes: "BBQ, papas con rosada" }, c);
    await runTool("set_pickup", {}, c);
    await runTool("set_customer_details", { name: "Ana" }, c);
    const { result, confirmedOrderId } = await runTool("confirm_order", { paymentMethod: "cash" }, c);
    expect(confirmedOrderId).toBeDefined();
    const order = await c.orders.getById(confirmedOrderId!);
    expect(order && isPickup(order)).toBe(true);
    expect(order?.deliveryFeeCop).toBe(0);
    expect(order?.totalCop).toBe(18000);
    expect(result).toContain("recoge");
  });

  it("summarize_order shows pickup instead of a delivery address", async () => {
    const c = ctx();
    await runTool("add_item", { productId: "alitas_8", quantity: 1, notes: "BBQ, papas con rosada" }, c);
    await runTool("set_pickup", {}, c);
    const { result } = await runTool("summarize_order", {}, c);
    expect(result).toContain("Recoge en el local");
    expect(result).not.toContain("Domicilio:");
  });

  it("request_location offers pickup only when delivery is switched off", async () => {
    const c = ctx();
    setDeliveryEnabled(false);
    try {
      const { result } = await runTool("request_location", {}, c);
      expect((c.whatsapp as FakeWhatsAppClient).sent.length).toBe(0);
      expect(result).toContain("no hay servicio a domicilio");
    } finally {
      setDeliveryEnabled(true);
    }
  });

  it("get_order_status lists every recent order of the customer with a plain status", async () => {
    const c = ctx();
    await runTool("add_item", { productId: "alitas_8", quantity: 1, notes: "BBQ, papas con rosada" }, c);
    await runTool("set_pickup", {}, c);
    await runTool("set_customer_details", { name: "Ana" }, c);
    await runTool("confirm_order", { paymentMethod: "transfer" }, c);
    await runTool("add_item", { productId: "taco_mixto", quantity: 2 }, c);
    await runTool("set_pickup", {}, c);
    await runTool("set_customer_details", { name: "Ana" }, c);
    await runTool("confirm_order", { paymentMethod: "cash" }, c);
    const { result } = await runTool("get_order_status", {}, c);
    expect(result).toContain("esperando el comprobante");
    expect(result).toContain("en revisión");
    expect(result).toContain("Taco mixto");
  });

  it("get_order_status says so when the customer has no orders", async () => {
    const { result } = await runTool("get_order_status", {}, ctx());
    expect(result).toContain("no tiene pedidos");
  });

  it("keeps the last delivery data after confirming so the next order can reuse it", async () => {
    const c = ctx();
    await runTool("add_item", { productId: "alitas_8", quantity: 1, notes: "BBQ, papas con rosada" }, c);
    await runTool("set_customer_details", { name: "Ana", address: "Cra 70 # 1-2" }, c);
    Object.assign(c.session.draft, { zone: "0.8 km", deliveryFeeCop: 4000, deliveryLat: 6.25, deliveryLng: -75.62 });
    await runTool("confirm_order", { paymentMethod: "cash" }, c);
    expect(c.session.draft.items).toEqual([]);
    expect(c.session.draft.zone).toBeUndefined();
    await runTool("add_item", { productId: "taco_mixto", quantity: 1 }, c);
    const { result } = await runTool("reuse_last_delivery", {}, c);
    expect(result).toContain("Cra 70 # 1-2");
    expect(c.session.draft).toMatchObject({ customerName: "Ana", deliveryAddress: "Cra 70 # 1-2", zone: "0.8 km", deliveryFeeCop: 4000 });
  });

  it("add_item keeps the customer's notes (sauces, changes) and shows them in the summary and the order", async () => {
    const c = ctx();
    await runTool("add_item", { productId: "alitas_8", quantity: 1, notes: "salsas BBQ y rosada" }, c);
    expect((await runTool("summarize_order", {}, c)).result).toContain("salsas BBQ y rosada");
    await runTool("set_pickup", {}, c);
    await runTool("set_customer_details", { name: "Ana" }, c);
    const { confirmedOrderId } = await runTool("confirm_order", { paymentMethod: "cash" }, c);
    const order = await c.orders.getById(confirmedOrderId!);
    expect(itemLabel(order!.items[0])).toBe("1 x Combo 8 alitas con papas a la francesa (salsas BBQ y rosada)");
  });

  it("the same product with different notes stays on separate lines", async () => {
    const c = ctx();
    await runTool("add_item", { productId: "alitas_8", quantity: 1, notes: "BBQ" }, c);
    await runTool("add_item", { productId: "alitas_8", quantity: 1, notes: "rosada" }, c);
    await runTool("add_item", { productId: "alitas_8", quantity: 2, notes: "BBQ" }, c);
    expect(c.session.draft.items.map((i) => [i.quantity, i.notes])).toEqual([[3, "BBQ"], [1, "rosada"]]);
  });

  it("confirm_order refuses wings without sauces", async () => {
    const c = ctx();
    await runTool("add_item", { productId: "alitas_8", quantity: 1 }, c);
    await runTool("set_pickup", {}, c);
    await runTool("set_customer_details", { name: "Ana" }, c);
    const { result, confirmedOrderId } = await runTool("confirm_order", { paymentMethod: "cash" }, c);
    expect(confirmedOrderId).toBeUndefined();
    expect(result).toContain("salsa");
  });

  it("set_item_notes adds notes to a product already in the order (e.g. from the catalog cart)", async () => {
    const c = ctx();
    await runTool("add_item", { productId: "alitas_8", quantity: 1 }, c);
    await runTool("set_item_notes", { productId: "alitas_8", notes: "BBQ aparte" }, c);
    expect(c.session.draft.items[0].notes).toBe("BBQ aparte");
  });

  it("escalate_to_staff alerts the team with the customer's request", async () => {
    const c = { ...ctx(), staffChatIds: ["staff-1"] };
    const { result } = await runTool("escalate_to_staff", { reason: "Pregunta cuánto falta para su pedido" }, c);
    const alert = (c.whatsapp as FakeWhatsAppClient).sent.find((m) => m.to === "staff-1");
    expect(alert && alert.kind === "template" && alert.name).toBe("bot_necesita_ayuda");
    expect(alert && alert.kind === "template" && alert.bodyParams).toEqual(["+57300", "Pregunta cuánto falta para su pedido"]);
    expect(result).toContain("por este mismo chat");
  });

  it("escalate_to_staff tells staff which open orders the customer has", async () => {
    const c = { ...ctx(), staffChatIds: ["staff-1"] };
    await runTool("add_item", { productId: "taco_mixto", quantity: 1 }, c);
    await runTool("set_pickup", {}, c);
    await runTool("set_customer_details", { name: "Ana" }, c);
    await runTool("confirm_order", { paymentMethod: "cash" }, c);
    await runTool("escalate_to_staff", { reason: "Pregunta\ncuánto falta" }, c);
    const alert = (c.whatsapp as FakeWhatsAppClient).sent.find((m) => m.kind === "template" && m.name === "bot_necesita_ayuda");
    expect(alert && alert.kind === "template" && alert.bodyParams[1]).toBe("Pregunta cuánto falta [pedidos: #1]");
  });

  it("cancel_order cancels an order that is not in preparation yet and tells staff", async () => {
    const c = { ...ctx(), staffChatIds: ["staff-1"] };
    await runTool("add_item", { productId: "taco_mixto", quantity: 1 }, c);
    await runTool("set_pickup", {}, c);
    await runTool("set_customer_details", { name: "Ana" }, c);
    const { confirmedOrderId } = await runTool("confirm_order", { paymentMethod: "cash" }, c);
    const { result } = await runTool("cancel_order", {}, c);
    expect((await c.orders.getById(confirmedOrderId!))?.status).toBe("cancelled");
    expect(result).toContain("cancelado");
    expect((c.whatsapp as FakeWhatsAppClient).sent.some((m) => m.to === "staff-1")).toBe(true);
  });

  it("cancel_order does not cancel an order already in preparation: staff decides", async () => {
    const c = { ...ctx(), staffChatIds: ["staff-1"] };
    await runTool("add_item", { productId: "taco_mixto", quantity: 1 }, c);
    await runTool("set_pickup", {}, c);
    await runTool("set_customer_details", { name: "Ana" }, c);
    const { confirmedOrderId } = await runTool("confirm_order", { paymentMethod: "cash" }, c);
    await c.orders.review(confirmedOrderId!, "approved", "cocina");
    const { result } = await runTool("cancel_order", {}, c);
    expect((await c.orders.getById(confirmedOrderId!))?.status).toBe("approved");
    expect(result).toContain("escalate_to_staff");
  });

  it("set_delivery_zone applies the fixed fee of a known sector, with no location needed", async () => {
    const c = ctx();
    await runTool("add_item", { productId: "taco_mixto", quantity: 1 }, c);
    const { result } = await runTool("set_delivery_zone", { zone: "Belencito Corazón" }, c);
    expect(result).toContain("$9.000");
    await runTool("set_customer_details", { name: "Ana", address: "Cra 1 # 2-3, Belencito Corazón" }, c);
    const { confirmedOrderId } = await runTool("confirm_order", { paymentMethod: "cash" }, c);
    const order = await c.orders.getById(confirmedOrderId!);
    expect(order?.deliveryFeeCop).toBe(9000);
    expect(order?.zone).toBe("Sector Belencito Corazón");
    expect(order?.totalCop).toBe(24000);
  });

  it("refuses a sold-out product and a sector closed today", async () => {
    resetSettings();
    setSoldOut(["taco_mixto"], true);
    setZoneOff("Pandora", true);
    const c = ctx();
    const sold = await runTool("add_item", { productId: "taco_mixto", quantity: 1 }, c);
    expect(sold.result).toContain("agotó");
    expect(c.session.draft.items).toHaveLength(0);
    expect((await runTool("get_menu", {}, c)).result).toContain("Taco mixto — $15.000 (AGOTADO");
    const zone = await runTool("set_delivery_zone", { zone: "pandora" }, c);
    expect(zone.result).toContain("set_pickup");
    expect(c.session.draft.zone).toBeUndefined();
    resetSettings();
  });

  it("switches an unpaid transfer order to cash", async () => {
    const c = ctx();
    await runTool("add_item", { productId: "taco_mixto", quantity: 1 }, c);
    await runTool("set_pickup", {}, c);
    await runTool("set_customer_details", { name: "Ana" }, c);
    const { confirmedOrderId } = await runTool("confirm_order", { paymentMethod: "transfer" }, c);
    c.session.lastOrderId = confirmedOrderId;
    const out = await runTool("pay_cash_instead", {}, c);
    expect(out.result).toContain("EFECTIVO");
    expect(await c.orders.getById(confirmedOrderId!)).toMatchObject({ paymentMethod: "cash", status: "pending_review" });
    expect((await runTool("pay_cash_instead", {}, c)).result).toContain("escalate_to_staff");
  });

  it("joins a second order to one still in the kitchen with no second delivery fee, but not to one that already left", async () => {
    const c = ctx();
    c.staffChatIds = ["staff-1"];
    const order = async (productId: string) => {
      await runTool("add_item", { productId, quantity: 1 }, c);
      await runTool("set_delivery_zone", { zone: "Filo" }, c);
      await runTool("set_customer_details", { name: "Ana", address: "La mano verde" }, c);
      const out = await runTool("confirm_order", { paymentMethod: "cash" }, c);
      return { out, order: (await c.orders.getById(out.confirmedOrderId!))! };
    };
    const first = await order("taco_mixto");
    expect(first.order).toMatchObject({ deliveryFeeCop: 4000, totalCop: 19000 });
    expect(first.order.additionOf ?? null).toBeNull();
    const second = await order("coca_cola_1_5");
    expect(second.out.result).toContain("ADICIÓN");
    expect((c.whatsapp as any).sent.some((m: any) => m.to === "staff-1" && JSON.stringify(m).includes("ADICIÓN al pedido #" + first.order.number))).toBe(true);
    expect(second.order).toMatchObject({ deliveryFeeCop: 0, additionOf: first.order.number });
    expect(second.order.totalCop).toBe(second.order.items[0].unitPriceCop);
    // The first one left with the courier: the next order is its own trip.
    await c.orders.review(first.order.id, "approved", "staff");
    await c.orders.markOnTheWay(first.order.id, "staff");
    await c.orders.review(second.order.id, "rejected", "staff");
    const third = await order("taco_paisa");
    expect(third.order).toMatchObject({ deliveryFeeCop: 4000 });
    expect(third.order.additionOf ?? null).toBeNull();
  });

  it("notes the bill the customer pays with, before or after confirming, without alerting staff", async () => {
    const c = ctx();
    await runTool("add_item", { productId: "taco_mixto", quantity: 1 }, c);
    await runTool("set_delivery_zone", { zone: "Filo" }, c);
    await runTool("set_customer_details", { name: "Ana", address: "La mano verde" }, c);
    await runTool("note_cash_bill", { billCop: 50000 }, c);
    expect(c.session.draft.deliveryAddress).toBe("La mano verde. Paga con $50.000");
    const { confirmedOrderId } = await runTool("confirm_order", { paymentMethod: "cash" }, c);
    const sentBefore = (c.whatsapp as any).sent.length;
    const out = await runTool("note_cash_bill", { billCop: 100000 }, c);
    expect(out.result).toContain("No avises al equipo");
    expect((await c.orders.getById(confirmedOrderId!))?.deliveryAddress).toBe("La mano verde. Paga con $100.000");
    expect((c.whatsapp as any).sent.length).toBe(sentBefore);
  });

  it("attaches a proof that arrived before the order was confirmed", async () => {
    const c = ctx();
    await runTool("add_item", { productId: "taco_mixto", quantity: 1 }, c);
    await runTool("set_pickup", {}, c);
    await runTool("set_customer_details", { name: "Ana" }, c);
    c.session.draft.pendingProof = { path: "/proofs/previo.jpg", check: "Comprobante leído" };
    const { result, confirmedOrderId } = await runTool("confirm_order", { paymentMethod: "transfer" }, c);
    expect(result).toContain("NO envíes el QR");
    expect(await c.orders.getById(confirmedOrderId!)).toMatchObject({ status: "pending_review", proofImagePath: "/proofs/previo.jpg" });
    expect(c.session.draft.pendingProof).toBeUndefined();
  });

  it("does not pretend to save details on an order that is already confirmed", async () => {
    const c = ctx();
    await runTool("add_item", { productId: "taco_mixto", quantity: 1 }, c);
    await runTool("set_pickup", {}, c);
    await runTool("set_customer_details", { name: "Ana" }, c);
    await runTool("confirm_order", { paymentMethod: "cash" }, c);
    const { result } = await runTool("set_customer_details", { name: "Ana", address: "casa blanca, tel 300" }, c);
    expect(result).toContain("NO se guardó");
    expect(c.session.draft.deliveryAddress).toBeUndefined();
  });

  it("asking for the pin drops a doubtful fixed sector", async () => {
    const c = ctx();
    await runTool("set_delivery_zone", { zone: "Plan del Che" }, c);
    await runTool("request_location", {}, c);
    expect(c.session.draft.zone).toBeUndefined();
    expect(c.session.draft.deliveryFeeCop).toBe(0);
  });

  it("set_delivery_zone rejects a sector that has no fixed fee", async () => {
    const c = ctx();
    const { result } = await runTool("set_delivery_zone", { zone: "Laureles" }, c);
    expect(c.session.draft.zone).toBeUndefined();
    expect(result).toContain("request_location");
  });

  it("confirm_order requires a delivery location quote", async () => {
    const c = ctx();
    await runTool("add_item", { productId: "alitas_8", quantity: 1, notes: "BBQ, papas con rosada" }, c);
    await runTool("set_customer_details", { name: "Ana", address: "Cra 70", neighborhood: "Laureles" }, c);
    const { result } = await runTool("confirm_order", { paymentMethod: "cash" }, c);
    expect(result).toContain("ubicación");
  });

  it("add_item adds a known product to the draft", async () => {
    const c = ctx();
    await runTool("add_item", { productId: "alitas_8", quantity: 2 }, c);
    expect(c.session.draft.items[0]).toMatchObject({ productId: "alitas_8", quantity: 2 });
  });

  it("add_item rejects an unknown product", async () => {
    const { result } = await runTool("add_item", { productId: "nope", quantity: 1 }, ctx());
    expect(result.toLowerCase()).toContain("no existe");
  });

  it("confirm_order requires a complete draft", async () => {
    const { result } = await runTool("confirm_order", { paymentMethod: "cash" }, ctx());
    expect(result.toLowerCase()).toContain("falta");
  });

  it("confirm_order (transfer) creates an order and reports its id", async () => {
    const c = ctx();
    await runTool("add_item", { productId: "alitas_8", quantity: 1, notes: "BBQ, papas con rosada" }, c);
    await runTool("set_customer_details", { name: "Ana", address: "Cra 70", neighborhood: "Laureles" }, c);
    Object.assign(c.session.draft, { zone: "0.8 km", deliveryFeeCop: 3000 });
    const { result, confirmedOrderId } = await runTool("confirm_order", { paymentMethod: "transfer" }, c);
    expect(confirmedOrderId).toBeDefined();
    expect(result.toLowerCase()).toContain("transferencia");
  });

  it("send_qr sends the QR image to the customer", async () => {
    const c = ctx();
    await runTool("send_qr", {}, c);
    const wa = c.whatsapp as FakeWhatsAppClient;
    expect(wa.sent.some((m) => m.kind === "image" && m.imagePath === "/qr.png")).toBe(true);
  });

  it("send_qr reminds the customer the order only starts once the transfer is confirmed", async () => {
    const c = ctx();
    await runTool("send_qr", {}, c);
    const wa = c.whatsapp as FakeWhatsAppClient;
    const img = wa.sent.find((m) => m.kind === "image");
    expect(img && img.kind === "image" && img.caption).toContain("solo empezamos a preparar tu pedido cuando confirmemos la transferencia");
  });

  it("confirm_order resets the draft so a second order does not reuse confirmed items", async () => {
    const c = ctx();
    await runTool("add_item", { productId: "alitas_8", quantity: 1, notes: "BBQ, papas con rosada" }, c);
    await runTool("set_customer_details", { name: "Ana", address: "Cra 70", neighborhood: "Laureles" }, c);
    Object.assign(c.session.draft, { zone: "0.8 km", deliveryFeeCop: 3000 });
    await runTool("confirm_order", { paymentMethod: "cash" }, c);
    expect(c.session.draft.items).toEqual([]);
  });

  it("offers the WhatsApp catalog to the model", () => {
    expect(CATALOG_ENABLED).toBe(true);
    expect(TOOL_DEFS.some((t) => t.name === "send_catalog")).toBe(true);
  });

  it("send_catalog sends the interactive catalog", async () => {
    const c = ctx();
    await runTool("send_catalog", {}, c);
    const wa = c.whatsapp as FakeWhatsAppClient;
    expect(wa.sent.some((m) => m.kind === "catalog" && m.to === "57300")).toBe(true);
  });

  it("send_catalog falls back to the text menu when sending fails", async () => {
    const c = ctx();
    (c.whatsapp as FakeWhatsAppClient).sendCatalog = async () => { throw new Error("no catalog"); };
    const { result } = await runTool("send_catalog", {}, c);
    expect(result).toContain("get_menu");
  });

  it("has no approval-capable tool (only human staff can approve)", () => {
    const names = TOOL_DEFS.map((t) => t.name);
    for (const forbidden of ["approve_order", "confirm_payment", "approve", "mark_paid"]) {
      expect(names).not.toContain(forbidden);
    }
  });
});

describe("inventedServing", () => {
  const said = (text: string) => [{ role: "user", content: [{ type: "text", text }] }];
  it("warns when the note says aparte and the customer only named sauces", () => {
    const h = said("Un combos de x8 (Picante, miel mostaza) Salsa para las papas: rosada piña y ajo");
    expect(inventedServing("alitas aparte en picante y miel mostaza; papas con rosada", h)).toContain('"aparte"');
    expect(inventedServing("alitas bañadas en picante", h)).toContain('"bañadas"');
    expect(inventedServing("alitas en picante y miel mostaza; papas con rosada", h)).toBe("");
  });
  it("stays quiet when the customer said it, even misspelled", () => {
    expect(inventedServing("alitas con BBQ picante aparte", said("la salsa de las alitas BBQ PICANTE APATRE"))).toBe("");
    expect(inventedServing("alitas bañadas en BBQ", said("Baladas porfa"))).toBe("");
    expect(inventedServing("papas con salsa roja aparte en tarrito", said("salsa roja pero aparte en un tarrito"))).toBe("");
  });
});
