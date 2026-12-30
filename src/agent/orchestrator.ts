import { Inject, Injectable, Optional } from "@nestjs/common";
import { staffWindowOpen } from "../bot/staffWindow";
import { LLM_CLIENT, type LlmClient } from "./llmClient";
import { SESSION_STORE, type SessionStore } from "../sessions/sessionStore";
import { OrderService } from "../orders/orderService";
import { contactLabel, isRealPhone, WHATSAPP_CLIENT, type WhatsAppClient } from "../whatsapp/client";
import { PROOF_STORAGE, type ProofStorage } from "../storage/proofStorage";
import { BOT_CONFIG, type BotConfig } from "../bot/botConfig";
import { calcSubtotalCop, isPickup, itemLabel, mapsLink, type Order, type OrderDraft } from "../domain/order";
import { isBotEnabled, isBotPaused } from "../bot/botPause";
import { RECEIPT_CHECKER, describeReceipt, type ReceiptChecker, type ReceiptReading } from "./receiptChecker";
import { CLOSED_HOURS_CONTACTS, type ClosedHoursContacts } from "../sessions/closedHoursContacts";
import { buildSystemPrompt } from "./prompt";
import { TOOL_DEFS, runTool, type ToolContext } from "./tools";
import { staffOrderCard } from "./orderCard";
import { isOpen, hoursText } from "../config/businessHours";
import { findProductByRetailerId, isSoldOut } from "../config/menu";
import { isDeliveryEnabled, isFixedZone, quoteDelivery } from "../config/delivery";
import { deliveryResumeText, posEnabled } from "../config/runtimeSettings";
import type { CatalogOrderItem } from "../whatsapp/webhook";
import type { Session } from "../sessions/sessionStore";

const MAX_TOOL_ROUNDS = 8;

/** Tools that send their own message to the customer: the turn ends right after them (no extra LLM call). */
const TERMINAL_TOOLS = new Set(["request_location", "send_catalog", "send_qr"]);
/** Their interactive message already says it all, so any text the model wrote alongside is dropped. */
const SELF_EXPLANATORY_TOOLS = new Set(["request_location", "send_catalog"]);

/** Don't repeat the "technical problem" apology to the same customer more often than this. */
const OUTAGE_NOTICE_EVERY_MS = 10 * 60 * 1000;
const CLOSED_NOTICE_EVERY_MS = 30 * 60 * 1000;
/** How far back the bot reads what staff told the customer. */
const STAFF_CONTEXT_MS = 3 * 60 * 60 * 1000;
// Silence with an unfinished order before the bot reminds the customer once. 0 turns it off (tests).
const NUDGE_AFTER_MS = process.env.VITEST ? 0 : 7 * 60_000;
/** Orders the customer is still waiting on. */
const ACTIVE_STATUSES: string[] = ["awaiting_payment", "pending_review", "approved", "ready", "on_the_way"];

const cop = (n: number) => `$${n.toLocaleString("es-CO")}`;

/** First name from the WhatsApp profile, only if it looks like a real name ("Santiago Palacio" -> "Santiago"). */
export function greetingName(profileName?: string): string | null {
  const first = profileName?.trim().split(/\s+/)[0] ?? "";
  if (!/^[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]{2,20}$/.test(first)) return null;
  return first[0].toUpperCase() + first.slice(1).toLowerCase();
}

@Injectable()
export class Orchestrator {
  constructor(
    @Inject(LLM_CLIENT) private llm: LlmClient,
    @Inject(SESSION_STORE) private store: SessionStore,
    private orders: OrderService,
    @Inject(WHATSAPP_CLIENT) private whatsapp: WhatsAppClient,
    @Inject(PROOF_STORAGE) private storage: ProofStorage,
    @Inject(BOT_CONFIG) private config: BotConfig,
    @Optional() @Inject(RECEIPT_CHECKER) private receipts?: ReceiptChecker,
    @Optional() @Inject(CLOSED_HOURS_CONTACTS) private closedContacts?: ClosedHoursContacts,
  ) {}

  /** Test numbers can try the bot at any hour. */
  private isOpenFor(phone: string): boolean {
    return isOpen(this.config.now()) || Boolean(this.config.testSenders?.includes(phone));
  }

  private lastClosedNotice = new Map<string, number>();

