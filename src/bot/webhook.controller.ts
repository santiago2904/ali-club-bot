import { Body, Controller, Get, Inject, Logger, Optional, Post, Query, Res, UseGuards } from "@nestjs/common";
import { noteStaffInbound } from "./staffWindow";
import type { Response } from "express";
import { parseWebhook } from "../whatsapp/webhook";
import { Orchestrator } from "../agent/orchestrator";
import { StaffController, parseStaffCommand } from "../staff/control";
import { BOT_CONFIG, type BotConfig } from "./botConfig";
import { WhatsAppSignatureGuard } from "./whatsappSignature.guard";
import { isBotPaused } from "./botPause";
import { effectiveCouriers } from "../config/runtimeSettings";
import { WHATSAPP_CLIENT, type WhatsAppClient } from "../whatsapp/client";

export const VERIFY_TOKEN = Symbol("VerifyToken");

@Controller()
export class WebhookController {
  private seen = new Set<string>();
  private queues = new Map<string, Promise<void>>();
  private readonly logger = new Logger(WebhookController.name);

  constructor(
    private orchestrator: Orchestrator,
    private staff: StaffController,
    @Inject(BOT_CONFIG) private config: BotConfig,
    @Inject(VERIFY_TOKEN) private verifyToken: string,
    @Optional() @Inject(WHATSAPP_CLIENT) private whatsapp?: WhatsAppClient,
  ) {}

  /** Runs tasks for the same key one after another. lazy: in-process, single instance only. */
  private inOrder(key: string, task: () => Promise<void>): Promise<void> {
    const next = (this.queues.get(key) ?? Promise.resolve()).then(task);
    this.queues.set(key, next);
    void next.finally(() => {
      if (this.queues.get(key) === next) this.queues.delete(key);
    });
    return next;
  }

  @Get("health")
  health(): { ok: true } {
    return { ok: true };
  }

  @Get("webhook")
  verify(@Query() q: Record<string, string>, @Res() res: Response): void {
    if (q["hub.verify_token"] === this.verifyToken && q["hub.challenge"]) {
      res.status(200).send(q["hub.challenge"]);
      return;
    }
    res.status(403).send("Forbidden");
  }

  @UseGuards(WhatsAppSignatureGuard)
  @Post("webhook")
  async receive(@Body() body: unknown): Promise<{ received: true }> {
    const messages = parseWebhook(body);
    for (const msg of messages) {
      if (this.seen.has(msg.messageId)) continue;
      this.seen.add(msg.messageId);

      // Two quick messages from one chat must not run concurrently: they share the session history.
      await this.inOrder(msg.from, async () => {
        try {
          const isStaff = this.config.staffChatIds.includes(msg.from);
          if (isStaff) {
            noteStaffInbound(msg.from, this.config.now());
            // Only commands and template buttons are staff actions; anything else is a normal chat.
            if (msg.kind === "button") {
              await this.staff.handleButton(msg.payload, msg.from);
              return;
            }
            if (msg.kind === "text" && parseStaffCommand(msg.text)) {
              await this.staff.handle(msg.text, msg.from);
              return;
            }
            // In their own words, typed or by voice note. Not an admin request → goes on as a normal chat.
            const said = msg.kind === "text" ? msg.text : msg.kind === "audio" ? await this.whatsapp?.getTranscript(msg.messageId) : null;
            if (said && (await this.staff.handleNatural(said, msg.from))) return;
          } else if (effectiveCouriers(this.config.courierChatId, this.config.now()).includes(msg.from)) {
            // The courier can only report a delivery; today's courier is never taken for a customer.
            if (msg.kind === "button" && /^(onway|delivered):\d+$/.test(msg.payload)) {
              await this.staff.handleButton(msg.payload, msg.from);
              return;
            }
            if (msg.kind === "text" && ["delivered", "onway"].includes(parseStaffCommand(msg.text)?.action ?? "")) {
              await this.staff.handle(msg.text, msg.from);
            } else if (msg.kind === "text" && /^\s*(ya\s+)?(lo\s+)?(llevo|voy|sal[ií]|saliendo|en camino|voy en camino)\b/i.test(msg.text)) {
              // No number to remember: "llevo" is enough when one order is waiting to leave.
              await this.staff.courierLeaving(msg.from);
            } else if (msg.kind === "text") {
              await this.whatsapp?.sendText(
                msg.from,
                "Hoy estás como domiciliario de Ali~club. Por aquí solo te llegan los domicilios; al salir con uno escribe *llevo* (o salio #número), y al entregarlo: entregado #número. Para lo demás, habla con el local.",
              );
            }
            return;
          }
          if (this.config.allowedSenders !== "*" && !this.config.allowedSenders.includes(msg.from)) {
            this.logger.log(`Ignoring message ${msg.messageId} from sender outside ALLOWED_SENDERS`);
            return;
          }
          // A person from the shop is handling this chat (or staff switched the bot off): stay out.
          const lookup = async (phone: string, since: Date) => (await this.whatsapp?.lastHumanReplyAt(phone, since)) ?? null;
          if (await isBotPaused(msg.from, this.config.now(), lookup)) {
            this.logger.log(`Bot paused for this chat; message ${msg.messageId} left to staff`);
            return;
          }
          if (msg.kind === "text") await this.orchestrator.handleText(msg.from, msg.text, msg.profileName);
          else if (msg.kind === "order") await this.orchestrator.handleOrder(msg.from, msg.items, msg.messageId);
          else if (msg.kind === "location") await this.orchestrator.handleLocation(msg.from, msg.lat, msg.lng);
          else if (msg.kind === "image") await this.orchestrator.handleImage(msg.from, msg.mediaId);
          else if (msg.kind === "unsupported") await this.orchestrator.handleUnsupported(msg.from);
          else if (msg.kind === "audio") await this.orchestrator.handleAudio(msg.from, msg.messageId, msg.profileName);
        } catch (err) {
          this.logger.error(`Failed to process message ${msg.messageId}`, err as Error);
        }
      });
    }
    return { received: true };
  }
}
