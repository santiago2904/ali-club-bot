import { z } from "zod";

const schema = z.object({
  ANTHROPIC_API_KEY: z.string().min(1),
  DATABASE_URL: z.string().min(1),
  KAPSO_API_KEY: z.string().min(1),
  WHATSAPP_PHONE_NUMBER_ID: z.string().min(1),
  WHATSAPP_VERIFY_TOKEN: z.string().min(1),
  // Comma-separated staff numbers that receive and approve orders.
  STAFF_CHAT_ID: z
    .string()
    .trim()
    .min(1)
    .transform((v) => v.split(",").map((n) => n.trim()).filter(Boolean)),
  COURIER_CHAT_ID: z.string().trim().min(1).optional(),
  PROOF_DIR: z.string().min(1),
  QR_IMAGE_PATH: z.string().min(1),
  // Point of sale (Firestore). The bot sends orders there only when all four are set.
  POS_API_KEY: z.string().trim().min(1).optional(),
  POS_PROJECT_ID: z.string().trim().min(1).optional(),
  POS_COMPANY: z.string().trim().min(1).optional(),
  // Sede id. Use a "Pruebas_" sede until going live.
  POS_SEDE: z.string().trim().min(1).optional(),
  // Bank key customers can type when the QR does not open. Optional.
  PAYMENT_KEY: z.string().trim().min(1).optional(),
  PORT: z.coerce.number().int().positive(),
  KAPSO_WEBHOOK_SECRET: z.string().min(1),
  // Comma-separated numbers that may try the bot outside business hours (testing). Optional.
  TEST_SENDERS: z
    .string()
    .optional()
    .transform((v) => (v ?? "").split(",").map((n) => n.trim()).filter(Boolean)),
  // Comma-separated customer numbers the bot may answer, or "*" for everyone.
  ALLOWED_SENDERS: z
    .string()
    .trim()
    .min(1)
    .transform((v): "*" | string[] => (v === "*" ? "*" : v.split(",").map((n) => n.trim()).filter(Boolean))),
});

export type Env = z.infer<typeof schema>;

export function loadEnv(raw: Record<string, string | undefined>): Env {
  return schema.parse(raw);
}

// Lazily loaded + cached so importing this module never validates process.env
// at import time (which would throw during tests where env vars are absent).
// Production consumers call getEnv() at runtime, after process.env is populated.
let cachedEnv: Env | undefined;

export function getEnv(): Env {
  if (!cachedEnv) cachedEnv = loadEnv(process.env);
  return cachedEnv;
}
