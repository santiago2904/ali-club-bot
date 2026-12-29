import { Inject, Injectable, Optional } from "@nestjs/common";
import { BOT_CONFIG, type BotConfig } from "../bot/botConfig";
import { isPickup, itemLabel, mapsLink, type Order } from "../domain/order";
import { waitEstimate } from "../config/waitEstimate";
import { nightHours, nightPlaces } from "../config/delivery";
import { setNightRule } from "../config/runtimeSettings";
import { findZone, fixedZones, isDeliveryEnabled, setDeliveryEnabled } from "../config/delivery";
import { delayText, getMenu, isSoldOut, searchProducts } from "../config/menu";
import { isBotEnabled, setBotEnabled, setChatBot } from "../bot/botPause";
import { addStaff, deliveryResumeText, effectiveCouriers, extraStaff, posEnabled, removeStaff, setPos, setCouriers, setDelayed, setSoldOut, setWaitMinutes, waitMinutes, setZoneCloseAt, setZoneFee, setZoneOff } from "../config/runtimeSettings";
import { OrderService } from "../orders/orderService";
import { SESSION_STORE, type SessionStore } from "../sessions/sessionStore";
import { LLM_CLIENT, type LlmClient } from "../agent/llmClient";
import { statusText } from "../domain/order";
import { COMMAND_HELP, interpretStaffMessage } from "./naturalCommands";
import { contactLabel, WHATSAPP_CLIENT, type WhatsAppClient } from "../whatsapp/client";

/** `reviewedBy` when the cashier decided in the point of sale instead of the chat. */
export const POS_ACTOR = "sistema";

export type StaffCommand =
  | { action: "approve" | "reject"; orderNumber: number; reason?: string }
  | { action: "ready"; orderNumber: number }
  | { action: "delivered"; orderNumber: number }
  | { action: "onway"; orderNumber: number }
  | { action: "delivery"; on: boolean; until?: { h: number; m: number } }
  | { action: "courier"; phones: string[] | null }
  | { action: "staff"; op: "add" | "remove" | "list"; phones: string[] }
  | { action: "turn"; orderNumber: number; turn: string }
  | { action: "delay"; op: "late" | "ontime" | "list"; query: string; minutes?: number }
  | { action: "stock"; op: "out" | "back" | "list"; query: string }
  | { action: "zone"; op: "fee" | "off" | "on" | "list" | "close"; name: string; feeCop?: number; closesAt?: number | null }
  | { action: "wait"; minutes: number | null }
  | { action: "orders" }
  | { action: "help" }
  | { action: "status" }
  | { action: "night"; op: "list" | "add" | "remove" | "weekday" | "weekend"; name?: string; at?: number }
  | { action: "bot"; on: boolean; phone?: string }
  | { action: "pos"; on: boolean };

const RE = /^(aprobar|rechazar)\s+#?(\d+)\s*(.*)$/i;
const READY_RE = /^listo\s+#?(\d+)$/i;
const ONWAY_RE = /^(?:sali[oó]|sale|en camino|va en camino|despachado)\s+#?(\d+)$/i;
const DELIVERED_RE = /^entregad[oa]\s+#?(\d+)$/i;
const BOT_RE = /^bot\s+(on|off)(?:\s+(\+?[\d\s-]{7,20}))?$/i;
const DELIVERY_RE = /^domicilios?\s+(on|off|si|sí|no)(?:\s+hasta(?:\s+las?)?\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.?\s?m\.?|p\.?\s?m\.?)?)?$/i;
const COURIER_RE = /^domiciliarios?\s+(ninguno|nadie|[\d\s+,;\/y-]{7,80})$/i;

/** "3001234567, 301 987 6543", "300... y 301...", or several numbers in a row. */
function parsePhones(raw: string): string[] {
  const out: string[] = [];
  for (const part of raw.split(/[,;\/]|\sy\s/i)) {
    const digits = part.replace(/\D/g, "");
    if (!digits) continue;
    // Several 10-digit mobiles typed with only spaces between them.
    if (digits.length > 12 && digits.length % 10 === 0) {
      for (let i = 0; i < digits.length; i += 10) out.push(normalizePhone(digits.slice(i, i + 10)));
    } else out.push(normalizePhone(digits));
  }
  return out;
}
const STAFF_RE = /^admins?(?:\s+(quitar|sacar|borrar|eliminar))?(?:\s+([\d\s+,;\/y-]{7,80}))?$/i;
const STATUS_RE = /^estado$/i;
const STOCK_RE = /^(agotad[oa]s?|se agot[oó]|disponibles?|ya hay)(?:\s+(.{2,60}))?$/i;
const TURN_RE = /^turno\s+#?(\d+)\s+#?([a-z]?\d{1,4})$/i;
const DELAY_RE = /^(demorad[oa]s?|a tiempo|normal)(?:\s+(.{2,60}?))?(?:\s+(\d{1,3})\s*(?:min(?:utos)?)?)?$/i;
const ZONES_RE = /^sectores$/i;
const ZONE_RE = /^sector\s+(.{2,40}?)\s+(on|off|si|sí|no|\$?\s?\d[\d.,]*\s?(?:mil|k)?)$/i;

/** Colombian mobiles are typed without the country code. */
function normalizePhone(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  return digits.length === 10 ? `57${digits}` : digits;
}

