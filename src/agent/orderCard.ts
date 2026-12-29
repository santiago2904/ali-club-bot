import { isPickup, mapsLink, type Order } from "../domain/order";
import { contactLabel } from "../whatsapp/client";

const cop = (n: number) => `$${n.toLocaleString("es-CO")}`;

/** The order as staff reads it on a phone: one product per line, kitchen notes right under each one. */
export function staffOrderCard(order: Order): string {
  const pickup = isPickup(order);
  const where = pickup
    ? ["🏠 *Recoge en el local*"]
    : [
        `🛵 *Domicilio* · ${order.zone}`,
        order.deliveryAddress,
        ...(order.deliveryLat != null && order.deliveryLng != null ? [mapsLink(order)] : []),
      ];
  const items = order.items.flatMap((i) => [`• ${i.quantity} × ${i.name}`, ...(i.notes ? [`    ↳ _${i.notes}_`] : [])]);
  const pay =
    order.paymentMethod === "transfer" ? "Transferencia" : pickup ? "Efectivo al recoger" : "Efectivo contra entrega";
  const fee = pickup ? "" : ` (domicilio ${cop(order.deliveryFeeCop)})`;
  return [
    `🔔 *Pedido #${order.number}* · por revisar`,
    ...(order.additionOf ? [`➕ *ADICIÓN al pedido #${order.additionOf}*: va junto con ese, sin cobrar otro domicilio`] : []),
    "",
    `👤 ${order.customerName} · ${contactLabel(order.customerPhone)}`,
    ...where,
    "",
    ...items,
    "",
    `💵 *Total: ${cop(order.totalCop)}*${fee} · ${pay}`,
    ...(order.paymentMethod === "transfer" ? [order.proofCheck ?? "Revisa el comprobante."] : []),
    "",
    `Para rechazar: rechazar #${order.number} motivo`,
  ].join("\n");
}
