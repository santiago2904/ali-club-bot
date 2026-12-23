import { describe, it, expect } from "vitest";
import { PendingReminder } from "./pendingReminder";
import { OrderService } from "../orders/orderService";
import { MemoryOrderRepository } from "../orders/memoryOrderRepository";
import { FakeWhatsAppClient } from "../whatsapp/client";

describe("PendingReminder", () => {
  it("nudges staff at 10 and 25 minutes, and stops once the order is approved", async () => {
    const orders = new OrderService(new MemoryOrderRepository());
    const wa = new FakeWhatsAppClient();
    let now = Date.now();
    const reminder = new PendingReminder(orders, wa, { staffChatIds: ["staff-1"], qrImagePath: "/qr", allowedSenders: "*", now: () => new Date(now) });
    const draft = { items: [{ productId: "taco_mixto", name: "Taco mixto", quantity: 1, unitPriceCop: 15000 }], customerName: "Ana", deliveryAddress: "Cra 1", zone: "0.4 km", deliveryFeeCop: 4000 };
    const a = await orders.confirm("57300", draft, "cash");
    const b = await orders.confirm("57301", draft, "cash");

    now += 5 * 60_000;
    expect(await reminder.tick()).toBe(0);
    now += 6 * 60_000;
    expect(await reminder.tick()).toBe(2);
    expect(JSON.stringify(wa.sent[0])).toContain(`aprobar ${a.number}`);
    expect(await reminder.tick()).toBe(0);
    await orders.review(b.id, "approved", "staff-1");
    now += 15 * 60_000;
    expect(await reminder.tick()).toBe(1);
    now += 30 * 60_000;
    expect(await reminder.tick()).toBe(0);
  });
});
