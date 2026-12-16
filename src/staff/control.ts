import { Inject, Injectable, Optional } from "@nestjs/common";
import { BOT_CONFIG, type BotConfig } from "../bot/botConfig";
import { isPickup, itemLabel, mapsLink, type Order } from "../domain/order";
import { isDeliveryEnabled, setDeliveryEnabled } from "../config/delivery";
import { setBotEnabled, setChatBot } from "../bot/botPause";
import { OrderService } from "../orders/orderService";
import { WHATSAPP_CLIENT, type WhatsAppClient } from "../whatsapp/client";

export type StaffCommand =
  | { action: "approve" | "reject"; orderNumber: number; reason?: string }
  | { action: "ready"; orderNumber: number }
  | { action: "delivered"; orderNumber: number }
  | { action: "delivery"; on: boolean }
  | { action: "bot"; on: boolean; phone?: string };

const RE = /^(aprobar|rechazar)\s+#?(\d+)\s*(.*)$/i;
const READY_RE = /^listo\s+#?(\d+)$/i;
const DELIVERED_RE = /^entregad[oa]\s+#?(\d+)$/i;
const BOT_RE = /^bot\s+(on|off)(?:\s+(\+?[\d\s-]{7,20}))?$/i;
const DELIVERY_RE = /^domicilios?\s+(on|off|si|sí|no)$/i;

export function parseStaffCommand(text: string): StaffCommand | null {
  const t = text.trim();
  const ready = READY_RE.exec(t);
  if (ready) return { action: "ready", orderNumber: Number(ready[1]) };
  const bot = BOT_RE.exec(t);
  if (bot) {
    const digits = (bot[2] ?? "").replace(/\D/g, "");
    // Colombian mobiles are typed without the country code.
    const phone = digits.length === 10 ? `57${digits}` : digits;
    return { action: "bot", on: bot[1].toLowerCase() === "on", ...(phone ? { phone } : {}) };
  }
  const delivered = DELIVERED_RE.exec(t);
  if (delivered) return { action: "delivered", orderNumber: Number(delivered[1]) };
  const delivery = DELIVERY_RE.exec(t);
  if (delivery) return { action: "delivery", on: /^(on|si|sí)$/i.test(delivery[1]) };
  const m = RE.exec(t);
  if (!m) return null;
  const action = m[1].toLowerCase() === "aprobar" ? "approve" : "reject";
  const reason = m[3].trim();
  return { action, orderNumber: Number(m[2]), ...(reason ? { reason } : {}) };
}

@Injectable()
export class StaffController {
  constructor(
    private orders: OrderService,
    @Inject(WHATSAPP_CLIENT) private whatsapp: WhatsAppClient,
    @Optional() @Inject(BOT_CONFIG) private config?: BotConfig,
  ) {}

  /** Quick-reply buttons from the staff template: "proof:<number>" or "approve:<number>". */
  async handleButton(payload: string, reviewedBy: string): Promise<void> {
    const [action, num] = payload.split(":");
    if (action === "approve") {
      await this.handle(`aprobar #${num}`, reviewedBy);
      return;
    }
    if (action === "proof") {
      const order = await this.orders.getByNumber(Number(num));
      if (order?.proofImagePath) {
        await this.whatsapp.sendImage(reviewedBy, order.proofImagePath, `Comprobante #${order.number}. ${order.proofCheck ?? ""}`.trim());
      } else {
        await this.whatsapp.sendText(reviewedBy, `El pedido #${num} no tiene comprobante (pago en efectivo o aún no lo envían).`);
      }
    }
  }

