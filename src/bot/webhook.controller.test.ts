import { describe, it, expect, vi } from "vitest";
import { WebhookController } from "./webhook.controller";
import type { BotConfig } from "./botConfig";
import { resetBotPause } from "./botPause";

function make(over: { verifyToken?: string; allowedSenders?: "*" | string[] } = {}) {
  const orchestrator = { handleText: vi.fn(async () => []), handleImage: vi.fn(async () => {}) };
  const staff = { handle: vi.fn(async () => false), handleNatural: vi.fn(async (text: string) => /acabaron/.test(text)) };
  const config: BotConfig = {
    staffChatIds: ["staff-1"],
    qrImagePath: "/qr.png",
    allowedSenders: over.allowedSenders ?? "*",
    now: () => new Date(),
  };
  const ctrl = new WebhookController(
    orchestrator as any,
    staff as any,
    config,
    over.verifyToken ?? "verify-me",
  );
  return { ctrl, orchestrator, staff };
}

function res() {
  const r: any = {};
  r.status = vi.fn(() => r);
  r.send = vi.fn(() => r);
  return r;
}

describe("GET /webhook verification", () => {
  it("echoes the challenge when the token matches", () => {
    const { ctrl } = make();
    const r = res();
    ctrl.verify({ "hub.verify_token": "verify-me", "hub.challenge": "12345" }, r);
    expect(r.status).toHaveBeenCalledWith(200);
    expect(r.send).toHaveBeenCalledWith("12345");
  });

  it("rejects a wrong token", () => {
    const { ctrl } = make();
    const r = res();
    ctrl.verify({ "hub.verify_token": "nope", "hub.challenge": "1" }, r);
    expect(r.status).toHaveBeenCalledWith(403);
  });
});

