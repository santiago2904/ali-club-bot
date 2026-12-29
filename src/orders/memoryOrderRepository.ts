import type { Order, OrderStatus } from "../domain/order";
import type { CreateOrderInput, OrderRepository } from "./orderRepository";

export class MemoryOrderRepository implements OrderRepository {
  private orders = new Map<string, Order>();
  private seq = 0;

  async create(input: CreateOrderInput): Promise<Order> {
    const id = String(++this.seq);
    const order: Order = {
      id,
      number: this.seq,
      ...input,
      proofImagePath: null,
      proofCheck: null,
      createdAt: new Date(),
      reviewedBy: null,
      reviewedAt: null,
    };
    this.orders.set(id, order);
    return order;
  }

  async findById(id: string): Promise<Order | null> {
    return this.orders.get(id) ?? null;
  }

  async findByNumber(number: number): Promise<Order | null> {
    return [...this.orders.values()].find((o) => o.number === number) ?? null;
  }

  async switchToCash(id: string): Promise<Order | null> {
    const order = this.orders.get(id);
    if (!order || order.status !== "awaiting_payment") return null;
    const updated: Order = { ...order, paymentMethod: "cash", status: "pending_review" };
    this.orders.set(id, updated);
    return updated;
  }

  async setPosLink(id: string, posName: string, posSession: unknown): Promise<Order> {
    const updated: Order = { ...this.orders.get(id)!, posName, posSession };
    this.orders.set(id, updated);
    return updated;
  }

  async setDeliveryAddress(id: string, address: string): Promise<Order> {
    const updated: Order = { ...this.orders.get(id)!, deliveryAddress: address };
    this.orders.set(id, updated);
    return updated;
  }

  async setKitchenTurn(id: string, turn: string): Promise<Order> {
    const updated: Order = { ...this.orders.get(id)!, kitchenTurn: turn };
    this.orders.set(id, updated);
    return updated;
  }

  async attachProof(id: string, proofImagePath: string, proofCheck: string | null): Promise<Order> {
    const order = this.mustGet(id);
    const updated: Order = { ...order, proofImagePath, proofCheck, status: "pending_review" };
    this.orders.set(id, updated);
    return updated;
  }

  async transition(
    id: string,
    expectedFrom: OrderStatus,
    to: OrderStatus,
    reviewedBy: string,
  ): Promise<Order | null> {
    const order = this.mustGet(id);
    if (order.status !== expectedFrom) return null;
    const updated: Order = { ...order, status: to, reviewedBy, reviewedAt: new Date() };
    this.orders.set(id, updated);
    return updated;
  }

  async findApprovedSince(since: Date): Promise<Order[]> {
    return [...this.orders.values()].filter((o) => ["approved", "ready", "on_the_way", "delivered"].includes(o.status) && o.createdAt >= since);
  }

  async findByPhoneSince(phone: string, since: Date): Promise<Order[]> {
    return [...this.orders.values()]
      .filter((o) => o.customerPhone === phone && o.createdAt >= since)
      .sort((a, b) => a.number - b.number);
  }

  async findOpenSince(since: Date): Promise<Order[]> {
    return [...this.orders.values()]
      .filter((o) => !["delivered", "cancelled", "rejected", "building"].includes(o.status) && o.createdAt >= since)
      .sort((a, b) => a.number - b.number);
  }

  private mustGet(id: string): Order {
    const order = this.orders.get(id);
    if (!order) throw new Error(`Order ${id} not found`);
    return order;
  }
}
