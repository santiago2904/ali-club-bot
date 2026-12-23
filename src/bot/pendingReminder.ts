import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { OrderService } from "../orders/orderService";
import { contactLabel, WHATSAPP_CLIENT, type WhatsAppClient } from "../whatsapp/client";
import { BOT_CONFIG, type BotConfig } from "./botConfig";

// A night with nobody approving left 21 orders "en revisión" while customers waited (21 Dec 2026).
const REMIND_AFTER_MIN = [10, 25];

/** Nudges staff about orders that sit in review: the customer is waiting and the bot can only say "en revisión". */
@Injectable()
export class PendingReminder implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private readonly logger = new Logger(PendingReminder.name);
  /** Order id → how many reminders were sent. lazy: in memory; a restart may repeat one reminder. */
  private reminded = new Map<string, number>();

  constructor(
    private orders: OrderService,
    @Inject(WHATSAPP_CLIENT) private whatsapp: WhatsAppClient,
    @Inject(BOT_CONFIG) private config: BotConfig,
  ) {}

  onModuleInit(): void {
    this.timer = setInterval(() => void this.tick().catch((err) => this.logger.error(`Pending reminder failed: ${(err as Error).message}`)), 60_000);
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  async tick(): Promise<number> {
    const now = this.config.now().getTime();
    let sent = 0;
    for (const order of await this.orders.openOrders(3)) {
      if (order.status !== "pending_review") continue;
      const minutes = Math.floor((now - order.createdAt.getTime()) / 60_000);
      const done = this.reminded.get(order.id) ?? 0;
      // Older than an hour: staff is handling it by hand, or it was forgotten; nagging no longer helps.
      if (minutes > 60 || done >= REMIND_AFTER_MIN.length || minutes < REMIND_AFTER_MIN[done]) continue;
      this.reminded.set(order.id, done + 1);
      const reason = `El pedido #${order.number} de ${order.customerName} ($${order.totalCop.toLocaleString("es-CO")}) lleva ${minutes} min sin aprobar. Escribe: aprobar ${order.number}`;
      for (const staff of this.config.staffChatIds) {
        // Template first: it also arrives outside WhatsApp's 24h window.
        await this.whatsapp
          .sendTemplate(staff, "bot_necesita_ayuda", [contactLabel(order.customerPhone), reason])
          .catch(() => this.whatsapp.sendText(staff, `⏰ ${reason}`))
          .catch((err) => this.logger.error(`Reminder to ${staff} failed: ${(err as Error).message}`));
      }
      sent++;
    }
    return sent;
  }
}
