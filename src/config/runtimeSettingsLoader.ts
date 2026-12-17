import { Injectable, Logger, type OnModuleInit } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import { hydrateSettings, onSettingsChange } from "./runtimeSettings";

const KEY = "runtime";

/** Loads staff's switches at startup and writes every change back to the database. */
@Injectable()
export class RuntimeSettingsLoader implements OnModuleInit {
  private readonly logger = new Logger(RuntimeSettingsLoader.name);
  constructor(private prisma: PrismaClient) {}

  async onModuleInit(): Promise<void> {
    try {
      const row = await this.prisma.setting.findUnique({ where: { key: KEY } });
      if (row) hydrateSettings(row.value);
    } catch (err) {
      this.logger.error("Could not load runtime settings; using defaults", err as Error);
    }
    onSettingsChange((s) => {
      const value = s as unknown as object;
      this.prisma.setting
        .upsert({ where: { key: KEY }, create: { key: KEY, value }, update: { value } })
        .catch((err) => this.logger.error("Could not save runtime settings", err as Error));
    });
  }
}
