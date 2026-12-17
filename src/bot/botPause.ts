/**
 * When does the bot keep quiet?
 * - a person from the shop wrote in that chat recently (they are handling it), or
 * - staff switched the bot off, for everyone ("bot off") or for one chat ("bot off <number>").
 *
 * The global switch is stored (runtimeSettings). lazy: per-chat switches live in memory and reset on restart.
 */

/**
 * How long the bot stays out of a chat after a person from the shop writes in it.
 * Short on purpose (owner, Dec 2026): if staff goes quiet, the bot picks the customer back up.
 */
export const HUMAN_PAUSE_MS = 10 * 60_000;

import { botEnabled as globalBotEnabled, setBot } from "../config/runtimeSettings";

/** Chats silenced by hand. */
const chatOff = new Set<string>();
/** "bot on <number>": human messages before this moment no longer pause that chat. */
const chatResumedAt = new Map<string, number>();

export function setBotEnabled(on: boolean): void {
  setBot(on);
}

export function isBotEnabled(): boolean {
  return globalBotEnabled();
}

export function setChatBot(phone: string, on: boolean, now: Date): void {
  if (on) {
    chatOff.delete(phone);
    chatResumedAt.set(phone, now.getTime());
  } else {
    chatOff.add(phone);
    chatResumedAt.delete(phone);
  }
}

export function resetBotPause(): void {
  setBot(true);
  chatOff.clear();
  chatResumedAt.clear();
}

// WhatsApp Business greeting / away messages also come from the app but nobody typed them.
const AUTO_REPLIES = [/^gracias por comunicarte con ali/i, /^gracias por tu mensaje\. en este momento no podemos responder/i];

export function isAutoReply(text: string): boolean {
  return AUTO_REPLIES.some((re) => re.test(text.trim()));
}

/** Latest message a person typed to `phone` from the WhatsApp Business app since `since`, if any. */
export type HumanReplyLookup = (phone: string, since: Date) => Promise<Date | null>;

export async function isBotPaused(phone: string, now: Date, lastHumanReplyAt: HumanReplyLookup): Promise<boolean> {
  if (!globalBotEnabled() || chatOff.has(phone)) return true;
  let last: Date | null;
  try {
    last = await lastHumanReplyAt(phone, new Date(now.getTime() - HUMAN_PAUSE_MS));
  } catch (err) {
    // Not knowing must not leave the customer without an answer.
    console.error("Human-reply check failed, bot keeps answering:", (err as Error).message);
    return false;
  }
  if (!last) return false;
  if (last.getTime() <= (chatResumedAt.get(phone) ?? 0)) return false;
  return now.getTime() - last.getTime() < HUMAN_PAUSE_MS;
}
