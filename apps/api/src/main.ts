import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { Logger } from "@nestjs/common";
import helmet from "helmet";
import { AppModule } from "./app.module.js";
import { AllExceptionsFilter } from "./common/filters/http-exception.filter.js";
import {
  isCorsOriginAllowed,
  parseCorsOrigins,
  requireJwtAccessSecret,
} from "./common/security-config.js";
import { resolveStorageConfig } from "./storage/storage.service.js";
import { resolveConversionConfig } from "./conversion/conversion.service.js";

async function bootstrap() {
  const logger = new Logger("Bootstrap");
  const app = await NestFactory.create(AppModule, {
    cors: {
      origin: (
        origin: string | undefined,
        callback: (error: Error | null, allow?: boolean) => void,
      ) => {
        try {
          callback(null, isCorsOriginAllowed(origin));
        } catch (error) {
          callback(error as Error, false);
        }
      },
      credentials: true,
    },
  });

  // ConfigModule has loaded .env by this point. Fail before listening when
  // required security configuration is absent or invalid.
  requireJwtAccessSecret(process.env.JWT_ACCESS_SECRET);
  parseCorsOrigins(process.env.CORS_ORIGINS);
  // Fail before listening on unsafe or partial storage/conversion config
  // (for example local disk in production without explicit opt-in).
  resolveStorageConfig(process.env);
  resolveConversionConfig(process.env);

  // Graceful shutdown: on SIGTERM/SIGINT Nest closes the HTTP server and
  // runs module destroy hooks, including the Prisma disconnect.
  app.enableShutdownHooks();

  // Security Headers
  app.use(helmet());

  // Global Exception Filter
  app.useGlobalFilters(new AllExceptionsFilter());

  // Base API path
  app.setGlobalPrefix("api/v1", {
    exclude: ["health"],
  });

  const port = Number(
    process.env.PORT || (process.env.VERCEL === "1" ? 80 : 3001),
  );
  await app.listen(port, "0.0.0.0");
  logger.log(`Chhapai API server running on port ${port}`);
}

bootstrap();
