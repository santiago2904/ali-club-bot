export const BOT_CONFIG = Symbol("BotConfig");

export interface BotConfig {
  /** Staff who review orders. A staff number can also order as a customer (non-command messages). */
  staffChatIds: string[];
  /** Courier who receives approved orders; optional. */
  courierChatId?: string;
  qrImagePath: string;
  /** Bank key to pay by transfer without the QR. */
  paymentKey?: string;
  /** The point of sale connection has its keys; "sistema on/off" decides whether it is used. */
  posConfigured?: boolean;
  allowedSenders: "*" | string[];
  /** Numbers that can try the bot outside business hours (testing). */
  testSenders?: string[];
  now: () => Date;
}
