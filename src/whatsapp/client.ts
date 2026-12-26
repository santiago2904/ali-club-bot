export const WHATSAPP_CLIENT = Symbol("WhatsAppClient");

/** A phone goes in `to`; a business-scoped user id (customer with hidden number) goes in `recipient`. */
export function destination(id: string): { to: string } | { recipient: string } {
  return /^\d+$/.test(id) ? { to: id } : { recipient: id };
}

/** How staff sees a customer: the phone, or a note when WhatsApp hides it. */
/** WhatsApp hides some customers' numbers and gives a long internal id instead. */
export const isRealPhone = (id: string): boolean => /^\d{10,13}$/.test(id);

export function contactLabel(id: string): string {
  return /^\d+$/.test(id) ? `+${id}` : `cliente sin número visible (${id})`;
}

export interface WhatsAppClient {
  sendText(to: string, text: string): Promise<void>;
  sendImage(to: string, imagePath: string, caption?: string): Promise<void>;
  downloadMedia(mediaId: string): Promise<{ bytes: Buffer; ext: string }>;
  sendCatalog(to: string, bodyText: string): Promise<void>;
  sendLocationRequest(to: string, bodyText: string): Promise<void>;
  /** Free-form message with up to 3 reply buttons. Only works inside WhatsApp's 24h window. */
  sendButtons(to: string, bodyText: string, buttons: { id: string; title: string }[]): Promise<void>;
  /** Approved template: works outside the 24h window. buttonPayloads map to quick-reply buttons by index. */
  sendTemplate(to: string, name: string, bodyParams: string[], buttonPayloads?: string[]): Promise<void>;
  /** Transcript of a voice note (made by Kapso), or null if not available. */
  getTranscript(messageId: string): Promise<string | null>;
  /** Latest message a person typed to `phone` from the WhatsApp Business app since `since` (auto-replies excluded). */
  lastHumanReplyAt(phone: string, since: Date): Promise<Date | null>;
  /** What people from the shop typed to `phone` from the WhatsApp Business app since `since`, oldest first. */
  staffMessagesSince(phone: string, since: Date): Promise<{ at: Date; text: string }[]>;
}

type SentMessage =
  | { to: string; kind: "text"; text: string }
  | { to: string; kind: "image"; imagePath: string; caption?: string }
  | { to: string; kind: "catalog"; bodyText: string }
  | { to: string; kind: "location_request"; bodyText: string }
  | { to: string; kind: "buttons"; bodyText: string; buttons: { id: string; title: string }[] }
  | { to: string; kind: "template"; name: string; bodyParams: string[]; buttonPayloads?: string[] };

export class FakeWhatsAppClient implements WhatsAppClient {
  public sent: SentMessage[] = [];
  public transcripts = new Map<string, string>();
  public humanReplies = new Map<string, Date>();
  public staffMessages = new Map<string, { at: Date; text: string }[]>();

  async staffMessagesSince(phone: string, since: Date): Promise<{ at: Date; text: string }[]> {
    return (this.staffMessages.get(phone) ?? []).filter((m) => m.at >= since);
  }

  async lastHumanReplyAt(phone: string, since: Date): Promise<Date | null> {
    const at = this.humanReplies.get(phone);
    return at && at >= since ? at : null;
  }

  async getTranscript(messageId: string): Promise<string | null> {
    return this.transcripts.get(messageId) ?? null;
  }

  async sendText(to: string, text: string): Promise<void> {
    this.sent.push({ to, kind: "text", text });
  }

  async sendImage(to: string, imagePath: string, caption?: string): Promise<void> {
    this.sent.push({ to, kind: "image", imagePath, caption });
  }

  async sendCatalog(to: string, bodyText: string): Promise<void> {
    this.sent.push({ to, kind: "catalog", bodyText });
  }

  async sendLocationRequest(to: string, bodyText: string): Promise<void> {
    this.sent.push({ to, kind: "location_request", bodyText });
  }

  async sendButtons(to: string, bodyText: string, buttons: { id: string; title: string }[]): Promise<void> {
    this.sent.push({ to, kind: "buttons", bodyText, buttons });
  }

  async sendTemplate(to: string, name: string, bodyParams: string[], buttonPayloads?: string[]): Promise<void> {
    this.sent.push({ to, kind: "template", name, bodyParams, buttonPayloads });
  }

  async downloadMedia(_mediaId: string): Promise<{ bytes: Buffer; ext: string }> {
    return { bytes: Buffer.from("fake-image-bytes"), ext: "jpg" };
  }
}