  /** What staff typed to this customer since the bot last spoke, so the bot does not contradict them. */
  private async staffNote(phone: string, session: Session): Promise<string> {
    if (session.history.length === 0) return "";
    try {
      const now = this.config.now().getTime();
      const since = new Date(Math.max(session.updatedAt.getTime(), now - STAFF_CONTEXT_MS));
      const said = (await this.whatsapp.staffMessagesSince(phone, since)).map((m) => m.text.replace(/\s+/g, " ").trim()).filter(Boolean);
      if (said.length === 0) return "";
      return `[Mientras tanto, una persona del local le escribió al cliente por este chat: ${said.map((t) => `"${t.slice(0, 200)}"`).join(" | ").slice(0, 900)}. Lo que ella dijo manda sobre lo que tú sabías (totales, cambios al pedido, si ya está listo o entregado).]\n`;
    } catch (err) {
      console.error("Could not read staff messages:", (err as Error).message);
      return "";
    }
  }

  /**
   * Customers often go quiet with the order half done and it just sits there (admin, 28 Dec 2026).
   * One reminder after a few minutes of silence, saying exactly what is missing. Only one: no nagging.
   * lazy: timers live in memory; a restart drops the pending reminders.
   */
  private nudges = new Map<string, NodeJS.Timeout>();

  private scheduleNudge(phone: string): void {
    clearTimeout(this.nudges.get(phone));
    this.nudges.delete(phone);
    // What to say, or whether to say anything, is decided when it fires: by then the customer may have finished.
    if (NUDGE_AFTER_MS <= 0) return;
    const timer = setTimeout(() => void this.nudge(phone).catch((err) => console.error("Nudge failed:", (err as Error).message)), NUDGE_AFTER_MS);
    timer.unref?.();
    this.nudges.set(phone, timer);
  }

  /** What an unfinished order still needs, in the customer's words. */
  static missingText(draft: OrderDraft): string {
    if (!draft.zone) return "saber si es a domicilio (y en qué barrio o sector) o si pasas a recoger";
    if (!draft.customerName) return isPickup(draft) ? "saber a nombre de quién va" : "saber a nombre de quién va y dónde te lo entregamos";
    if (!isPickup(draft) && !draft.deliveryAddress) return "saber dónde te lo entregamos";
    return "que me confirmes el pedido y cómo pagas (transferencia o efectivo)";
  }

  async nudge(phone: string): Promise<boolean> {
    this.nudges.delete(phone);
    if (!isBotEnabled() || !this.isOpenFor(phone)) return false;
    await this.store.load(phone);
    const session = this.store.get(phone);
    // The last word was the bot's: the customer is the one who went quiet.
    const last = session.history.at(-1);
    if (last?.role !== "assistant") return false;
    const lastText = (Array.isArray(last.content) ? last.content : []).map((c: any) => (c?.type === "text" ? c.text : "")).join(" ");
    let text: string;
    if (session.draft.items.length > 0) {
      text = `¿Sigues por ahí? 😊 Para poder cerrar y montar tu pedido solo me falta ${Orchestrator.missingText(session.draft)}.`;
    } else if ((await this.orders.recentByPhone(phone)).some((o) => o.status === "awaiting_payment")) {
      text = "¿Sigues por ahí? 😊 Para poder montar tu pedido solo me falta el comprobante de la transferencia. Si prefieres pagar en efectivo, dímelo y lo cambio.";
    } else if (lastText.includes("?") && !lastText.startsWith("¿Sigues por ahí?")) {
      // The bot asked something and got no answer, with nothing ordered yet.
      text = "¿Sigues por ahí? 😊 Cuando quieras seguimos con tu pedido.";
    } else {
      return false;
    }
    // Someone from the shop is talking to them: stay out.
    const lookup = async (p: string, since: Date) => (await this.whatsapp.lastHumanReplyAt(p, since)) ?? null;
    if (await isBotPaused(phone, this.config.now(), lookup)) return false;
    await this.whatsapp.sendText(phone, text);
    session.history.push({ role: "assistant", content: [{ type: "text", text }] });
    this.store.save(session);
    return true;
  }

