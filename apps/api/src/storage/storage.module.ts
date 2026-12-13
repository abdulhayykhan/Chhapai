import { Global, Logger, Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  createStorageService,
  resolveStorageConfig,
} from "./storage.service.js";

const STORAGE_ENV_KEYS = [
  "NODE_ENV",
  "CHHAPAI_STORAGE_DRIVER",
  "STORAGE_DRIVER",
  "STORAGE_PATH",
  "ALLOW_LOCAL_STORAGE_IN_PRODUCTION",
  "SUPABASE_URL",
  "SUPABASE_SERVICE_ROLE_KEY",
  "SUPABASE_STORAGE_BUCKET",
  "SUPABASE_STAGING_BUCKET",
] as const;

@Global()
@Module({
  providers: [
    {
      provide: "STORAGE_SERVICE",
      useFactory: (config: ConfigService) => {
        const env: Record<string, string | undefined> = {};
        for (const key of STORAGE_ENV_KEYS) {
          env[key] = config.get<string>(key) ?? process.env[key];
        }
        // Throws with a clear message on unsafe or partial configuration,
        // so the API fails at startup instead of losing customer files.
        const resolved = resolveStorageConfig(env);
        new Logger("StorageModule").log(
          `Storage driver: ${resolved.driver}` +
            (resolved.driver === "supabase"
              ? ` (private buckets: ${resolved.bucket}, ${resolved.stagingBucket})`
              : ""),
        );
        return createStorageService(env);
      },
      inject: [ConfigService],
    },
  ],
  exports: ["STORAGE_SERVICE"],
})
export class StorageModule {}
