export type PaymentMethod = "transfer" | "cash";

export type OrderStatus =
  | "building"
  | "awaiting_payment"
  | "pending_review"
  | "approved"
  /** Staff said "listo #N": ready to pick up / leaving with the courier. */
  | "ready"
  /** Staff or the courier said "salio #N": it really left the shop. */
  | "on_the_way"
  /** Staff or the courier said "entregado #N". */
  | "delivered"
  /** The customer cancelled before the kitchen started. */
  | "cancelled"
  | "rejected";

export interface OrderItem {
  productId: string;
  name: string;
  quantity: number;
  unitPriceCop: number;
  /** What the kitchen must know: sauces, "sin cebolla", etc. */
  notes?: string;
}

/** How an item reads for the customer, the staff and the courier. */
export function itemLabel(i: OrderItem): string {
  return `${i.quantity} x ${i.name}${i.notes ? ` (${i.notes})` : ""}`;
}

export interface OrderDraft {
  items: OrderItem[];
  customerName?: string;
  deliveryAddress?: string;
  zone?: string;
  deliveryLat?: number;
  deliveryLng?: number;
  deliveryFeeCop: number;
  /** Name and delivery data of the customer's previous order, offered for reuse on the next one. */
  previous?: Omit<OrderDraft, "items" | "previous" | "lastCartId" | "pendingProof">;
  /** Message id of the last catalog cart added, so a redelivered webhook does not add it twice. */
  lastCartId?: string;
  /** A payment proof that arrived before the order was confirmed; attached when it is. */
  pendingProof?: { path: string; check: string | null };
}

export interface Order {
  id: string;
  /** Short, human-friendly sequential number shown to customers and staff (#12). */
  number: number;
  customerPhone: string;
  customerName: string;
  items: OrderItem[];
  deliveryAddress: string;
  zone: string;
  deliveryLat: number | null;
  deliveryLng: number | null;
  deliveryFeeCop: number;
  subtotalCop: number;
  totalCop: number;
  paymentMethod: PaymentMethod;
  proofImagePath: string | null;
  /** Automatic reading of the payment proof (never an approval). */
  proofCheck: string | null;
  status: OrderStatus;
  createdAt: Date;
  reviewedBy: string | null;
  reviewedAt: Date | null;
  /** Turn the kitchen's point of sale gave this order; it is the number staff calls out, not `number`. */
  kitchenTurn?: string | null;
  /** Number of the customer's earlier order, still in the kitchen, that this one adds to: same trip, no second delivery fee. */
  additionOf?: number | null;
  /** Path of this order in the point of sale, once it was sent there. */
  posName?: string | null;
  /** Point of sale session that created it; only that session can read its state back. */
  posSession?: unknown;
}

export function calcSubtotalCop(items: OrderItem[]): number {
  return items.reduce((sum, i) => sum + i.quantity * i.unitPriceCop, 0);
}

export function calcTotalCop(subtotalCop: number, deliveryFeeCop: number): number {
  return subtotalCop + deliveryFeeCop;
}

export function mapsLink(order: Pick<Order, "deliveryLat" | "deliveryLng">): string {
  return order.deliveryLat != null && order.deliveryLng != null
    ? `https://maps.google.com/?q=${order.deliveryLat},${order.deliveryLng}`
    : "Sin ubicación compartida";
}

// lazy: pickup is encoded in zone/address (no schema change); add a `fulfillment` column if reports need it.
export const PICKUP_ZONE = "Recoge en local";
export const PICKUP_ADDRESS = "RECOGE EN EL LOCAL";

export function isPickup(o: { zone?: string }): boolean {
  return o.zone === PICKUP_ZONE;
}

/** What the customer hears when asking how an order is going. */
export function statusText(o: Pick<Order, "status" | "zone">): string {
  switch (o.status) {
    case "awaiting_payment": return "esperando el comprobante de la transferencia (aún no se prepara)";
    case "pending_review": return "en revisión del local";
    case "approved": return "confirmado y en preparación";
    case "ready": return isPickup(o) ? "listo para recoger en el local" : "listo en cocina, esperando que salga con el domiciliario (todavía NO va en camino)";
    case "on_the_way": return "ya salió del local, va en camino con el domiciliario";
    case "delivered": return isPickup(o) ? "ya fue entregado en el local" : "ya fue entregado";
    case "cancelled": return "cancelado";
    case "rejected": return "no se pudo confirmar";
    default: return "en proceso";
  }
}

export function emptyDraft(): OrderDraft {
  return { items: [], deliveryFeeCop: 0 };
}

const TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  building: ["awaiting_payment", "pending_review"],
  awaiting_payment: ["pending_review", "cancelled"],
  pending_review: ["approved", "rejected", "cancelled"],
  // The courier may report delivery without the kitchen having typed "listo".
  approved: ["ready", "on_the_way", "delivered"],
  ready: ["on_the_way", "delivered"],
  on_the_way: ["delivered"],
  delivered: [],
  cancelled: [],
  rejected: [],
};

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  return TRANSITIONS[from].includes(to);
}
