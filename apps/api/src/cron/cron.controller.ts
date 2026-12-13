import {
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
} from "@nestjs/common";
import { createHash, timingSafeEqual } from "crypto";
import { ErrorCode } from "@chhapai/shared";
import { AppException } from "../common/exceptions/app.exception.js";
import { CronService } from "./cron.service.js";

export const MIN_CRON_SECRET_LENGTH = 32;

function sha256(value: string): Buffer {
  // Hashing first gives timingSafeEqual equal-length inputs without
  // revealing the configured secret length through comparison timing.
  return createHash("sha256").update(value).digest();
}

export function isValidCronAuthorization(
  authorization: string | undefined,
  configuredSecret: string | undefined,
): boolean {
  const secret = configuredSecret?.trim();
  if (!secret || secret.length < MIN_CRON_SECRET_LENGTH) return false;
  if (!authorization?.startsWith("Bearer ")) return false;
  const presented = authorization.slice("Bearer ".length).trim();
  if (!presented) return false;
  return timingSafeEqual(sha256(presented), sha256(secret));
}

@Controller("internal")
export class CronController {
  constructor(private readonly cronService: CronService) {}

  private assertAuthorized(authorization: string | undefined) {
    if (!isValidCronAuthorization(authorization, process.env.CRON_SECRET)) {
      throw new AppException(
        ErrorCode.UNAUTHORIZED,
        "Unauthorized",
        HttpStatus.UNAUTHORIZED,
      );
    }
  }

  @Get("maintenance")
  async runMaintenanceFromSchedule(
    @Headers("authorization") authorization: string | undefined,
  ) {
    this.assertAuthorized(authorization);
    return this.cronService.runMaintenanceNow();
  }

  @Post("maintenance")
  @HttpCode(HttpStatus.OK)
  async runMaintenanceManually(
    @Headers("authorization") authorization: string | undefined,
  ) {
    this.assertAuthorized(authorization);
    return this.cronService.runMaintenanceNow();
  }
}
