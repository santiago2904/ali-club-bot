import { describe, it, expect, beforeEach } from "vitest";
import { HUMAN_PAUSE_MS, isAutoReply, isBotPaused, resetBotPause, setBotEnabled, setChatBot } from "./botPause";

const now = new Date(2026, 11, 16, 18, 0);
const minutesAgo = (m: number) => new Date(now.getTime() - m * 60_000);
const human = (at: Date | null) => async () => at;

describe("isBotPaused", () => {
  beforeEach(resetBotPause);

  it("answers when no person has written in the chat", async () => {
    expect(await isBotPaused("57300", now, human(null))).toBe(false);
  });

  it("stays quiet while a person from the shop wrote in the last 10 minutes", async () => {
    expect(await isBotPaused("57300", now, human(minutesAgo(4)))).toBe(true);
  });

  it("takes the chat back 10 minutes after the last human message, so nobody is left unanswered", async () => {
    expect(await isBotPaused("57300", now, human(minutesAgo(11)))).toBe(false);
  });

  it("asks only for replies inside the pause window", async () => {
    let asked: Date | undefined;
    await isBotPaused("57300", now, async (_phone, since) => { asked = since; return null; });
    expect(now.getTime() - asked!.getTime()).toBe(HUMAN_PAUSE_MS);
  });

  it("bot off silences every chat, bot on brings it back", async () => {
    setBotEnabled(false);
    expect(await isBotPaused("57300", now, human(null))).toBe(true);
    setBotEnabled(true);
    expect(await isBotPaused("57300", now, human(null))).toBe(false);
  });

  it("bot off <number> silences one chat only", async () => {
    setChatBot("57300", false, now);
    expect(await isBotPaused("57300", now, human(null))).toBe(true);
    expect(await isBotPaused("57301", now, human(null))).toBe(false);
  });

  it("bot on <number> resumes even if a person wrote just before", async () => {
    setChatBot("57300", true, now);
    expect(await isBotPaused("57300", now, human(minutesAgo(5)))).toBe(false);
  });

  it("a person writing after bot on <number> pauses the chat again", async () => {
    setChatBot("57300", true, minutesAgo(20));
    expect(await isBotPaused("57300", now, human(minutesAgo(5)))).toBe(true);
  });

  it("keeps answering if the check itself fails", async () => {
    expect(await isBotPaused("57300", now, async () => { throw new Error("kapso down"); })).toBe(false);
  });
});

describe("isAutoReply", () => {
  it("recognizes the WhatsApp Business greeting and away messages", () => {
    expect(isAutoReply("Gracias por comunicarte con Ali~club. ¿Cómo podemos ayudarte?")).toBe(true);
    expect(isAutoReply("Gracias por tu mensaje. En este momento no podemos responder, pero lo haremos pronto.")).toBe(true);
    expect(isAutoReply("Ya sale tu pedido")).toBe(false);
  });
});