export function parseStaffCommand(text: string): StaffCommand | null {
  const t = text.trim();
  const ready = READY_RE.exec(t);
  if (ready) return { action: "ready", orderNumber: Number(ready[1]) };
  const pos = /^\s*sistema\s+(on|off)\s*$/i.exec(t);
  if (pos) return { action: "pos", on: pos[1].toLowerCase() === "on" };
  const bot = BOT_RE.exec(t);
  if (bot) {
    const phone = normalizePhone(bot[2] ?? "");
    return { action: "bot", on: bot[1].toLowerCase() === "on", ...(phone ? { phone } : {}) };
  }
  const onway = ONWAY_RE.exec(t);
  if (onway) return { action: "onway", orderNumber: Number(onway[1]) };
  const delivered = DELIVERED_RE.exec(t);
  if (delivered) return { action: "delivered", orderNumber: Number(delivered[1]) };
  if (STATUS_RE.test(t)) return { action: "status" };
  if (/^(pedidos|pendientes)$/i.test(t)) return { action: "orders" };
  const wait = /^tiempo\s+(off|no|quitar|\d{1,3})(?:\s*min(?:utos)?)?$/i.exec(t);
  if (wait) return { action: "wait", minutes: /^\d/.test(wait[1]) ? Number(wait[1]) : null };
  if (/^(ayuda|comandos)$/i.test(t)) return { action: "help" };
  const turn = TURN_RE.exec(t);
  if (turn) return { action: "turn", orderNumber: Number(turn[1]), turn: turn[2].toUpperCase() };
  const delay = DELAY_RE.exec(t);
  if (delay) {
    const query = (delay[2] ?? "").trim();
    const late = /^demorad/i.test(delay[1]);
    if (!query) return { action: "delay", op: "list", query: "" };
    return { action: "delay", op: late ? "late" : "ontime", query, ...(late && delay[3] ? { minutes: Number(delay[3]) } : {}) };
  }
  const stock = STOCK_RE.exec(t);
  if (stock) {
    const query = (stock[2] ?? "").trim();
    return { action: "stock", op: !query ? "list" : /^(disponible|ya hay)/i.test(stock[1]) ? "back" : "out", query };
  }
  if (ZONES_RE.test(t)) return { action: "zone", op: "list", name: "" };
  // Places with no delivery at night: "noche", "noche agregar pandora", "noche quitar nariño", "noche semana 8pm", "noche finde 7pm".
  if (/^noche$/i.test(t)) return { action: "night", op: "list" };
  const nightPlace = /^noche\s+(agregar|quitar)\s+(.{2,40})$/i.exec(t);
  if (nightPlace) return { action: "night", op: nightPlace[1].toLowerCase() === "agregar" ? "add" : "remove", name: nightPlace[2].trim() };
  const nightHour = /^noche\s+(semana|finde|fin de semana)\s+(?:a\s+las?\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.?\s?m\.?|p\.?\s?m\.?)?$/i.exec(t);
  if (nightHour) {
    const h = Number(nightHour[2]);
    const m = Number(nightHour[3] ?? 0);
    if (h > 23 || m > 59) return null;
    const pm = nightHour[4] ? /^p/i.test(nightHour[4]) : h < 12;
    return { action: "night", op: /^semana$/i.test(nightHour[1]) ? "weekday" : "weekend", at: ((h % 12) + (pm ? 12 : 0)) * 60 + m };
  }
  // "sector pandora cierra 9pm": no delivery there every night from that time. "cierra nunca" removes it.
  const closes = /^sector\s+(.{2,40}?)\s+cierra\s+(?:a\s+las?\s+)?(nunca|off|no|(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.?\s?m\.?|p\.?\s?m\.?)?)$/i.exec(t);
  if (closes) {
    if (!closes[3]) return { action: "zone", op: "close", name: closes[1].trim(), closesAt: null };
    const h = Number(closes[3]);
    const m = Number(closes[4] ?? 0);
    if (h > 23 || m > 59) return null;
    // The shop works afternoons and nights: "9" is 9 p.m. unless they say "am".
    const pm = closes[5] ? /^p/i.test(closes[5]) : h < 12;
    return { action: "zone", op: "close", name: closes[1].trim(), closesAt: ((h % 12) + (pm ? 12 : 0)) * 60 + m };
  }
  const zone = ZONE_RE.exec(t);
  if (zone) {
    const name = zone[1].trim();
    const v = zone[2].toLowerCase();
    if (/^(on|si|sí)$/.test(v)) return { action: "zone", op: "on", name };
    if (/^(off|no)$/.test(v)) return { action: "zone", op: "off", name };
    const n = Number(v.replace(/[^\d]/g, ""));
    return { action: "zone", op: "fee", name, feeCop: /mil|k/.test(v) || n < 1000 ? n * 1000 : n };
  }
  const staff = STAFF_RE.exec(t);
  if (staff && (staff[2] || !staff[1])) {
    const phones = staff[2] ? parsePhones(staff[2]) : [];
    return { action: "staff", op: staff[1] ? "remove" : phones.length ? "add" : "list", phones };
  }
  const courier = COURIER_RE.exec(t);
  if (courier) return { action: "courier", phones: /\d/.test(courier[1]) ? parsePhones(courier[1]) : null };
  const delivery = DELIVERY_RE.exec(t);
  if (delivery) {
    const on = /^(on|si|sí)$/i.test(delivery[1]);
    if (on || delivery[2] === undefined) return { action: "delivery", on };
    let h = Number(delivery[2]);
    const m = Number(delivery[3] ?? 0);
    const suffix = (delivery[4] ?? "").toLowerCase().replace(/[^apm]/g, "");
    // The shop only works evenings: a bare "10" means 10 p.m.
    if (suffix === "pm" ? h < 12 : suffix === "" && h < 12) h += 12;
    if (suffix === "am" && h === 12) h = 0;
    return { action: "delivery", on, until: { h, m } };
  }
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
    @Optional() @Inject(SESSION_STORE) private store?: SessionStore,
    @Optional() @Inject(LLM_CLIENT) private llm?: LlmClient,
  ) {}

  /** Replies to whoever gave the command; the point of sale is not a chat. */
  private async tell(to: string, text: string): Promise<void> {
    if (to !== POS_ACTOR) await this.whatsapp.sendText(to, text);
  }

  /**
   * An admin wrote in their own words. Returns false when it is not for the bot as admin
   * (they are trying it as a customer), so the message goes on to the normal chat.
   */
  async handleNatural(text: string, reviewedBy: string): Promise<boolean> {
    if (!this.llm) return false;
    let intent;
    try {
      intent = await interpretStaffMessage(this.llm, text, await this.orders.openOrders(), await this.lastBotMessage(reviewedBy));
    } catch (err) {
      console.error("Could not interpret the admin's message:", (err as Error).message);
      return false;
    }
    if (intent.kind === "customer") return false;
    if (intent.kind === "unknown") {
      await this.tell(reviewedBy, `🤔 ${intent.reply}\nEscribe *ayuda* para ver lo que puedo hacer.`);
      return true;
    }
    // Say what was understood before doing it: a misread order number must be visible at once.
    await this.tell(reviewedBy, `🤖 Entendí: ${intent.commands.join(" · ")}`);
    for (const command of intent.commands) await this.handle(command, reviewedBy);
    return true;
  }

  /** What the bot last said to this admin in their own chat as a customer, so "la de 15" is read as an answer to it. */
  private async lastBotMessage(phone: string): Promise<string | undefined> {
    if (!this.store) return undefined;
    try {
      await this.store.load(phone);
      const last = this.store.get(phone).history.at(-1);
      if (last?.role !== "assistant") return undefined;
      const parts = (Array.isArray(last.content) ? last.content : []) as { type?: string; text?: string }[];
      return parts.map((c) => (c.type === "text" ? c.text ?? "" : "")).join(" ").trim() || undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Tells the customer and writes it in their chat history: without it the bot does not know
   * what the shop decided, and cannot make sense of what the customer answers next.
   */
  private async tellCustomer(phone: string, note: string, text: string): Promise<void> {
    await this.whatsapp.sendText(phone, text);
    if (!this.store) return;
    try {
      await this.store.load(phone);
      const session = this.store.get(phone);
      session.history.push({ role: "user", content: [{ type: "text", text: `[Aviso del local, no lo escribió el cliente] ${note}` }] });
      session.history.push({ role: "assistant", content: [{ type: "text", text }] });
      this.store.save(session);
    } catch (err) {
      console.error("Could not note the shop's decision in the chat history:", (err as Error).message);
    }
  }

  /** Quick-reply buttons from the staff template: "proof:<number>" or "approve:<number>". */
  async handleButton(payload: string, reviewedBy: string): Promise<void> {
    const [action, num] = payload.split(":");
    if (action === "onway" || action === "delivered") {
      await this.handle(`${action === "onway" ? "salio" : "entregado"} #${num}`, reviewedBy);
      return;
    }
    if (action === "approve") {
      await this.handle(`aprobar #${num}`, reviewedBy);
      return;
    }
    if (action === "proof") {
      const order = await this.orders.getByNumber(Number(num));
      if (order?.proofImagePath) {
        await this.whatsapp.sendImage(reviewedBy, order.proofImagePath, `Comprobante #${order.number}. ${order.proofCheck ?? ""}`.trim());
      } else {
        await this.tell(reviewedBy, `El pedido #${num} no tiene comprobante (pago en efectivo o aún no lo envían).`);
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
      await this.tell(reviewedBy,
        cmd.on
          ? `🤖 Bot ACTIVADO ${who}.`
          : `🔇 Bot APAGADO ${who}. Los clientes quedan a cargo del equipo. Para reactivar: bot on${cmd.phone ? ` ${cmd.phone}` : ""}`,
      );
      return true;
    }

    if (cmd.action === "pos") {
      setPos(cmd.on);
      await this.tell(reviewedBy,
        !this.config?.posConfigured
          ? "⚠️ La conexión con el sistema no está configurada en el servidor; este comando no cambia nada todavía."
          : cmd.on
            ? "🖥️ Sistema CONECTADO. Los pedidos nuevos llegan a la caja en «Por enlace»: acéptalos o recházalos allá y yo le aviso al cliente. Para desconectar: sistema off"
            : "🔌 Sistema DESCONECTADO. Dejo de enviar pedidos a la caja y de leer lo que pase allá; se aprueban por aquí como antes. Los que ya estaban en la caja hay que aprobarlos aquí. Para reconectar: sistema on",
      );
      return true;
    }

    if (cmd.action === "night") {
      const now = this.config?.now() ?? new Date();
      const hour = (min: number) => `${((Math.floor(min / 60) + 11) % 12) + 1}:${String(min % 60).padStart(2, "0")} ${min >= 720 ? "p.m." : "a.m."}`;
      const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
      if (cmd.op === "add" && cmd.name) {
        // A sector with a fixed fee keeps its exact name; anything else is kept as written (Santa Lucía has no fee).
        const name = findZone(cmd.name, now)?.name ?? cmd.name.replace(/\b\p{L}/gu, (c) => c.toUpperCase());
        if (!nightPlaces().some((p) => norm(p) === norm(name))) setNightRule({ places: [...nightPlaces(), name] });
      } else if (cmd.op === "remove" && cmd.name) {
        const left = nightPlaces().filter((p) => norm(p) !== norm(cmd.name!) && norm(p) !== norm(findZone(cmd.name!, now)?.name ?? ""));
        if (left.length === nightPlaces().length) {
          await this.tell(reviewedBy, `⚠️ "${cmd.name}" no está en la lista de la noche. Escribe "noche" para verla.`);
          return true;
        }
        setNightRule({ places: left });
      } else if (cmd.op === "weekday" || cmd.op === "weekend") {
        setNightRule({ [cmd.op]: cmd.at });
      }
      const h = nightHours();
      await this.tell(reviewedBy,
        [
          "🌙 *Lugares sin domicilio de noche*",
          nightPlaces().length ? nightPlaces().map((p) => `• ${p}`).join("\n") : "• (ninguno)",
          `Lunes a jueves: desde las ${hour(h.weekday)}`,
          `Viernes, sábado y domingo: desde las ${hour(h.weekend)}`,
          "",
          "Cambiar: noche agregar <lugar> · noche quitar <lugar> · noche semana 8pm · noche finde 7pm",
        ].join("\n"),
      );
      return true;
    }

    if (cmd.action === "status") {
      const now = this.config?.now() ?? new Date();
      const resume = deliveryResumeText(now);
      const couriers = effectiveCouriers(this.config?.courierChatId, now);
      await this.tell(reviewedBy,
        [
          `🤖 Bot: ${isBotEnabled() ? "ACTIVO" : "APAGADO (bot on para activar)"}`,
          ...(this.config?.posConfigured ? [`🖥️ Sistema (caja): ${posEnabled() ? "CONECTADO (sistema off para desconectar)" : "DESCONECTADO (sistema on para conectar)"}`] : []),
          `🛵 Domicilios: ${isDeliveryEnabled(now) ? "ACTIVOS" : resume ? `APAGADOS hasta las ${resume}` : "APAGADOS (domicilio on para activar)"}`,
          `👤 Domiciliarios: ${couriers.length ? couriers.map((c) => `+${c}`).join(", ") : "ninguno (domiciliario <número> para asignar)"}`,
          `🧑‍🍳 Admins extra de hoy: ${extraStaff(now).map((c) => `+${c}`).join(", ") || "ninguno (admin <número> para agregar)"}`,
          `⏱️ Tiempo estimado: ${waitMinutes(now) ? `unos ${waitMinutes(now)} min` : waitEstimate(now) ? `aprox. ${waitEstimate(now)!.delivery} min a domicilio y ${waitEstimate(now)!.pickup} para recoger (según la cocina en el sistema; para fijarlo tú: tiempo 40)` : "sin definir (tiempo 30 para que el bot lo diga)"}`,
          `🐢 Demorado hoy: ${getMenu().filter((p) => delayText(p.id, now)).map((p) => p.name).join(", ") || "nada"}`,
          `🚫 Agotado hoy: ${getMenu().filter((p) => isSoldOut(p.id, now)).map((p) => p.name).join(", ") || "nada"}`,
          `⛔ Sectores sin domicilio hoy: ${fixedZones(now).filter((z) => z.off).map((z) => z.name).join(", ") || "ninguno"}`,
        ].join("\n"),
      );
      return true;
    }

    if (cmd.action === "wait") {
      const now = this.config?.now() ?? new Date();
      if (cmd.minutes !== null && (cmd.minutes < 5 || cmd.minutes > 180)) {
        await this.tell(reviewedBy, "⚠️ El tiempo debe estar entre 5 y 180 minutos. Ejemplo: tiempo 30");
        return true;
      }
      setWaitMinutes(cmd.minutes, now);
      await this.tell(reviewedBy,
        cmd.minutes
          ? `⏱️ Listo: el bot dirá que los pedidos se están demorando unos ${cmd.minutes} minutos (hasta la medianoche). Cámbialo cuando cambie la cocina: tiempo 45 · Para quitarlo: tiempo off`
          : "⏱️ Listo: el bot ya no da tiempo estimado; cuando pregunten cuánto falta te avisa a ti.",
      );
      return true;
    }

    if (cmd.action === "help") {
      await this.tell(reviewedBy, COMMAND_HELP);
      return true;
    }

    if (cmd.action === "orders") {
      const open = await this.orders.openOrders();
      const lines = open.map(
        (o) => `#${o.number}${o.kitchenTurn ? ` (turno ${o.kitchenTurn})` : ""} · ${o.customerName} · $${o.totalCop.toLocaleString("es-CO")} · ${isPickup(o) ? "recoge" : "domicilio"} · ${statusText(o)}`,
      );
      await this.tell(reviewedBy, open.length ? `🧾 Pedidos abiertos (${open.length})\n${lines.join("\n")}` : "🧾 No hay pedidos abiertos.");
      return true;
    }

    if (cmd.action === "turn") {
      const order = await this.orders.getByNumber(cmd.orderNumber);
      if (!order || ["cancelled", "rejected", "delivered"].includes(order.status)) {
        await this.tell(reviewedBy, `No encontré un pedido abierto con el número #${cmd.orderNumber}. Ejemplo: turno 12 45 (pedido 12 del bot, turno 45 de cocina)`);
        return true;
      }
      const updated = await this.orders.setKitchenTurn(order.id, cmd.turn);
      await this.tellCustomer(
        order.customerPhone,
        `El turno de cocina del pedido es el ${cmd.turn}; ese número SÍ se le puede decir al cliente.`,
        isPickup(order)
          ? `Tu pedido tiene el *turno ${cmd.turn}*. Cuando pases al local, pregunta por ese número. 🍗`
          : `Tu pedido tiene el *turno ${cmd.turn}* en cocina. 🍗`,
      );
      // The courier already got the order with the bot's number; send it again with the one the kitchen calls out.
      const again = !isPickup(order) && ["approved", "ready", "on_the_way"].includes(order.status) ? await this.notifyCouriers(updated) : { ok: [] };
      await this.tell(reviewedBy,
        `🔢 Pedido #${order.number} = turno ${cmd.turn} en cocina. Ya se lo dije al cliente${again.ok.length ? " y al domiciliario" : ""}.`,
      );
      return true;
    }

    if (cmd.action === "delay") {
      const now = this.config?.now() ?? new Date();
      const lateNow = () => getMenu().filter((p) => delayText(p.id, now)).map((p) => `• ${p.name} (${delayText(p.id, now)})`).join("\n") || "nada";
      if (cmd.op === "list") {
        await this.tell(reviewedBy, `🐢 Demorado hoy:\n${lateNow()}\n\nMarcar: demorado alitas 40\nQuitar: a tiempo alitas`);
        return true;
      }
      if (cmd.op === "ontime" && /^todo$/i.test(cmd.query)) {
        setDelayed(getMenu().map((p) => p.id), null, now);
        await this.tell(reviewedBy, "✅ Listo: ya no hay nada marcado como demorado.");
        return true;
      }
      const found = searchProducts(cmd.query);
      if (!found.length) {
        await this.tell(reviewedBy, `⚠️ No encontré "${cmd.query}" en el menú. No cambié nada. Ejemplos: demorado alitas 40 · demorado hamburguesa`);
        return true;
      }
      setDelayed(found.map((p) => p.id), cmd.op === "late" ? cmd.minutes ?? 0 : null, now);
      const names = found.map((p) => `• ${p.name}`).join("\n");
      await this.tell(reviewedBy,
        cmd.op === "late"
          ? `🐢 Marcado como DEMORADO por hoy${cmd.minutes ? ` (unos ${cmd.minutes} min)` : ""}:\n${names}\n\nEl bot le avisa al cliente antes de tomarlo. Para quitarlo: a tiempo ${cmd.query}`
          : `✅ Otra vez a tiempo:\n${names}`,
      );
      return true;
    }

    if (cmd.action === "stock") {
      const now = this.config?.now() ?? new Date();
      const outNow = () => getMenu().filter((p) => isSoldOut(p.id, now)).map((p) => `• ${p.name}`).join("\n") || "nada";
      if (cmd.op === "list") {
        await this.tell(reviewedBy, `🚫 Agotado hoy:\n${outNow()}\n\nMarcar: agotado <producto>\nVolver a vender: disponible <producto>`);
        return true;
      }
      if (cmd.op === "back" && /^todo$/i.test(cmd.query)) {
        setSoldOut(getMenu().map((p) => p.id), false, now);
        await this.tell(reviewedBy, "✅ Listo: ya no hay nada marcado como agotado.");
        return true;
      }
      const found = searchProducts(cmd.query);
      if (!found.length) {
        await this.tell(reviewedBy, `⚠️ No encontré "${cmd.query}" en el menú. No cambié nada. Ejemplos: agotado alitas · agotado taco mixto · agotado papas club`);
        return true;
      }
      setSoldOut(found.map((p) => p.id), cmd.op === "out", now);
      const names = found.map((p) => `• ${p.name}`).join("\n");
      await this.tell(reviewedBy,
        cmd.op === "out"
          ? `🚫 Marcado como AGOTADO por hoy (mañana vuelve solo):\n${names}\n\nEl bot ya no lo vende. Para volver a venderlo: disponible ${cmd.query}`
          : `✅ Otra vez disponible:\n${names}\n\nSigue agotado:\n${outNow()}`,
      );
      return true;
    }

    if (cmd.action === "zone") {
      const now = this.config?.now() ?? new Date();
      const money = (n: number) => `$${n.toLocaleString("es-CO")}`;
      if (cmd.op === "list") {
        const hour = (min: number) => `${((Math.floor(min / 60) + 11) % 12) + 1}:${String(min % 60).padStart(2, "0")} ${min >= 720 ? "p.m." : "a.m."}`;
        const lines = fixedZones(now).map((z) => `• ${z.name}: ${z.off ? "SIN DOMICILIO ahora" : money(z.feeCop)}${z.closesAt !== undefined ? ` (cierra a las ${hour(z.closesAt)})` : ""}`);
        await this.tell(reviewedBy, `🛵 Sectores con precio fijo\n${lines.join("\n")}\n\nCambiar precio: sector <nombre> <precio>\nCerrar por hoy: sector <nombre> off\nCerrar todas las noches desde una hora: sector <nombre> cierra 9pm (quitar: sector <nombre> cierra nunca)\nAbrir: sector <nombre> on`);
        return true;
      }
      const zone = findZone(cmd.name, now);
      if (cmd.op === "fee") {
        const fee = cmd.feeCop ?? 0;
        // A typo like 70000 or 700 would be charged to customers as is.
        if (fee < 1000 || fee > 30000) {
          await this.tell(reviewedBy, `⚠️ ${money(fee)} no parece un precio de domicilio (entre $1.000 y $30.000). No cambié nada. Ejemplo: sector Pandora 6000`);
          return true;
        }
        const name = zone?.name ?? cmd.name.replace(/\b\p{L}/gu, (c) => c.toUpperCase());
        setZoneFee(name, fee);
        await this.tell(reviewedBy,
          zone
            ? `🛵 Listo: el domicilio a ${name} pasa de ${money(zone.feeCop)} a ${money(fee)}. Queda así hasta que lo cambies.`
            : `🛵 Sector NUEVO: ${name}, domicilio ${money(fee)}. Si era uno que ya existía con otro nombre, escribe "sectores" para ver la lista.`,
        );
        return true;
      }
      if (zone && cmd.op === "close") {
        setZoneCloseAt(zone.name, cmd.closesAt ?? null);
        const at = cmd.closesAt ?? 0;
        const text = `${((Math.floor(at / 60) + 11) % 12) + 1}:${String(at % 60).padStart(2, "0")} ${at >= 720 ? "p.m." : "a.m."}`;
        await this.tell(reviewedBy,
          cmd.closesAt == null
            ? `✅ ${zone.name} ya no cierra por hora: tiene domicilio todo el horario.`
            : `🌙 Listo: todas las noches desde las ${text} no hay domicilio a ${zone.name}; a esos clientes el bot les ofrece recoger. Queda así hasta que lo cambies. Para quitarlo: sector ${zone.name} cierra nunca`,
        );
        return true;
      }
      if (!zone) {
        await this.tell(reviewedBy, `⚠️ No encontré el sector "${cmd.name}". Escribe "sectores" para ver la lista, o créalo con su precio: sector ${cmd.name} 8000`);
        return true;
      }
      setZoneOff(zone.name, cmd.op === "off", now);
      await this.tell(reviewedBy,
        cmd.op === "off"
          ? `⛔ Hoy no hay domicilio a ${zone.name} (hasta la medianoche). A esos clientes el bot les ofrece recoger en el local. Para abrirlo: sector ${zone.name} on`
          : `✅ ${zone.name} vuelve a tener domicilio (${money(zone.feeCop)}).`,
      );
      return true;
    }

    if (cmd.action === "staff") {
      const now = this.config?.now() ?? new Date();
      const fixed = (this.config?.staffChatIds ?? []).filter((p) => !extraStaff(now).includes(p));
      const fmt = (l: string[]) => l.map((p) => `+${p}`).join(", ");
      const listing = () => `Fijos: ${fmt(fixed) || "ninguno"}\nDe hoy: ${fmt(extraStaff(now)) || "ninguno"}`;
      if (cmd.op === "list") {
        await this.tell(reviewedBy, `🧑‍🍳 Admins\n${listing()}\n\nAgregar: admin <número>\nQuitar: admin quitar <número>`);
        return true;
      }
      // An admin sees customer data and can approve orders: a mistyped number must not get in.
      const bad = cmd.phones.find((p) => !/^573\d{9}$/.test(p));
      if (bad) {
        await this.tell(reviewedBy, `⚠️ +${bad} no parece un celular colombiano (10 dígitos que empiezan por 3). No cambié los admins. Ejemplo: admin 3001234567`);
        return true;
      }
      if (cmd.op === "remove") {
        const locked = cmd.phones.filter((p) => fixed.includes(p));
        removeStaff(cmd.phones, now);
        await this.tell(reviewedBy,
          `${locked.length ? `⚠️ ${fmt(locked)} es admin fijo y no se quita desde el chat.\n` : ""}🧑‍🍳 Admins ahora\n${listing()}`,
        );
        return true;
      }
      addStaff(cmd.phones.filter((p) => !fixed.includes(p)), now);
      await this.tell(reviewedBy,
        `🧑‍🍳 Listo: ${fmt(cmd.phones)} es admin hasta la medianoche. Le llegan los pedidos y puede aprobar, rechazar y usar los comandos. Revisa que el número esté bien.\n${listing()}\nPara quitarlo: admin quitar <número>`,
      );
      return true;
    }

    if (cmd.action === "courier") {
      // The courier gets the customer's name, phone and address: a mistyped number would leak them.
      const bad = (cmd.phones ?? []).find((p) => !/^573\d{9}$/.test(p));
      if (bad) {
        await this.tell(reviewedBy,
          `⚠️ +${bad} no parece un celular colombiano (10 dígitos que empiezan por 3). No cambié los domiciliarios. Ejemplo: domiciliario 3001234567, 3019876543`,
        );
        return true;
      }
      setCouriers(cmd.phones, this.config?.now() ?? new Date());
      const list = (cmd.phones ?? []).map((p) => `+${p}`).join(", ");
      await this.tell(reviewedBy,
        cmd.phones?.length
          ? `👤 Domiciliario${cmd.phones.length > 1 ? "s" : ""} de hoy: ${list} (hasta la medianoche). Revisa que ${cmd.phones.length > 1 ? "los números estén" : "el número esté"} bien: ${cmd.phones.length > 1 ? "a todos les" : "le"} llegarán los pedidos a domicilio que se aprueben, con los datos del cliente.`
          : "👤 Sin domiciliario asignado: los pedidos aprobados no le avisan a nadie. Para asignar: domiciliario <número>",
      );
      return true;
    }

    if (cmd.action === "delivery") {
      const now = this.config?.now() ?? new Date();
      let resumeAt: Date | undefined;
      if (!cmd.on && cmd.until) {
        resumeAt = new Date(now);
        resumeAt.setHours(cmd.until.h, cmd.until.m, 0, 0);
        // An hour already past means "after midnight".
        if (resumeAt <= now) resumeAt.setDate(resumeAt.getDate() + 1);
      }
      setDeliveryEnabled(cmd.on, resumeAt, now);
      const resume = deliveryResumeText(now);
      await this.tell(reviewedBy,
        cmd.on
          ? "🛵 Domicilios ACTIVADOS. El bot vuelve a ofrecer domicilio."
          : resume
            ? `🚫 Domicilios APAGADOS hasta las ${resume}. Mientras tanto el bot solo ofrece recoger, y a esa hora vuelve a ofrecer domicilio. Para reactivar antes: domicilio on`
            : "🚫 Domicilios DESACTIVADOS por hoy (mañana vuelven solos). El bot solo ofrece recoger en el local. Para reactivar antes escribe: domicilio on",
      );
      return true;
    }

    if (cmd.action === "delivered") {
      const order = await this.orders.getByNumber(cmd.orderNumber);
      if (!order) {
        await this.tell(reviewedBy, `No encontré el pedido #${cmd.orderNumber}.`);
      } else if (!(await this.orders.markDelivered(order.id, reviewedBy))) {
        await this.tell(reviewedBy, `El pedido #${order.number} no se puede marcar entregado (estado: ${order.status}).`);
      } else {
        await this.whatsapp.sendText(order.customerPhone, "¡Tu pedido fue entregado! 🙌 Gracias por pedir en Ali~club. ¡Buen provecho!");
        await this.tell(reviewedBy, `📦 Pedido #${order.number} marcado como entregado.`);
      }
      return true;
    }

    if (cmd.action === "onway") {
      const order = await this.orders.getByNumber(cmd.orderNumber);
      if (!order) {
        await this.tell(reviewedBy, `No encontré el pedido #${cmd.orderNumber}.`);
      } else if (isPickup(order)) {
        await this.tell(reviewedBy, `El pedido #${order.number} es para recoger en el local. Usa: listo #${order.number}`);
      } else if (!(await this.orders.markOnTheWay(order.id, reviewedBy))) {
        await this.tell(reviewedBy, `El pedido #${order.number} no se puede marcar en camino (estado: ${order.status}). Debe estar aprobado.`);
      } else {
        await this.tellCustomer(order.customerPhone, "El pedido ya salió del local con el domiciliario.", "¡Tu pedido ya salió y va en camino! 🛵");
        await this.tell(reviewedBy, `🛵 Le avisé al cliente que el pedido #${order.number} va en camino. Al entregarlo: entregado #${order.number}`);
      }
      return true;
    }

    if (cmd.action === "ready") {
      const order = await this.orders.getByNumber(cmd.orderNumber);
      if (!order) {
        await this.tell(reviewedBy, `No encontré el pedido #${cmd.orderNumber}.`);
      } else if (!(await this.orders.markReady(order.id, reviewedBy))) {
        await this.tell(reviewedBy, `El pedido #${order.number} no se puede marcar listo (estado: ${order.status}). Debe estar aprobado.`);
      } else {
        await this.tellCustomer(
          order.customerPhone,
          isPickup(order) ? "El pedido ya está listo para recoger." : "El pedido ya está listo en cocina; todavía NO ha salido con el domiciliario.",
          isPickup(order)
            ? "¡Tu pedido está listo! 🍗 Ya puedes pasar por él al local."
            : "¡Tu pedido ya está listo! 🍗 Te avisamos apenas salga con el domiciliario.",
        );
        await this.tell(reviewedBy,
          isPickup(order)
            ? `📣 Le avisé al cliente que el pedido #${order.number} está listo.`
            : `📣 Le avisé al cliente que el pedido #${order.number} está listo (aún sin salir). Cuando salga escribe: salio #${order.number}`,
        );
      }
      return true;
    }

    const found = await this.orders.getByNumber(cmd.orderNumber);
    if (!found) {
      await this.tell(reviewedBy, `No encontré el pedido #${cmd.orderNumber}.`);
      return true;
    }

    let order: Order;
    try {
      order = await this.orders.review(found.id, cmd.action === "approve" ? "approved" : "rejected", reviewedBy);
    } catch {
      // e.g. already reviewed, or still waiting for the payment proof.
      await this.tell(reviewedBy, `El pedido #${found.number} no se puede ${cmd.action === "approve" ? "aprobar" : "rechazar"} (estado: ${found.status}).`);
      return true;
    }

    // "aprobar 12 45": approve and give the kitchen's turn in one step.
    const turn = cmd.action === "approve" ? /^(?:turno\s*)?#?([a-z]?\d{1,4})$/i.exec(cmd.reason ?? "")?.[1].toUpperCase() : undefined;
    if (turn) order = await this.orders.setKitchenTurn(order.id, turn);
    const turnText = turn ? ` Tu turno es el *${turn}*.` : "";

    if (cmd.action === "approve") {
      if (isPickup(order)) {
        await this.tellCustomer(
          order.customerPhone,
          `El local confirmó el pedido; está en preparación.${turn ? ` Turno de cocina ${turn} (sí se le dice al cliente).` : ""}`,
          `¡Buenas noticias! Tu pedido fue confirmado y ya está en preparación. 🍗${turnText} Es para recoger en el local: te avisamos cuando esté listo.`,
        );
        await this.tell(reviewedBy,
          `✅ Pedido #${order.number} aprobado. RECOGE EN EL LOCAL. Cuando esté, escribe: listo #${order.number} y al entregarlo: entregado #${order.number}`,
        );
        return true;
      }
      await this.tellCustomer(
        order.customerPhone,
        `El local confirmó el pedido; está en preparación y todavía NO ha salido.${turn ? ` Turno de cocina ${turn} (sí se le dice al cliente).` : ""}`,
        `¡Buenas noticias! Tu pedido fue confirmado y ya está en preparación. 🍗${turnText} Te avisamos cuando salga para ${order.deliveryAddress}.`,
      );
      const { ok, failed } = await this.notifyCouriers(order);
      const courierNote =
        ok.length + failed.length === 0
          ? " No hay domiciliario asignado (domiciliario <número>)."
          : (ok.length === 1 ? " Ya se le avisó al domiciliario." : ok.length > 1 ? ` Ya se les avisó a los ${ok.length} domiciliarios.` : "") +
            (failed.length
              ? ` ⚠️ NO se pudo avisar al domiciliario (${failed.map((c) => `+${c}`).join(", ")}). Avísale tú y revisa el número con: estado`
              : "");
      await this.tell(reviewedBy, `✅ Pedido #${order.number} aprobado.${courierNote}`);
    } else {
      const reason = cmd.reason ? ` Motivo: ${cmd.reason}.` : "";
      await this.tellCustomer(
        order.customerPhone,
        `El local RECHAZÓ el pedido de $${order.totalCop.toLocaleString("es-CO")}.${reason} Si el cliente responde algo que no sea hacer un pedido nuevo, avisa al equipo con escalate_to_staff contando qué dijo.`,
        `Lo sentimos, tu pedido no pudo confirmarse.${reason} Si quieres, te ayudo a cambiarlo o a hacer otro pedido.`,
      );
      await this.tell(reviewedBy, `❌ Pedido #${order.number} rechazado. Ya se le avisó al cliente.`);
    }
    return true;
  }

  /**
   * The courier wrote "llevo", "ya salí", "voy" without a number. With one order waiting to leave it is that one;
   * with several, the list comes back so they answer with the number.
   */
  async courierLeaving(courier: string): Promise<void> {
    const waiting = (await this.orders.openOrders()).filter((o) => ["approved", "ready"].includes(o.status) && !isPickup(o));
    if (waiting.length === 1) {
      await this.handle(`salio ${waiting[0].number}`, courier);
      return;
    }
    await this.tell(
      courier,
      waiting.length === 0
        ? "No hay domicilios esperando para salir."
        : `¿Con cuál sales? Escribe *salio* y el número:\n${waiting.map((o) => `• salio ${o.number}${o.kitchenTurn ? ` (turno ${o.kitchenTurn})` : ""} · ${o.customerName} · ${o.zone}`).join("\n")}`,
    );
  }

  /** Every courier on shift gets the order; they agree among themselves who takes it. */
  private async notifyCouriers(order: Order): Promise<{ ok: string[]; failed: string[] }> {
    const couriers = effectiveCouriers(this.config?.courierChatId, this.config?.now() ?? new Date());
    const cop = (n: number) => `$${n.toLocaleString("es-CO")}`;
    const charge =
      order.paymentMethod === "cash"
        ? `Cobrar ${cop(order.totalCop)} en efectivo`
        : `Ya pagó por transferencia (${cop(order.totalCop)}). No cobrar`;
    const ok: string[] = [];
    const failed: string[] = [];
    for (const courier of couriers) {
      try {
        const params = [
          order.kitchenTurn ? `${order.number} · TURNO COCINA ${order.kitchenTurn}` : String(order.number),
          order.customerName,
          contactLabel(order.customerPhone),
          order.deliveryAddress,
          mapsLink(order),
          order.items.map(itemLabel).join(", "),
          charge,
        ];
        try {
          // Two buttons, nothing to type: "Llevar pedido" tells the customer it is on its way, "Entregado" closes it.
          await this.whatsapp.sendTemplate(courier, "domicilio_con_botones", params, [`onway:${order.number}`, `delivered:${order.number}`]);
        } catch (err) {
          // e.g. the template with buttons is not approved yet: the plain one still works ("llevo" / "entregado #N").
          console.error("Courier template with buttons failed, using the plain one:", (err as Error).message);
          await this.whatsapp.sendTemplate(courier, "domicilio_asignado", params);
        }
        ok.push(courier);
      } catch (err) {
        console.error(`Courier notification to ${courier} failed for #${order.number}:`, (err as Error).message);
        failed.push(courier);
      }
    }
    return { ok, failed };
  }
}