  async handle(text: string, reviewedBy: string): Promise<boolean> {
    const cmd = parseStaffCommand(text);
    if (!cmd) return false;

    if (cmd.action === "bot") {
      if (cmd.phone) setChatBot(cmd.phone, cmd.on, this.config?.now() ?? new Date());
      else setBotEnabled(cmd.on);
      const who = cmd.phone ? `en el chat de +${cmd.phone}` : "en TODOS los chats";
      await this.whatsapp.sendText(
        reviewedBy,
        cmd.on
          ? `🤖 Bot ACTIVADO ${who}.`
          : `🔇 Bot APAGADO ${who}. Los clientes quedan a cargo del equipo. Para reactivar: bot on${cmd.phone ? ` ${cmd.phone}` : ""}`,
      );
      return true;
    }

    if (cmd.action === "delivery") {
      setDeliveryEnabled(cmd.on);
      await this.whatsapp.sendText(
        reviewedBy,
        isDeliveryEnabled()
          ? "🛵 Domicilios ACTIVADOS. El bot vuelve a ofrecer domicilio."
          : "🚫 Domicilios DESACTIVADOS. El bot solo ofrece recoger en el local. Para reactivar escribe: domicilio on",
      );
      return true;
    }

    if (cmd.action === "delivered") {
      const order = await this.orders.getByNumber(cmd.orderNumber);
      if (!order) {
        await this.whatsapp.sendText(reviewedBy, `No encontré el pedido #${cmd.orderNumber}.`);
      } else if (!(await this.orders.markDelivered(order.id, reviewedBy))) {
        await this.whatsapp.sendText(reviewedBy, `El pedido #${order.number} no se puede marcar entregado (estado: ${order.status}).`);
      } else {
        await this.whatsapp.sendText(order.customerPhone, "¡Tu pedido fue entregado! 🙌 Gracias por pedir en Ali~club. ¡Buen provecho!");
        await this.whatsapp.sendText(reviewedBy, `📦 Pedido #${order.number} marcado como entregado.`);
      }
      return true;
    }

    if (cmd.action === "ready") {
      const order = await this.orders.getByNumber(cmd.orderNumber);
      if (!order) {
        await this.whatsapp.sendText(reviewedBy, `No encontré el pedido #${cmd.orderNumber}.`);
      } else if (!(await this.orders.markReady(order.id, reviewedBy))) {
        await this.whatsapp.sendText(reviewedBy, `El pedido #${order.number} no se puede marcar listo (estado: ${order.status}). Debe estar aprobado.`);
      } else {
        await this.whatsapp.sendText(
          order.customerPhone,
          isPickup(order)
            ? "¡Tu pedido está listo! 🍗 Ya puedes pasar por él al local."
            : "¡Tu pedido está listo y ya va saliendo para tu dirección! 🛵",
        );
        await this.whatsapp.sendText(reviewedBy, `📣 Le avisé al cliente que el pedido #${order.number} está listo.`);
      }
      return true;
    }

    const found = await this.orders.getByNumber(cmd.orderNumber);
    if (!found) {
      await this.whatsapp.sendText(reviewedBy, `No encontré el pedido #${cmd.orderNumber}.`);
      return true;
    }

    let order: Order;
    try {
      order = await this.orders.review(found.id, cmd.action === "approve" ? "approved" : "rejected", reviewedBy);
    } catch {
      // e.g. already reviewed, or still waiting for the payment proof.
      await this.whatsapp.sendText(reviewedBy, `El pedido #${found.number} no se puede ${cmd.action === "approve" ? "aprobar" : "rechazar"} (estado: ${found.status}).`);
      return true;
    }

    if (cmd.action === "approve") {
      if (isPickup(order)) {
        await this.whatsapp.sendText(
          order.customerPhone,
          "¡Buenas noticias! Tu pedido fue confirmado y ya está en preparación. 🍗 Es para recoger en el local: te avisamos cuando esté listo.",
        );
        await this.whatsapp.sendText(
          reviewedBy,
          `✅ Pedido #${order.number} aprobado. RECOGE EN EL LOCAL. Cuando esté, escribe: listo #${order.number} y al entregarlo: entregado #${order.number}`,
        );
        return true;
      }
      await this.whatsapp.sendText(
        order.customerPhone,
        `¡Buenas noticias! Tu pedido fue confirmado y ya está en preparación. 🍗 Pronto llega a ${order.deliveryAddress}.`,
      );
      const courierNotified = await this.notifyCourier(order);
      await this.whatsapp.sendText(
        reviewedBy,
        `✅ Pedido #${order.number} aprobado.${courierNotified ? " Ya se le avisó al domiciliario." : ""}`,
      );
    } else {
      const reason = cmd.reason ? ` Motivo: ${cmd.reason}.` : "";
      await this.whatsapp.sendText(
        order.customerPhone,
        `Lo sentimos, tu pedido no pudo confirmarse.${reason} Si crees que es un error, escríbenos.`,
      );
      await this.whatsapp.sendText(reviewedBy, `❌ Pedido #${order.number} rechazado. Ya se le avisó al cliente.`);
    }
    return true;
  }

  private async notifyCourier(order: Order): Promise<boolean> {
    const courier = this.config?.courierChatId;
    if (!courier) return false;
    const cop = (n: number) => `$${n.toLocaleString("es-CO")}`;
    const charge =
      order.paymentMethod === "cash"
        ? `Cobrar ${cop(order.totalCop)} en efectivo`
        : `Ya pagó por transferencia (${cop(order.totalCop)}). No cobrar`;
    try {
      await this.whatsapp.sendTemplate(courier, "domicilio_asignado", [
        String(order.number),
        order.customerName,
        `+${order.customerPhone}`,
        order.deliveryAddress,
        mapsLink(order),
        order.items.map(itemLabel).join(", "),
        charge,
      ]);
      return true;
    } catch (err) {
      console.error(`Courier notification failed for #${order.number}:`, (err as Error).message);
      return false;
    }
  }
}
