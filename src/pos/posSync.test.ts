import { describe, it, expect } from "vitest";
import { PosSync } from "./posSync";
import type { PosClient, PosMenu, PosOrderInput, PosOrderState, PosSession } from "./posClient";
import { buildPosOrder, matchPosProduct } from "./posOrder";
import { OrderService } from "../orders/orderService";
import { MemoryOrderRepository } from "../orders/memoryOrderRepository";
import { StaffController } from "../staff/control";
import { FakeWhatsAppClient } from "../whatsapp/client";
import { resetSettings, setPos } from "../config/runtimeSettings";

const menu: PosMenu = {
  products: [
    { id: "P1", nombre: "Combo 8 alitas", precio: 18000, categoria: "Alitas", activo: true, opciones: [], opcionesExcluidas: [], grupos: ["Salsas Alitas", "Salsas Papas", "Lugar Consumo"] },
    { id: "P2", nombre: "QUESUDA Sencilla", precio: 15000, categoria: "Hamburguesas", activo: true, opciones: [], opcionesExcluidas: [], grupos: ["Sin Hamburguesa", "Lugar Consumo"] },
    { id: "P3", nombre: "QUESUDA Especial", precio: 21000, categoria: "Hamburguesas", activo: true, opciones: [], opcionesExcluidas: [], grupos: [] },
    { id: "P4", nombre: "ARTESANAL Doble", precio: 21000, categoria: "Hamburguesas", activo: true, opciones: [], opcionesExcluidas: [], grupos: [] },
    { id: "P5", nombre: "CARNE PERSONAL", precio: 20000, categoria: "Carnes", activo: true, opciones: [], opcionesExcluidas: [], grupos: [] },
  ],
  groups: [
    { id: "Salsas Alitas", valores: ["BBQ", "MIEL MOSTAZA", "PICANTE", "SIN SALSA", "APARTE"].map((nombre) => ({ nombre, precio: 0 })) },
    { id: "Salsas Papas", valores: ["Tomate", "Mostaza", "Rosada", "BBQ", "Dulce maíz"].map((nombre) => ({ nombre, precio: 0 })) },
    { id: "Sin Hamburguesa", valores: [{ nombre: "SIN CEBOLLA", precio: 0 }] },
    { id: "Lugar Consumo", valores: ["Para llevar", "PASAN", "DOMICILIO"].map((nombre) => ({ nombre, precio: 0 })) },
  ],
};

const draft = () => ({
  items: [
    { productId: "alitas_8", name: "Combo 8 alitas con papas a la francesa", quantity: 1, unitPriceCop: 18000, notes: "alitas bañadas en BBQ, papas con roja y maíz" },
    { productId: "hamburguesa_quesuda_sencilla", name: "Hamburguesa quesuda sencilla", quantity: 2, unitPriceCop: 15000, notes: "sin cebolla" },
    { productId: "quatro_400", name: "Quatro 400", quantity: 1, unitPriceCop: 4000 },
  ],
  customerName: "Ana", deliveryAddress: "Cra 1 # 2-3", zone: "Sector Filo", deliveryFeeCop: 4000,
});

class FakePos {
  sent: PosOrderInput[] = [];
  state: PosOrderState = { estado: "nuevo" };
  async createSession(): Promise<PosSession> { return { idToken: "t", refreshToken: "r", uid: "u", expiresAt: Date.now() + 3600_000 }; }
  async menu(session: PosSession) { return { ...menu, session }; }
  async sendOrder(session: PosSession, order: PosOrderInput) { this.sent.push(order); return { name: `docs/${order.documentId}`, session }; }
  async orderState(session: PosSession) { return { state: this.state, session }; }
}

describe("matching the bot's products with the point of sale's", () => {
  const find = (productId: string, name: string, unitPriceCop: number) => matchPosProduct({ productId, name, unitPriceCop }, menu.products)?.id;
  it("finds the same dish under a different name, and never guesses between two", () => {
    expect(find("alitas_8", "Combo 8 alitas con papas a la francesa", 18000)).toBe("P1");
    expect(find("hamburguesa_quesuda_sencilla", "Hamburguesa quesuda sencilla", 15000)).toBe("P2");
    expect(find("hamburguesa_quesuda_doble", "Hamburguesa quesuda doble", 21000)).toBe("P3");
    expect(find("hamburguesa_artesanal_doble", "Hamburguesa artesanal doble", 21000)).toBe("P4");
    expect(find("carne_personal", "Picada de carne llanera personal", 20000)).toBe("P5");
    expect(find("quatro_400", "Quatro 400", 4000)).toBeUndefined();
  });
});

