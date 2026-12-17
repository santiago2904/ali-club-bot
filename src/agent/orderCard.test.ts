import { describe, it, expect } from "vitest";
import { staffOrderCard } from "./orderCard";
import type { Order } from "../domain/order";
import { PICKUP_ADDRESS, PICKUP_ZONE } from "../domain/order";

const base: Order = {
  id: "o1", number: 12, customerPhone: "573145051793", customerName: "Zarco",
  items: [
    { productId: "hamburguesa_quesuda_doble", name: "Hamburguesa quesuda doble", quantity: 1, unitPriceCop: 21000 },
    { productId: "alitas_8", name: "Combo 8 alitas con papas a la francesa", quantity: 2, unitPriceCop: 18000, notes: "alitas en BBQ, papas con rosada" },
  ],
  deliveryAddress: PICKUP_ADDRESS, zone: PICKUP_ZONE, deliveryLat: null, deliveryLng: null, deliveryFeeCop: 0,
  subtotalCop: 57000, totalCop: 57000, paymentMethod: "cash", proofImagePath: null, proofCheck: null,
  status: "pending_review", createdAt: new Date(), reviewedBy: null, reviewedAt: null,
};

describe("staffOrderCard", () => {
  it("shows a pickup order with one product per line and the notes under it", () => {
    expect(staffOrderCard(base)).toBe(
      [
        "🔔 *Pedido #12* · por revisar",
        "",
        "👤 Zarco · +573145051793",
        "🏠 *Recoge en el local*",
        "",
        "• 1 × Hamburguesa quesuda doble",
        "• 2 × Combo 8 alitas con papas a la francesa",
        "    ↳ _alitas en BBQ, papas con rosada_",
        "",
        "💵 *Total: $57.000* · Efectivo al recoger",
        "",
        "Para rechazar: rechazar #12 motivo",
      ].join("\n"),
    );
  });

  it("shows a delivery order with address, map, fee and the proof reading", () => {
    const card = staffOrderCard({
      ...base, deliveryAddress: "Cra 109 # 39-22 casa azul", zone: "Sector Filo", deliveryLat: 6.25, deliveryLng: -75.62,
      deliveryFeeCop: 4000, totalCop: 61000, paymentMethod: "transfer", proofCheck: "Comprobante leído: Nequi, $61.000 (✅ monto coincide).",
    });
    expect(card).toContain("🛵 *Domicilio* · Sector Filo\nCra 109 # 39-22 casa azul\nhttps://maps.google.com/?q=6.25,-75.62");
    expect(card).toContain("💵 *Total: $61.000* (domicilio $4.000) · Transferencia");
    expect(card).toContain("Comprobante leído: Nequi");
  });
});
