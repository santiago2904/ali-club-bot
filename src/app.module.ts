import { Module } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import { getEnv } from "./config/env";
import { ORDER_REPOSITORY } from "./orders/orderRepository";
import { PrismaOrderRepository } from "./orders/prismaOrderRepository";
import { OrderService } from "./orders/orderService";
import { SESSION_STORE } from "./sessions/sessionStore";
import { PrismaSessionStore } from "./sessions/prismaSessionStore";
import { CLOSED_HOURS_CONTACTS, PrismaClosedHoursContacts } from "./sessions/closedHoursContacts";
import { ReopenNotifier } from "./bot/reopenNotifier";
import { PendingReminder } from "./bot/pendingReminder";
import { RuntimeSettingsLoader } from "./config/runtimeSettingsLoader";
import { PROOF_STORAGE } from "./storage/proofStorage";
import { LocalProofStorage } from "./storage/localProofStorage";
import { WHATSAPP_CLIENT } from "./whatsapp/client";
import { KapsoWhatsAppClient } from "./whatsapp/kapsoClient";
import { LLM_CLIENT } from "./agent/llmClient";
import { AnthropicLlmClient } from "./agent/anthropicLlmClient";
import { AnthropicReceiptChecker, RECEIPT_CHECKER } from "./agent/receiptChecker";
import { Orchestrator } from "./agent/orchestrator";
import { StaffController } from "./staff/control";
import { BOT_CONFIG, type BotConfig } from "./bot/botConfig";
import { effectiveStaff } from "./config/runtimeSettings";
import { VERIFY_TOKEN, WebhookController } from "./bot/webhook.controller";
import { APP_SECRET, WhatsAppSignatureGuard } from "./bot/whatsappSignature.guard";

const env = getEnv();

const botConfig: BotConfig = {
  // Read on every use: admins added from the chat ("admin <número>") count at once.
  get staffChatIds() {
    return effectiveStaff(env.STAFF_CHAT_ID);
  },
  courierChatId: env.COURIER_CHAT_ID,
  qrImagePath: env.QR_IMAGE_PATH,
  paymentKey: env.PAYMENT_KEY,
  allowedSenders: env.ALLOWED_SENDERS,
  testSenders: env.TEST_SENDERS,
  now: () => new Date(),
};

@Module({
  controllers: [WebhookController],
  providers: [
    OrderService,
    Orchestrator,
    StaffController,
    { provide: PrismaClient, useFactory: () => new PrismaClient() },
    { provide: ORDER_REPOSITORY, useClass: PrismaOrderRepository },
    { provide: SESSION_STORE, useFactory: (prisma: PrismaClient) => new PrismaSessionStore(prisma), inject: [PrismaClient] },
    { provide: CLOSED_HOURS_CONTACTS, useFactory: (prisma: PrismaClient) => new PrismaClosedHoursContacts(prisma), inject: [PrismaClient] },
    ReopenNotifier,
    PendingReminder,
    { provide: RuntimeSettingsLoader, useFactory: (prisma: PrismaClient) => new RuntimeSettingsLoader(prisma), inject: [PrismaClient] },
    { provide: PROOF_STORAGE, useFactory: () => new LocalProofStorage(env.PROOF_DIR) },
    { provide: WHATSAPP_CLIENT, useFactory: () => new KapsoWhatsAppClient(env.KAPSO_API_KEY, env.WHATSAPP_PHONE_NUMBER_ID) },
    { provide: LLM_CLIENT, useFactory: () => new AnthropicLlmClient(env.ANTHROPIC_API_KEY) },
    { provide: RECEIPT_CHECKER, useFactory: () => new AnthropicReceiptChecker(env.ANTHROPIC_API_KEY) },
    { provide: BOT_CONFIG, useValue: botConfig },
    { provide: VERIFY_TOKEN, useValue: env.WHATSAPP_VERIFY_TOKEN },
    { provide: APP_SECRET, useFactory: () => env.KAPSO_WEBHOOK_SECRET },
    WhatsAppSignatureGuard,
  ],
})
export class AppModule {}