  async handleText(phone: string, text: string, profileName?: string): Promise<string[]> {
    clearTimeout(this.nudges.get(phone));
    this.nudges.delete(phone);
    let closedNote = "";
    if (!this.isOpenFor(phone)) {
      // Someone still waiting for an order must not hear "estamos cerrados".
      const waiting = (await this.orders.recentByPhone(phone)).some((o) => ACTIVE_STATUSES.includes(o.status));
      if (!waiting) {
        const msg = `¡Hola! En este momento estamos cerrados. ${hoursText()} Te escribimos apenas abramos. 🍗`;
        await this.closedContacts?.remember(phone, this.config.now());
        const nowMs = this.config.now().getTime();
        if (nowMs - (this.lastClosedNotice.get(phone) ?? 0) < CLOSED_NOTICE_EVERY_MS) return [];
        this.lastClosedNotice.set(phone, nowMs);
        await this.whatsapp.sendText(phone, msg);
        return [msg];
      }
      closedNote = "[El local ya cerró por hoy: NO tomes pedidos nuevos. Atiende solo lo relacionado con los pedidos en curso del cliente.]\n";
    }

    await this.closedContacts?.forget(phone);
    await this.store.load(phone);
    const session = this.store.get(phone);
    const isFirstMessage = session.history.length === 0;
    let intro = "";
    if (isFirstMessage) {
      // Greeting is sent by code: reliable and costs no tokens.
      const name = greetingName(profileName);
      await this.whatsapp.sendText(phone, `¡Hola${name ? ` ${name}` : ""}! 👋 Bienvenido/a a Ali~club 🍔🍗`);
      intro = `[El sistema ya saludó al cliente${name ? ` (${name})` : ""}; no vuelvas a saludar]\n`;
    }
    intro += closedNote + (await this.staffNote(phone, session));
    healHistory(session.history);
    session.history.push({ role: "user", content: [{ type: "text", text: intro + text }] });

    const system = buildSystemPrompt(this.config.now(), { paymentKey: this.config.paymentKey, hiddenPhone: !isRealPhone(phone) });
    const replies: string[] = [];
    // Text the model wrote before a tool call; used only if it ends the turn without saying anything.
    let held = "";
    let sentOther = false;
    let cutOff = false;

    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      let res;
      try {
        res = await this.llm.complete(system, session.history, TOOL_DEFS);
      } catch (err) {
        // Claude unavailable: the customer must not be left on read. Staff sees the chat in the Business app.
        console.error("LLM call failed:", (err as Error).message);
        await this.handleOutage(phone);
        sentOther = true;
        break;
      }

      // History keeps the model's content unchanged (thinking blocks must round-trip as-is).
      const assistantContent: any[] = res.raw ? [...res.raw] : [];
      if (!res.raw) {
        if (res.text) assistantContent.push({ type: "text", text: res.text });
        for (const tu of res.toolUses) {
          assistantContent.push({ type: "tool_use", id: tu.id, name: tu.name, input: tu.input });
        }
      }
      session.history.push({ role: "assistant", content: assistantContent });

      // Cut off mid tool call (token limit): nothing ran. Answer the calls so the chat stays valid, and ask again.
      if (res.stopReason !== "tool_use" && res.toolUses.length > 0) {
        healHistory(session.history);
        cutOff = true;
        continue;
      }

      // The interactive message already says it all: don't also send the model's text.
      if (res.toolUses.some((t) => SELF_EXPLANATORY_TOOLS.has(t.name))) res = { ...res, text: "" };
      // Mid-turn chatter: the model speaks again once it has the tool results, so sending this too
      // would give the customer two near-identical messages. Terminal tools end the turn, so keep theirs.
      if (res.stopReason === "tool_use" && res.toolUses.length > 0 && !res.toolUses.some((t) => TERMINAL_TOOLS.has(t.name))) {
        if (res.text.trim()) held = res.text;
        res = { ...res, text: "" };
      }

      if (res.text.trim()) {
        await this.whatsapp.sendText(phone, res.text);
        replies.push(res.text);
      }

      if (res.stopReason !== "tool_use" || res.toolUses.length === 0) break;

      const ctx: ToolContext = {
        session,
        store: this.store,
        orders: this.orders,
        whatsapp: this.whatsapp,
        qrImagePath: this.config.qrImagePath,
        paymentKey: this.config.paymentKey,
        staffChatIds: this.config.staffChatIds,
        courierChatId: this.config.courierChatId,
      };

      const toolResults: any[] = [];
      let terminalSent = false;
      for (const tu of res.toolUses) {
        let result: string;
        let confirmedOrderId: string | undefined;
        try {
          let silent: boolean | undefined;
          ({ result, confirmedOrderId, silent } = await runTool(tu.name, tu.input, ctx));
          // A terminal tool ends the turn only if it really messaged the customer.
          if (TERMINAL_TOOLS.has(tu.name) && !silent) terminalSent = true;
        } catch (err) {
          // Never leave the customer hanging: report the failure to the model so it can recover.
          console.error(`Tool ${tu.name} failed:`, (err as Error).message);
          result = `Error técnico en ${tu.name}. Sigue la conversación sin esa herramienta.`;
        }
        if (confirmedOrderId) {
          session.lastOrderId = confirmedOrderId;
          const order = await this.orders.getById(confirmedOrderId);
          if (order && order.status === "pending_review") await this.notifyStaffPendingReview(order);
        }
        toolResults.push({ type: "tool_result", tool_use_id: tu.id, content: result });
      }
      session.history.push({ role: "user", content: toolResults });
      this.store.save(session);
      if (terminalSent) {
        sentOther = true;
        break;
      }
    }

