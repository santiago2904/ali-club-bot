import { Injectable } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import type { Order, OrderItem, OrderStatus, PaymentMethod } from "../domain/order";
import type { CreateOrderInput, OrderRepository } from "./orderRepository";

type Row = {
  id: string; number: number; customerPhone: string; customerName: string; items: unknown;
  deliveryAddress: string; zone: string; deliveryLat: number | null; deliveryLng: number | null; deliveryFeeCop: number; subtotalCop: number;
  totalCop: number; paymentMethod: string; proofImagePath: string | null; proofCheck: string | null; status: string;
  createdAt: Date; reviewedBy: string | null; reviewedAt: Date | null; kitchenTurn?: string | null; additionOf?: number | null; posName?: string | null; posSession?: unknown;
};

function toOrder(row: Row): Order {
  return {
    id: row.id,
    number: row.number,
    customerPhone: row.customerPhone,
    customerName: row.customerName,
    items: row.items as OrderItem[],
    deliveryAddress: row.deliveryAddress,
    zone: row.zone,
    deliveryLat: row.deliveryLat,
    deliveryLng: row.deliveryLng,
    deliveryFeeCop: row.deliveryFeeCop,
    subtotalCop: row.subtotalCop,
    totalCop: row.totalCop,
    paymentMethod: row.paymentMethod as PaymentMethod,
    proofImagePath: row.proofImagePath,
    proofCheck: row.proofCheck,
    status: row.status as OrderStatus,
    createdAt: row.createdAt,
    reviewedBy: row.reviewedBy,
    reviewedAt: row.reviewedAt,
    kitchenTurn: row.kitchenTurn ?? null,
    additionOf: row.additionOf ?? null,
    posName: row.posName ?? null,
    posSession: row.posSession ?? null,
  };
}

@Injectable()
export class PrismaOrderRepository implements OrderRepository {
  constructor(private prisma: PrismaClient) {}

  async create(input: CreateOrderInput): Promise<Order> {
    const row = await this.prisma.order.create({
      data: { ...input, items: input.items as unknown as object },
    });
    return toOrder(row as Row);
  }

  async findById(id: string): Promise<Order | null> {
    const row = await this.prisma.order.findUnique({ where: { id } });
    return row ? toOrder(row as Row) : null;
  }

  async findByNumber(number: number): Promise<Order | null> {
    const row = await this.prisma.order.findUnique({ where: { number } });
    return row ? toOrder(row as Row) : null;
  }

  async switchToCash(id: string): Promise<Order | null> {
    const { count } = await this.prisma.order.updateMany({ where: { id, status: "awaiting_payment" }, data: { paymentMethod: "cash", status: "pending_review" } });
    if (!count) return null;
    return toOrder((await this.prisma.order.findUniqueOrThrow({ where: { id } })) as Row);
  }

  async setPosLink(id: string, posName: string, posSession: unknown): Promise<Order> {
    return toOrder((await this.prisma.order.update({ where: { id }, data: { posName, posSession: posSession as object } })) as Row);
  }

  async setDeliveryAddress(id: string, address: string): Promise<Order> {
    return toOrder((await this.prisma.order.update({ where: { id }, data: { deliveryAddress: address } })) as Row);
  }

  async setKitchenTurn(id: string, turn: string): Promise<Order> {
    return toOrder(await this.prisma.order.update({ where: { id }, data: { kitchenTurn: turn } }));
  }

  async attachProof(id: string, proofImagePath: string, proofCheck: string | null): Promise<Order> {
    const row = await this.prisma.order.update({
      where: { id },
      data: { proofImagePath, proofCheck, status: "pending_review" },
    });
    return toOrder(row as Row);
  }

  async findApprovedSince(since: Date): Promise<Order[]> {
    const rows = await this.prisma.order.findMany({ where: { status: { in: ["approved", "ready", "on_the_way", "delivered"] }, createdAt: { gte: since } } });
    return rows.map((r) => toOrder(r as Row));
  }

  async findOpenSince(since: Date): Promise<Order[]> {
    const rows = await this.prisma.order.findMany({
      where: { status: { notIn: ["delivered", "cancelled", "rejected", "building"] }, createdAt: { gte: since } },
      orderBy: { number: "asc" },
    });
    return rows.map((r) => toOrder(r as Row));
  }

  async findByPhoneSince(phone: string, since: Date): Promise<Order[]> {
    const rows = await this.prisma.order.findMany({
      where: { customerPhone: phone, createdAt: { gte: since } },
      orderBy: { createdAt: "asc" },
    });
    return rows.map((r) => toOrder(r as Row));
  }

  async transition(
    id: string,
    expectedFrom: OrderStatus,
    to: OrderStatus,
    reviewedBy: string,
  ): Promise<Order | null> {
    const res = await this.prisma.order.updateMany({
      where: { id, status: expectedFrom },
      data: { status: to, reviewedBy, reviewedAt: new Date() },
    });
    if (res.count === 0) return null;
    return this.findById(id);
  }
}