describe("POST /webhook routing", () => {
  const textBody = (from: string, id: string, body: string) => ({
    entry: [{ changes: [{ value: { messages: [{ from, id, type: "text", text: { body } }] } }] }],
  });

  it("handles one message per sender at a time (two quick messages must not interleave)", async () => {
    const { ctrl, orchestrator } = make();
    const events: string[] = [];
    orchestrator.handleText.mockImplementation((async (_from: string, text: string) => {
      events.push(`start ${text}`);
      await new Promise((r) => setTimeout(r, 10));
      events.push(`end ${text}`);
      return [];
    }) as any);
    await Promise.all([
      ctrl.receive(textBody("57300", "q1", "buenas")),
      ctrl.receive(textBody("57300", "q2", "ya?")),
    ]);
    expect(events).toEqual(["start buenas", "end buenas", "start ya?", "end ya?"]);
  });

  it("lets the courier mark an order delivered, but nothing else", async () => {
    const orchestrator = { handleText: vi.fn(async () => []) };
    const staff = { handle: vi.fn(async () => true), courierLeaving: vi.fn(async () => undefined) };
    const config: BotConfig = { staffChatIds: ["staff-1"], courierChatId: "courier-1", qrImagePath: "/qr.png", allowedSenders: ["57300"], now: () => new Date() };
    const ctrl = new WebhookController(orchestrator as any, staff as any, config, "verify-me");
    await ctrl.receive(textBody("courier-1", "c1", "entregado #12"));
    expect(staff.handle).toHaveBeenCalledWith("entregado #12", "courier-1");
    await ctrl.receive(textBody("courier-1", "c2", "aprobar #12"));
    expect(staff.handle).toHaveBeenCalledTimes(1);
    await ctrl.receive(textBody("courier-1", "c3", "Ya lo llevo"));
    expect(staff.courierLeaving).toHaveBeenCalledWith("courier-1");
  });

  it("never takes today's courier for a customer", async () => {
    const orchestrator = { handleText: vi.fn(async () => []) };
    const staff = { handle: vi.fn(async () => true) };
    const config: BotConfig = { staffChatIds: ["staff-1"], courierChatId: "courier-1", qrImagePath: "/qr.png", allowedSenders: "*", now: () => new Date() };
    const ctrl = new WebhookController(orchestrator as any, staff as any, config, "verify-me");
    await ctrl.receive(textBody("courier-1", "c9", "Oe pero calmadito"));
    expect(orchestrator.handleText).not.toHaveBeenCalled();
  });

  it("stays quiet in a chat a person from the shop is handling, but still obeys staff commands", async () => {
    resetBotPause();
    const orchestrator = { handleText: vi.fn(async () => []) };
    const staff = { handle: vi.fn(async () => true) };
    const config: BotConfig = { staffChatIds: ["staff-1"], qrImagePath: "/qr.png", allowedSenders: "*", now: () => new Date() };
    const whatsapp = { lastHumanReplyAt: vi.fn(async (phone: string) => (phone === "57300" ? new Date(Date.now() - 60_000) : null)) };
    const ctrl = new WebhookController(orchestrator as any, staff as any, config, "verify-me", whatsapp as any);
    await ctrl.receive(textBody("57300", "p1", "hola"));
    expect(orchestrator.handleText).not.toHaveBeenCalled();
    await ctrl.receive(textBody("57301", "p2", "hola"));
    expect(orchestrator.handleText).toHaveBeenCalledWith("57301", "hola", undefined);
    await ctrl.receive(textBody("staff-1", "p3", "aprobar #3"));
    expect(staff.handle).toHaveBeenCalledWith("aprobar #3", "staff-1");
  });

  it("routes a customer text to the orchestrator", async () => {
    const { ctrl, orchestrator } = make();
    await ctrl.receive(textBody("57300", "m1", "hola"));
    expect(orchestrator.handleText).toHaveBeenCalledWith("57300", "hola", undefined);
  });

  it("routes a staff-chat message to the staff controller", async () => {
    const { ctrl, staff, orchestrator } = make();
    await ctrl.receive(textBody("staff-1", "m2", "aprobar #3"));
    expect(staff.handle).toHaveBeenCalledWith("aprobar #3", "staff-1");
    expect(orchestrator.handleText).not.toHaveBeenCalled();
  });

  it("dedupes repeated message ids", async () => {
    const { ctrl, orchestrator } = make();
    await ctrl.receive(textBody("57300", "dup", "hola"));
    await ctrl.receive(textBody("57300", "dup", "hola"));
    expect(orchestrator.handleText).toHaveBeenCalledTimes(1);
  });

  it("ignores customers outside the allowlist", async () => {
    const { ctrl, orchestrator } = make({ allowedSenders: ["57311"] });
    await ctrl.receive(textBody("57300", "m3", "hola"));
    expect(orchestrator.handleText).not.toHaveBeenCalled();
  });

  it("routes allowlisted customers to the orchestrator", async () => {
    const { ctrl, orchestrator } = make({ allowedSenders: ["57311"] });
    await ctrl.receive(textBody("57311", "m4", "hola"));
    expect(orchestrator.handleText).toHaveBeenCalledWith("57311", "hola", undefined);
  });

  it("always routes staff even when not in the allowlist", async () => {
    const { ctrl, staff } = make({ allowedSenders: ["57311"] });
    await ctrl.receive(textBody("staff-1", "m5", "aprobar #3"));
    expect(staff.handle).toHaveBeenCalledWith("aprobar #3", "staff-1");
  });

  it("lets an admin write in their own words; it never reaches the customer flow", async () => {
    const { ctrl, staff, orchestrator } = make({ allowedSenders: ["staff-1"] });
    await ctrl.receive(textBody("staff-1", "m8", "se acabaron las alitas"));
    expect(staff.handleNatural).toHaveBeenCalledWith("se acabaron las alitas", "staff-1");
    expect(orchestrator.handleText).not.toHaveBeenCalled();
  });

  it("treats a staff number's non-command message as a normal customer chat", async () => {
    const { ctrl, staff, orchestrator } = make({ allowedSenders: ["staff-1"] });
    await ctrl.receive(textBody("staff-1", "m9", "quiero 8 alitas"));
    expect(staff.handle).not.toHaveBeenCalled();
    expect(orchestrator.handleText).toHaveBeenCalledWith("staff-1", "quiero 8 alitas", undefined);
  });
});