describe("PosSync", () => {
  const setup = async () => {
    resetSettings();
    setPos(true);
    const repo = new MemoryOrderRepository();
    const orders = new OrderService(repo);
    const wa = new FakeWhatsAppClient();
    const pos = new FakePos();
    const sync = new PosSync(orders, new StaffController(orders, wa), pos as unknown as PosClient);
    const order = await orders.confirm("573001234567", draft(), "cash");
    return { repo, orders, wa, pos, sync, order };
  };

  it("sends an order in review once, with options the point of sale understands", async () => {
    const { repo, pos, sync, order } = await setup();
    await sync.tick();
    await sync.tick();
    expect(pos.sent).toHaveLength(1);
    const sent = pos.sent[0];
    expect(sent.documentId).toBe(`wa-${order.number}-${order.id}`);
    expect(sent.documentId).not.toContain("573001234567");
    expect(sent.items.map((i) => [i.id, i.cantidad])).toEqual([["P1", 1], ["P2", 2]]);
    expect(sent.items[0].opciones.map((o) => `${o.grupo}:${o.opcion}`)).toEqual(["Salsas Alitas:BBQ", "Salsas Papas:Tomate", "Salsas Papas:Dulce maíz", "Lugar Consumo:DOMICILIO"]);
    expect(sent).toMatchObject({ pago: "efectivo", domicilioVisto: 4000, totalVisto: 52000, cliente: { sector: "Filo" } });
    expect(sent.nota).toContain("FALTA AGREGAR");
    expect(sent.nota).not.toContain("WhatsApp");
    // The sauces are options already: the ticket does not repeat them as a note.
    expect(sent.items.map((i) => i.nota)).toEqual([undefined, undefined]);
    expect(sent.cliente).toMatchObject({ sector: "Filo", telefono: "573001234567" });
    expect(sent.cliente.indicaciones).toBeUndefined();
    expect((await repo.findById(order.id))?.posName).toBe(`docs/wa-${order.number}-${order.id}`);
  });

  it("approves with the kitchen's turn when the cashier accepts", async () => {
    const { repo, wa, pos, sync, order } = await setup();
    await sync.tick();
    pos.state = { estado: "aceptado", turno: 45, mensaje: "" };
    await sync.tick();
    expect(await repo.findById(order.id)).toMatchObject({ status: "approved", kitchenTurn: "45", reviewedBy: "sistema" });
    expect(wa.sent.some((m) => m.to === "573001234567" && m.kind === "text" && m.text.includes("turno es el *45*"))).toBe(true);
    expect(wa.sent.some((m) => m.to === "sistema")).toBe(false);
  });

  it("follows the kitchen and the courier after the cashier accepts, even when steps are skipped", async () => {
    const { repo, wa, pos, sync, order } = await setup();
    await sync.tick();
    pos.state = { estado: "aceptado", turno: 7 };
    await sync.tick();
    pos.state = { estado: "aceptado", turno: 7, avance: "en_preparacion" };
    await sync.tick();
    await sync.tick();
    expect((await repo.findById(order.id))?.status).toBe("approved");
    pos.state = { estado: "aceptado", turno: 7, avance: "en_camino" };
    await sync.tick();
    await sync.tick();
    expect((await repo.findById(order.id))?.status).toBe("on_the_way");
    pos.state = { estado: "aceptado", turno: 7, avance: "entregado" };
    await sync.tick();
    await sync.tick();
    expect((await repo.findById(order.id))?.status).toBe("delivered");
    expect(wa.sent.filter((m) => m.to === "573001234567" && m.kind === "text" && m.text.includes("en camino"))).toHaveLength(1);
  });

  it("tells the customer why when the cashier rejects", async () => {
    const { repo, wa, pos, sync, order } = await setup();
    await sync.tick();
    pos.state = { estado: "rechazado", mensaje: "No hay alitas" };
    await sync.tick();
    expect((await repo.findById(order.id))?.status).toBe("rejected");
    expect(wa.sent.some((m) => m.to === "573001234567" && m.kind === "text" && m.text.includes("No hay alitas"))).toBe(true);
  });

  it("stops sending and reading with «sistema off», and starts off until staff turns it on", async () => {
    const { repo, pos, sync, order } = await setup();
    const staff = new StaffController((sync as any).orders, new FakeWhatsAppClient(), { posConfigured: true, now: () => new Date() } as any);
    resetSettings();
    await sync.tick();
    expect(pos.sent).toHaveLength(0);
    await staff.handle("sistema on", "573000000001");
    await sync.tick();
    expect(pos.sent).toHaveLength(1);
    await staff.handle("sistema off", "573000000001");
    pos.state = { estado: "aceptado", turno: 3 };
    await sync.tick();
    expect((await repo.findById(order.id))?.status).toBe("pending_review");
  });

  it("does nothing when the point of sale is not configured", async () => {
    const orders = new OrderService(new MemoryOrderRepository());
    await orders.confirm("57300", draft(), "cash");
    await new PosSync(orders, new StaffController(orders, new FakeWhatsAppClient()), null).tick();
  });

  it("keeps in the note only what the options do not say, and the phone the customer gave when WhatsApp hides theirs", async () => {
    const order = (await setup()).order;
    const { input } = buildPosOrder({
      ...order, customerPhone: "2644702056035179", deliveryAddress: "El depósito, apto 201. Cel: 300 123 4567",
      items: [
        { productId: "alitas_8", name: "Combo 8 alitas con papas a la francesa", quantity: 1, unitPriceCop: 18000, notes: "4 en BBQ y 4 en miel mostaza, papas con rosada, bien doradas" },
      ],
    } as any, menu);
    expect(input.items[0].nota).toBe("4 en BBQ y 4 en miel mostaza, bien doradas");
    expect(input.cliente.telefono).toBe("3001234567");
    expect(buildPosOrder({ ...order, customerPhone: "2644702056035179" } as any, menu).input.cliente.telefono).toBe("0000000");
  });

  it("a pickup order goes as PASAN with no address", async () => {
    const { input } = buildPosOrder({ ...(await (await setup()).order), zone: "Recoge en local", deliveryAddress: "RECOGE EN EL LOCAL", deliveryFeeCop: 0 } as any, menu);
    expect(input.cliente.direccion).toBe("");
    expect(input.items[0].opciones.at(-1)?.opcion).toBe("PASAN");
  });
});
