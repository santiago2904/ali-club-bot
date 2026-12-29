import type { Order, OrderItem, OrderStatus, PaymentMethod } from "../domain/order";

export const ORDER_REPOSITORY = Symbol("OrderRepository");

export interface CreateOrderInput {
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
  status: OrderStatus;
  additionOf?: number | null;
}

export interface OrderRepository {
  create(input: CreateOrderInput): Promise<Order>;
  findById(id: string): Promise<Order | null>;
  findByNumber(number: number): Promise<Order | null>;
  /** Atomically stores the proof AND moves the order to pending_review. */
  attachProof(id: string, proofImagePath: string, proofCheck: string | null): Promise<Order>;
  setKitchenTurn(id: string, turn: string): Promise<Order>;
  setDeliveryAddress(id: string, address: string): Promise<Order>;
  setPosLink(id: string, posName: string, posSession: unknown): Promise<Order>;
  /** Unpaid transfer order → cash, straight to review. Null if it was not waiting for payment. */
  switchToCash(id: string): Promise<Order | null>;
  /**
   * Conditionally transitions the order from `expectedFrom` to `to` in a single
   * atomic write. Returns the updated order, or null if the order was no longer
   * in `expectedFrom` (i.e. someone else already transitioned it — race lost).
   */
  transition(id: string, expectedFrom: OrderStatus, to: OrderStatus, reviewedBy: string): Promise<Order | null>;
  findApprovedSince(since: Date): Promise<Order[]>;
  /** A customer's orders created since `since`, oldest first. */
  findByPhoneSince(phone: string, since: Date): Promise<Order[]>;
  /** Orders still in progress (not delivered, cancelled or rejected), oldest first. */
  findOpenSince(since: Date): Promise<Order[]>;
}
