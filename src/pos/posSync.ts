import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from "@nestjs/common";
import { OrderService } from "../orders/orderService";
import { POS_ACTOR, StaffController } from "../staff/control";
import { isPickup, type Order } from "../domain/order";
import { PosClient, type PosMenu, type PosSession } from "./posClient";
import { buildPosOrder } from "./posOrder";
import { posEnabled } from "../config/runtimeSettings";
import { setKitchenMinutes } from "../config/waitEstimate";

export const POS_CLIENT = Symbol("PosClient");

// The integration guide: cache the menu 10–15 min, follow an order every 30 s for at most 45 min.
const MENU_TTL_MS = 12 * 60_000;
const FOLLOW_FOR_MIN = 45;
// After the cashier accepts: follow the kitchen and the courier every 60 s for at most 2 hours.
const PROGRESS_FOR_MIN = 120;
const IN_PROGRESS = ["approved", "ready", "on_the_way"];
const TICK_MS = 30_000;

/**
 * Keeps the bot's orders and the point of sale in step: an order waiting for the shop's review is sent there,
 * what the cashier decides (accepted with its turn, or rejected with a reason) comes back to the customer,
 * and so does its progress afterwards (ready, on the way, delivered).
 * The bot never accepts an order by itself. Does nothing when the point of sale is not configured.
 */
@Injectable()
export class PosSync implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private running = false;
  private menu?: { value: PosMenu; at: number };
  private ticks = 0;
  /** A session of its own to read the kitchen time; orders use one each. */
  private reader?: PosSession;
  private readonly logger = new Logger(PosSync.name);

  constructor(
    private orders: OrderService,
    private staff: StaffController,
    @Optional() @Inject(POS_CLIENT) private pos?: PosClient | null,
    private now: () => number = () => Date.now(),
  ) {}

  onModuleInit(): void {
    if (!this.pos) return;
    this.logger.log(`Point of sale sync is configured; staff switch is ${posEnabled() ? "ON" : "OFF"}`);
    this.timer = setInterval(() => void this.tick(), TICK_MS);
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  private async currentMenu(session: PosSession): Promise<PosMenu> {
    if (!this.menu || this.now() - this.menu.at > MENU_TTL_MS) {
      this.menu = { value: await this.pos!.menu(session), at: this.now() };
    }
    return this.menu.value;
  }

  /** One pass over tonight's orders in review. Never throws: one bad order must not stop the rest. */
  async tick(): Promise<void> {
    // "sistema off" from the chat stops everything here: nothing is sent and nothing is read.
    if (!this.pos || !posEnabled() || this.running) return;
    this.running = true;
    try {
      const slow = this.ticks++ % 2 === 0;
      // Every 3 minutes, as the guide asks: the kitchen time the bot tells customers who ask how long.
      if (this.ticks % 6 === 1) await this.readKitchenTime();
      for (const order of await this.orders.openOrders(3)) {
        const age = (this.now() - order.createdAt.getTime()) / 60_000;
        try {
          if (order.status === "pending_review") {
            if (!order.posName) await this.send(order);
            else if (age <= FOLLOW_FOR_MIN) await this.follow(order);
          } else if (order.posName && slow && IN_PROGRESS.includes(order.status) && age <= FOLLOW_FOR_MIN + PROGRESS_FOR_MIN) {
            await this.progress(order);
          }
        } catch (err) {
          this.logger.error(`Point of sale sync failed for #${order.number}: ${(err as Error).message}`);
        }
      }
    } finally {
      this.running = false;
    }
  }

  private async readKitchenTime(): Promise<void> {
    try {
      const out = await this.pos!.kitchenMinutes(this.reader ?? (await this.pos!.createSession()));
      this.reader = out.session;
      setKitchenMinutes(out.minutes, new Date(this.now()));
    } catch (err) {
      this.logger.warn(`Could not read the kitchen time: ${(err as Error).message}`);
    }
  }

  private async send(order: Order): Promise<void> {
    // One session per order: only the session that created it can read its state back.
    const session = await this.pos!.createSession();
    const { input, unmatched } = buildPosOrder(order, await this.currentMenu(session));
    if (input.items.length === 0) {
      this.logger.warn(`#${order.number} has nothing the point of sale sells; left to staff`);
      return;
    }
    const sent = await this.pos!.sendOrder(session, input);
    await this.orders.setPosLink(order.id, sent.name, sent.session);
    this.logger.log(`#${order.number} sent to the point of sale${unmatched.length ? ` (${unmatched.length} item(s) only in the note)` : ""}`);
  }

  private async follow(order: Order): Promise<void> {
    const { state, session } = await this.pos!.orderState(order.posSession as PosSession, order.posName!);
    if (session !== order.posSession) await this.orders.setPosLink(order.id, order.posName!, session);
    if (state.estado === "aceptado") {
      const turn = state.turno != null && /^[a-z]?\d{1,4}$/i.test(String(state.turno)) ? ` ${state.turno}` : "";
      await this.staff.handle(`aprobar ${order.number}${turn}`, POS_ACTOR);
      this.logger.log(`#${order.number} accepted in the point of sale${turn ? `, turn${turn}` : ""}`);
    } else if (state.estado === "rechazado") {
      await this.staff.handle(`rechazar ${order.number} ${(state.mensaje ?? "").replace(/\s+/g, " ").trim()}`.trim(), POS_ACTOR);
      this.logger.log(`#${order.number} rejected in the point of sale`);
    }
  }

  /** The kitchen's and the courier's progress, as the same commands staff would write. Steps may be skipped. */
  private async progress(order: Order): Promise<void> {
    const { state, session } = await this.pos!.orderState(order.posSession as PosSession, order.posName!);
    if (session !== order.posSession) await this.orders.setPosLink(order.id, order.posName!, session);
    const command =
      state.avance === "listo" && order.status === "approved" ? "listo"
      : state.avance === "en_camino" && order.status !== "on_the_way" && !isPickup(order) ? "salio"
      : state.avance === "entregado" ? "entregado"
      : undefined;
    if (command) {
      await this.staff.handle(`${command} ${order.number}`, POS_ACTOR);
      this.logger.log(`#${order.number} is "${state.avance}" in the point of sale`);
    } else if (state.avance === "anulado") {
      // lazy: a sale voided after it was accepted is left to staff; the bot has no "cancel after approval" yet.
      this.logger.warn(`#${order.number} was voided in the point of sale after it was accepted; staff must tell the customer`);
    }
  }
}
