import { Controller, Get, HttpStatus } from "@nestjs/common";
import { ErrorCode } from "@chhapai/shared";
import { PrismaService } from "../prisma/prisma.service.js";
import { AppException } from "../common/exceptions/app.exception.js";

@Controller("health")
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async check() {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch {
      // Load balancers and uptime checks must see a failure status when
      // the database is unreachable, not a 200 with a degraded body.
      throw new AppException(
        ErrorCode.SERVICE_UNAVAILABLE,
        "Database is unavailable",
        HttpStatus.SERVICE_UNAVAILABLE,
        { db: "disconnected" },
      );
    }

    return {
      status: "ok",
      db: "ok",
      version: "1.0.0",
      timestamp: new Date().toISOString(),
    };
  }
}