    // The customer must never be left without an answer.
    if (replies.length === 0 && !sentOther && held.trim()) {
      await this.whatsapp.sendText(phone, held);
      replies.push(held);
    }

    if (replies.length === 0 && !sentOther && cutOff) await this.handleOutage(phone);

    this.store.save(session);
    this.scheduleNudge(phone);
    return replies;
  }

  /** Cart sent from the WhatsApp catalog: add items to the draft, then let the agent continue. */
  async handleOrder(phone: string, items: CatalogOrderItem[], messageId?: string): Promise<string[]> {
    if (!this.isOpenFor(phone)) return this.handleText(phone, "");

    await this.store.load(phone);
    const session = this.store.get(phone);
    // Kapso redelivers a webhook when the bot restarts mid-request; the in-memory dedupe does not survive that.
    if (messageId && session.draft.lastCartId === messageId) return [];
    if (messageId) session.draft.lastCartId = messageId;
    const lines: string[] = [];
    const gone: string[] = [];
    for (const item of items) {
      const product = findProductByRetailerId(item.retailerId);
      if (product && isSoldOut(product.id, this.config.now())) {
        gone.push(product.name);
        continue;
      }
      const productId = product?.id ?? item.retailerId;
      const name = product?.name ?? `Producto del catálogo ${item.retailerId}`;
      const existing = session.draft.items.find((i) => i.productId === productId);
      if (existing) existing.quantity += item.quantity;
      else session.draft.items.push({ productId, name, quantity: item.quantity, unitPriceCop: item.priceCop });
      lines.push(`- ${item.quantity} x ${name} ($${item.priceCop.toLocaleString("es-CO")})`);
    }
    const subtotal = session.draft.items.reduce((sum, i) => sum + i.quantity * i.unitPriceCop, 0);
    const sorry = gone.length ? `\n\n⚠️ Hoy se nos agotó: ${gone.join(", ")}. No lo incluí; dime si lo cambiamos por otra cosa.` : "";
    if (!lines.length) {
      // The whole cart ran out: nothing to deliver yet, so no delivery question.
      const reply = `¡Qué pena! 🙏 Hoy se nos agotó: ${gone.join(", ")}. ¿Te antojas de otra cosa del menú?`;
      this.appendExchange(session, "[Pedido desde el catálogo] todo lo pedido está agotado hoy", reply);
      await this.whatsapp.sendText(phone, reply);
      return [reply];
    }
    const reply = `🛒 ¡Recibido! Tu pedido:\n${lines.join("\n")}\nSubtotal: ${cop(subtotal)}${sorry}`;
    // Handled without the LLM: the next step is always the same.
    this.appendExchange(session, ["[Pedido desde el catálogo]", ...lines].join("\n"), reply);
    await this.whatsapp.sendText(phone, reply);
    await this.askNextDeliveryStep(phone, session);
    return [reply];
  }

  /** A message WhatsApp does not deliver to bots. The usual one: a live location instead of a fixed pin. */
  async handleUnsupported(phone: string): Promise<string[]> {
    if (!this.isOpenFor(phone)) return this.handleText(phone, "");
    await this.store.load(phone);
    const session = this.store.get(phone);
    const reply =
      "No pude abrir ese mensaje 🙏 Si era tu ubicación: WhatsApp no nos entrega la ubicación *en tiempo real*. " +
      "Envíala así: 📎 > Ubicación > *Enviar mi ubicación actual*. Si era otra cosa, escríbemela en texto.";
    this.appendExchange(session, "[El cliente envió un mensaje que WhatsApp no entrega al bot; puede ser una ubicación en tiempo real]", reply);
    await this.whatsapp.sendText(phone, reply);
    return [reply];
  }

  /** Location shared by the customer: quote delivery by distance, then let the agent continue. */
  async handleLocation(phone: string, lat: number, lng: number): Promise<string[]> {
    if (!this.isOpenFor(phone)) return this.handleText(phone, "");

    await this.store.load(phone);
    const session = this.store.get(phone);
    const quote = quoteDelivery({ lat, lng });
    // A shared location means delivery: drop a previous "pickup" choice.
    if (isPickup(session.draft)) session.draft.deliveryAddress = undefined;
    let note: string;
    session.draft.deliveryLat = lat;
    session.draft.deliveryLng = lng;
    if (isFixedZone(session.draft.zone)) {
      // The sector's fixed fee wins; the pin only helps the courier find the place.
      const fee = session.draft.deliveryFeeCop;
      const reply =
        !session.draft.customerName || !session.draft.deliveryAddress
          ? `📍 ¡Listo, ubicación recibida! Domicilio: ${cop(fee)}.\nSolo me falta ${[!session.draft.customerName ? "tu *nombre*" : "", !session.draft.deliveryAddress ? "la *dirección* o el punto donde recibes, con una referencia para el domiciliario" : ""].filter(Boolean).join(" y ")}.`
          : `📍 ¡Listo, ubicación recibida! Domicilio: ${cop(fee)}. ¿Pagas por *transferencia* o en *efectivo* contra entrega?`;
      this.appendExchange(session, `[Ubicación compartida] se mantiene el precio fijo del sector (${session.draft.zone}): ${cop(fee)}.`, reply);
      await this.whatsapp.sendText(phone, reply);
      return [reply];
    }
    if (quote.covered) {
      session.draft.zone = `${quote.km} km`;
      session.draft.deliveryFeeCop = quote.feeCop;
      note = `distancia aprox. ${quote.km} km, domicilio $${quote.feeCop.toLocaleString("es-CO")}.`;
    } else {
      session.draft.zone = undefined;
      session.draft.deliveryFeeCop = 0;
      note = `distancia aprox. ${quote.km} km, FUERA de cobertura.`;
    }
    // Handled without the LLM: the reply depends only on the quote and what's missing.
    let reply: string;
    if (!quote.covered) {
      reply = `Uy, qué pena 😔 esa ubicación queda a unos ${quote.km} km y hasta allá no tenemos cobertura de domicilio. Dime en qué *barrio o sector* estás, por si es uno de los que sí cubrimos. Si no, puedes *pasar a recoger* tu pedido al local: escríbeme «recojo» y lo dejamos listo.`;
    } else if (session.draft.items.length === 0) {
      reply = `📍 ¡Sí llegamos! Domicilio: ${cop(quote.feeCop)}. ¿Qué te gustaría pedir?`;
    } else if (!session.draft.customerName || !session.draft.deliveryAddress) {
      const need = [!session.draft.customerName ? "tu *nombre*" : "", !session.draft.deliveryAddress ? "la *dirección* o el punto donde recibes, con una referencia para el domiciliario" : ""].filter(Boolean);
      reply = `📍 ¡Sí llegamos! Domicilio: ${cop(quote.feeCop)}.\nSolo me falta ${need.join(" y ")}.`;
    } else {
      reply = `📍 Domicilio: ${cop(quote.feeCop)}. ¿Pagas por *transferencia* o en *efectivo* contra entrega?`;
    }
    this.appendExchange(session, `[Ubicación compartida] ${note}`, reply);
    await this.whatsapp.sendText(phone, reply);
    return [reply];
  }

  /** Records a bot-handled exchange so the LLM keeps the context on the next message. */
  private appendExchange(session: Session, userNote: string, reply: string): void {
    session.history.push({ role: "user", content: [{ type: "text", text: userNote }] });
    session.history.push({ role: "assistant", content: [{ type: "text", text: reply }] });
    this.store.save(session);
    // Proofs, locations and carts end with the bot asking for the next thing too.
    this.scheduleNudge(session.phone);
  }

  private async askNextDeliveryStep(phone: string, session: Session): Promise<void> {
    const prev = session.draft.previous;
    if (!session.draft.zone && prev?.zone && prev.deliveryAddress && (isPickup(prev) || isDeliveryEnabled())) {
      await this.whatsapp.sendText(
        phone,
        isPickup(prev)
          ? "¿Este también lo *recoges en el local*? Responde *sí*, o comparte tu ubicación 📍 si lo quieres a domicilio."
          : `¿Te lo enviamos a la misma dirección de antes (*${prev.deliveryAddress}*, domicilio ${cop(prev.deliveryFeeCop)})? Responde *sí*, comparte otra ubicación 📍 o escribe «recojo».`,
      );
    } else if (!session.draft.zone && !isDeliveryEnabled()) {
      const resume = deliveryResumeText(this.config.now());
      await this.whatsapp.sendText(
        phone,
        resume
          ? `En este momento no tenemos domiciliario 🙏 el servicio a domicilio empieza a las *${resume}*. Puedes *pasar a recoger* tu pedido al local ya, o escribirnos a esa hora. ¿Te lo dejamos para recoger? Si sí, dime tu *nombre*.`
          : "Hoy no tenemos servicio a domicilio 🙏 pero puedes *pasar a recoger* tu pedido al local. ¿Te lo dejamos para recoger? Si sí, dime tu *nombre*.",
      );
    } else if (!session.draft.zone) {
      await this.whatsapp.sendLocationRequest(phone, "Para calcular el domicilio, compártenos tu ubicación con el botón de abajo 📍\nSi prefieres *pasar a recoger* al local, escríbeme «recojo».");
    } else if (isPickup(session.draft) && !session.draft.customerName) {
      await this.whatsapp.sendText(phone, "Envíame tu *nombre* para dejar listo el pedido a recoger.");
    } else if (!session.draft.customerName || !session.draft.deliveryAddress) {
      await this.whatsapp.sendText(phone, "Envíame tu *nombre* y la *dirección* con apto/casa y una referencia para el domiciliario.");
    } else {
      await this.whatsapp.sendText(phone, "¿Pagas por *transferencia* o en *efectivo* contra entrega?");
    }
  }

  private lastOutageNotice = new Map<string, number>();

  private async handleOutage(phone: string): Promise<void> {
    const now = this.config.now().getTime();
    if (now - (this.lastOutageNotice.get(phone) ?? 0) < OUTAGE_NOTICE_EVERY_MS) return;
    this.lastOutageNotice.set(phone, now);
    await this.whatsapp.sendText(
      phone,
      "Uy, estamos con un problema técnico 🙏 Ya le avisamos al equipo y en un momento te atienden por aquí mismo.",
    );
    for (const staff of this.config.staffChatIds) {
      try {
        // Template first: staff is often outside WhatsApp's 24h window, where free text is rejected.
        await this.whatsapp
          .sendTemplate(staff, "bot_necesita_ayuda", [contactLabel(phone), "El asistente no pudo responder por un problema técnico"])
          .catch(() => this.whatsapp.sendText(staff, `⚠️ El bot no pudo responder a ${contactLabel(phone)}. Atiéndelo desde la app de WhatsApp Business.`));
      } catch (err) {
        console.error("Outage staff alert failed:", (err as Error).message);
      }
    }
  }

  /** Voice note: use Kapso's transcript as if the customer had typed it. */
  async handleAudio(phone: string, messageId: string, profileName?: string): Promise<string[]> {
    if (!this.isOpenFor(phone)) return this.handleText(phone, "", profileName);
    const transcript = await this.whatsapp.getTranscript(messageId);
    if (!transcript) {
      const msg = "No pude escuchar bien tu audio 🙉 ¿Me lo escribes, porfa?";
      await this.whatsapp.sendText(phone, msg);
      return [msg];
    }
    return this.handleText(phone, `[Nota de voz transcrita] ${transcript}`, profileName);
  }

  async handleImage(phone: string, mediaId: string): Promise<void> {
    await this.store.load(phone);
    const session = this.store.get(phone);
    // A customer can have several unpaid orders open at once.
    const recent = await this.orders.recentByPhone(phone);
    const unpaid = recent.filter((o) => o.status === "awaiting_payment");
    if (unpaid.length === 0) {
      // Not waiting for a payment: the image may be a product photo, a question, or a late proof.
      let reading: ReceiptReading | null = null;
      try {
        const media = await this.whatsapp.downloadMedia(mediaId);
        reading = this.receipts ? await this.receipts.read(media.bytes, media.ext) : null;
      } catch (err) {
        console.error("Image reading failed:", (err as Error).message);
      }
      let media: { bytes: Buffer; ext: string } | null = null;
      const active = recent.filter((o) => ACTIVE_STATUSES.includes(o.status));
      if (reading && (reading.isPaymentReceipt || reading.showsPayment) && active.length === 0 && session.draft.items.length > 0) {
        // Paid before confirming: keep the proof so it is attached the moment the order exists.
        try {
          media = await this.whatsapp.downloadMedia(mediaId);
          const total = calcSubtotalCop(session.draft.items) + session.draft.deliveryFeeCop;
          const path = await this.storage.save(`previo-${Date.now()}`, media.bytes, media.ext);
          session.draft.pendingProof = { path, check: describeReceipt(reading, total) };
          this.store.save(session);
          await this.handleText(
            phone,
            "[El cliente envió el comprobante de pago ANTES de confirmar el pedido. Ya quedó guardado y el método de pago es transferencia: NO lo preguntes ni envíes QR. Termina lo que falte (datos de entrega, resumen) y cierra con confirm_order transfer; el comprobante se adjunta solo.]",
          );
          return;
        } catch (err) {
          console.error("Could not keep the early payment proof:", (err as Error).message);
        }
      }
      if (reading && (reading.isPaymentReceipt || reading.showsPayment) && active.length > 0) {
        // e.g. the customer switched from cash to transfer after the order was approved.
        const target = active.find((o) => o.id === session.lastOrderId) ?? active[active.length - 1];
        const check = describeReceipt(reading, target.totalCop);
        // lazy: the image is not stored on the order; staff sees it in the customer's chat.
        for (const staff of this.config.staffChatIds) {
          const reason = `Envió un comprobante de pago del pedido #${target.number}, que ya estaba confirmado. ${check} Míralo en el chat del cliente.`;
          await this.whatsapp
            .sendTemplate(staff, "bot_necesita_ayuda", [contactLabel(phone), reason])
            .catch(() => this.whatsapp.sendText(staff, `⚠️ ${contactLabel(phone)}: ${reason}`))
            .catch((err) => console.error(`Staff alert to ${staff} failed:`, (err as Error).message));
        }
        const reply = "¡Gracias! Recibimos tu comprobante y ya se lo pasamos al equipo para que lo verifique. 🙌";
        this.appendExchange(session, `[El cliente envió una imagen: comprobante de pago. ${check}]`, reply);
        await this.whatsapp.sendText(phone, reply);
        return;
      }
      const seen = reading?.description
        ? `[El cliente envió una imagen. Lo que se ve: ${reading.description}. Si es un producto del menú, tómalo como lo que quiere pedir o por lo que pregunta.]`
        : "[El cliente envió una imagen que no se pudo ver. Pídele que te escriba qué necesita.]";
      await this.handleText(phone, seen);
      return;
    }
    let pending = unpaid.find((o) => o.id === session.lastOrderId) ?? unpaid[unpaid.length - 1];
    const { bytes, ext } = await this.whatsapp.downloadMedia(mediaId);

    let proofCheck: string | null = null;
    let formalReceipt = true;
    if (this.receipts) {
      try {
        const reading = await this.receipts.read(bytes, ext, pending.totalCop);
        if (!reading.isPaymentReceipt && !reading.showsPayment) {
          await this.whatsapp.sendText(
            phone,
            "Mmm, esa imagen no parece un comprobante de pago 🤔 Envíanos la captura de la transferencia. Si el banco no te generó comprobante, sirve la captura de *Movimientos* donde se vea el pago.",
          );
          return;
        }
        formalReceipt = reading.isPaymentReceipt;
        // With several unpaid orders, the amount tells which one this payment is for.
        pending = unpaid.find((o) => o.totalCop === reading.amountCop) ?? pending;
        proofCheck = describeReceipt(reading, pending.totalCop);
      } catch (err) {
        // Reading is a convenience; staff still reviews the image.
        console.error("Receipt check failed:", (err as Error).message);
        proofCheck = "No se pudo leer automáticamente. Revisa la imagen.";
      }
    }

    const path = await this.storage.save(pending.id, bytes, ext);
    const order = await this.orders.attachProof(pending.id, path, proofCheck);
    this.appendExchange(session, "[El cliente envió el comprobante de pago]", "Recibimos tu comprobante. Tu pago queda en revisión.");
    await this.whatsapp.sendText(
      phone,
      formalReceipt
        ? "¡Gracias! Recibimos tu comprobante. Tu pago queda *en revisión* y te confirmamos apenas lo validemos. 🙌"
        : "¡Gracias! Recibimos tu captura. Como no es el comprobante, el local verifica el pago directo en el banco. Queda *en revisión* y te confirmamos apenas lo validemos. 🙌",
    );
    await this.notifyStaffPendingReview(order);
  }

  async notifyStaffPendingReview(order: Order): Promise<void> {
    const cop = (n: number) => `$${n.toLocaleString("es-CO")}`;
    // With the point of sale connected the order shows up there ("Por enlace"): staff asked not to get the
    // review card as well. Only the proof of a transfer still comes here, so someone can check it in the bank.
    // If the cashier does not take it, the pending reminder alerts staff.
    if (this.config.posConfigured && posEnabled()) {
      if (!order.proofImagePath) return;
      const caption = `🧾 Comprobante · ${order.customerName} · ${cop(order.totalCop)}${order.proofCheck ? `\n${order.proofCheck}` : ""}\nEl pedido está en la caja (Por enlace).`;
      let sent = 0;
      for (const staff of this.config.staffChatIds) {
        try {
          await this.whatsapp.sendImage(staff, order.proofImagePath, caption.slice(0, 1000));
          sent++;
        } catch (err) {
          console.error(`Proof to ${staff} failed:`, (err as Error).message);
        }
      }
      // Nobody could get the image (all outside WhatsApp's 24h window): fall back to the usual card.
      if (sent > 0) return;
    }
    const items = order.items.map(itemLabel).join(", ");
    const pickup = isPickup(order);
    const payment =
      order.paymentMethod === "transfer"
        ? `Transferencia. ${order.proofCheck ?? "Revisa el comprobante."}`
        : pickup ? "Efectivo al recoger" : "Efectivo contra entrega";
    const params = [
      String(order.number),
      `${order.customerName} (${contactLabel(order.customerPhone)})`,
      order.deliveryAddress,
      pickup ? "No aplica (recoge en el local)" : mapsLink(order),
      items,
      pickup ? `${cop(order.totalCop)} (sin domicilio)` : `${cop(order.totalCop)} (domicilio ${cop(order.deliveryFeeCop)})`,
      payment,
    ];
    // One staff member failing (e.g. outside the 24h window) must not block the others.
    for (const staff of this.config.staffChatIds) {
      try {
        await this.notifyOneStaff(staff, order, params);
      } catch (err) {
        console.error(`Staff alert to ${staff} failed:`, (err as Error).message);
      }
    }
  }

  private async notifyOneStaff(staff: string, order: Order, params: string[]): Promise<void> {
    // Preferred: a readable card with buttons. Free-form, so only for staff who wrote to the bot in the last 24h.
    const card = staffOrderCard(order);
    if (card.length <= 1000 && staffWindowOpen(staff, this.config.now())) {
      try {
        const buttons = [
          { id: `approve:${order.number}`, title: "Aprobar pedido" },
          ...(order.proofImagePath ? [{ id: `proof:${order.number}`, title: "Ver comprobante" }] : []),
        ];
        await this.whatsapp.sendButtons(staff, card, buttons);
        return;
      } catch (err) {
        console.error("Staff card failed, falling back to the template:", (err as Error).message);
      }
    }
    try {
      // Template, not free text: staff may be outside WhatsApp's 24h window.
      await this.whatsapp.sendTemplate(staff, "pedido_pendiente_revision", params, [
        `proof:${order.number}`,
        `approve:${order.number}`,
      ]);
    } catch (err) {
      // e.g. template not approved yet: free text still works inside the 24h window.
      console.error("Staff template failed, falling back to text:", (err as Error).message);
      const [id, customer, address, map, products, total, pay] = params;
      await this.whatsapp.sendText(
        staff,
        [
          `🔔 Pedido #${id} PENDIENTE DE REVISIÓN`,
          `Cliente: ${customer}`,
          `Dirección: ${address}`,
          `Mapa: ${map}`,
          `Productos: ${products}`,
          `Total: ${total}`,
          `Pago: ${pay}`,
          "",
          `Responde: aprobar #${id}  /  rechazar #${id} <motivo>`,
        ].join("\n"),
      );
      if (order.proofImagePath) {
        await this.whatsapp.sendImage(staff, order.proofImagePath, `Comprobante #${id}`);
      }
    }
  }
}

const NOT_RUN = "No se ejecutó: la respuesta se cortó antes de terminar. Vuelve a llamar la herramienta si todavía hace falta.";

/**
 * A turn cut short (token limit, restart mid-turn) leaves tool calls without results, and the API then
 * rejects every later message of that chat. Adds the missing results in place.
 */
export function healHistory(history: any[]): void {
  for (let i = 0; i < history.length; i++) {
    const m = history[i];
    if (m.role !== "assistant" || !Array.isArray(m.content)) continue;
    const ids: string[] = m.content.filter((b: any) => b?.type === "tool_use").map((b: any) => b.id);
    if (ids.length === 0) continue;
    const next = history[i + 1];
    const nextBlocks: any[] = next?.role === "user" && Array.isArray(next.content) ? next.content : [];
    const answered = new Set(nextBlocks.filter((b) => b?.type === "tool_result").map((b) => b.tool_use_id));
    const missing = ids.filter((id) => !answered.has(id)).map((id) => ({ type: "tool_result", tool_use_id: id, content: NOT_RUN }));
    if (missing.length === 0) continue;
    if (answered.size > 0) next.content = [...missing, ...nextBlocks];
    else history.splice(i + 1, 0, { role: "user", content: missing });
  }
}
