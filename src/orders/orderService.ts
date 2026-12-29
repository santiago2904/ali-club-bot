import { Inject, Injectable } from "@nestjs/common";
import {
  calcSubtotalCop, calcTotalCop, canTransition,
  type Order, type OrderDraft, type PaymentMethod,
} from "../domain/order";
import { ORDER_REPOSITORY, type CreateOrderInput, type OrderRepository } from "./orderRepository";

@Injectable()
export class OrderService {
  constructor(@Inject(ORDER_REPOSITORY) private repo: OrderRepository) {}

  /**
   * The customer's order that a new one can still join: accepted or waiting for the shop, same place, not out yet.
   * Once it left with the courier there is nothing to join and the new one is a separate order.
   */
  async joinable(phone: string, draft: OrderDraft): Promise<Order | null> {
    const open = (await this.repo.findByPhoneSince(phone, new Date(Date.now() - 3 * 3_600_000)))
      .filter((o) => ["pending_review", "approved", "ready"].includes(o.status) && o.zone === draft.zone && !o.additionOf);
    return open.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0] ?? null;
  }

  async confirm(phone: string, draft: OrderDraft, paymentMethod: PaymentMethod, additionOf?: number): Promise<Order> {
    if (draft.items.length === 0) throw new Error("Draft has no items");
    if (!draft.customerName) throw new Error("Missing customer name");
    if (!draft.deliveryAddress) throw new Error("Missing delivery address");
    if (!draft.zone) throw new Error("Missing zone");

    const subtotalCop = calcSubtotalCop(draft.items);
    const totalCop = calcTotalCop(subtotalCop, draft.deliveryFeeCop);
    const status = paymentMethod === "transfer" ? "awaiting_payment" : "pending_review";

    const input: CreateOrderInput = {
      customerPhone: phone,
      customerName: draft.customerName,
      items: draft.items,
      deliveryAddress: draft.deliveryAddress,
      zone: draft.zone,
      deliveryLat: draft.deliveryLat ?? null,
      deliveryLng: draft.deliveryLng ?? null,
      deliveryFeeCop: draft.deliveryFeeCop,
      subtotalCop,
      totalCop,
      paymentMethod,
      status,
      ...(additionOf ? { additionOf } : {}),
    };
    return this.repo.create(input);
  }

  async attachProof(orderId: string, proofImagePath: string, proofCheck: string | null = null): Promise<Order> {
    const order = await this.mustGet(orderId);
    if (!canTransition(order.status, "pending_review")) {
      throw new Error(`Cannot attach proof from ${order.status}`);
    }
    return this.repo.attachProof(orderId, proofImagePath, proofCheck);
  }

  async review(
    orderId: string,
    decision: "approved" | "rejected",
    reviewedBy: string,
  ): Promise<Order> {
    const order = await this.mustGet(orderId);
    if (!canTransition(order.status, decision)) {
      throw new Error(`Cannot ${decision} from ${order.status}`);
    }
    const updated = await this.repo.transition(orderId, order.status, decision, reviewedBy);
    if (!updated) throw new Error(`Order ${orderId} already reviewed`);
    return updated;
  }

  /**
   * Top products by units in approved orders over the last `days`.
   * Returns [] until there are at least `minOrders` approved orders, so the bot never claims popularity without data.
   */
  async bestSellers(days = 30, limit = 3, minOrders = 10): Promise<{ name: string; units: number }[]> {
    const orders = await this.repo.findApprovedSince(new Date(Date.now() - days * 86_400_000));
    if (orders.length < minOrders) return [];
    const units = new Map<string, number>();
    for (const o of orders) for (const i of o.items) units.set(i.name, (units.get(i.name) ?? 0) + i.quantity);
    return [...units.entries()]
      .map(([name, u]) => ({ name, units: u }))
      .sort((a, b) => b.units - a.units)
      .slice(0, limit);
  }

  /** The customer's orders of the current shift (last `hours`), oldest first. */
  recentByPhone(phone: string, hours = 12): Promise<Order[]> {
    return this.repo.findByPhoneSince(phone, new Date(Date.now() - hours * 3_600_000));
  }

  /** Staff says the order is ready. Returns null if it was not in `approved`. */
  markReady(orderId: string, by: string): Promise<Order | null> {
    return this.repo.transition(orderId, "approved", "ready", by);
  }

  /** Tonight's orders that are still in progress. */
  openOrders(hours = 12): Promise<Order[]> {
    return this.repo.findOpenSince(new Date(Date.now() - hours * 3_600_000));
  }

  /** The customer could not pay by transfer and will pay cash instead. */
  switchToCash(orderId: string): Promise<Order | null> {
    return this.repo.switchToCash(orderId);
  }

  setPosLink(orderId: string, posName: string, posSession: unknown): Promise<Order> {
    return this.repo.setPosLink(orderId, posName, posSession);
  }

  /** "Paga con $50.000" at the end of the address, replacing an earlier one: the courier reads it there. */
  noteCashBill(order: Order, billCop: number): Promise<Order> {
    const base = order.deliveryAddress.replace(/\.?\s*Paga con \$[\d.]+/i, "").trim();
    return this.repo.setDeliveryAddress(order.id, `${base}. Paga con $${billCop.toLocaleString("es-CO")}`);
  }

  setKitchenTurn(orderId: string, turn: string): Promise<Order> {
    return this.repo.setKitchenTurn(orderId, turn);
  }

  /** Staff or courier says it left the shop. Returns null if it was not approved or ready. */
  async markOnTheWay(orderId: string, by: string): Promise<Order | null> {
    return (
      (await this.repo.transition(orderId, "ready", "on_the_way", by)) ??
      (await this.repo.transition(orderId, "approved", "on_the_way", by))
    );
  }

  /** Staff or courier says it was handed over. Returns null if it was not approved or ready. */
  async markDelivered(orderId: string, by: string): Promise<Order | null> {
    return (
      (await this.repo.transition(orderId, "on_the_way", "delivered", by)) ??
      (await this.repo.transition(orderId, "ready", "delivered", by)) ??
      (await this.repo.transition(orderId, "approved", "delivered", by))
    );
  }

  /** The customer cancels. Only before the kitchen starts; returns null otherwise. */
  async cancel(orderId: string, by: string): Promise<Order | null> {
    return (
      (await this.repo.transition(orderId, "awaiting_payment", "cancelled", by)) ??
      (await this.repo.transition(orderId, "pending_review", "cancelled", by))
    );
  }

  getByNumber(number: number): Promise<Order | null> {
    return this.repo.findByNumber(number);
  }

  getById(orderId: string): Promise<Order | null> {
    return this.repo.findById(orderId);
  }

  private async mustGet(orderId: string): Promise<Order> {
    const order = await this.repo.findById(orderId);
    if (!order) throw new Error(`Order ${orderId} not found`);
    return order;
  }
}
