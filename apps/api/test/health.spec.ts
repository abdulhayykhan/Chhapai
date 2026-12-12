import { describe, it, expect, vi } from "vitest";
import { ErrorCode } from "@chhapai/shared";
import { HealthController } from "../src/health/health.controller.js";

describe("HealthController", () => {
  it("returns ok when the database responds", async () => {
    const prisma = {
      $queryRaw: vi.fn().mockResolvedValue([{ "?column?": 1 }]),
    };
    const controller = new HealthController(prisma as any);
    const result = await controller.check();
    expect(result.status).toBe("ok");
    expect(result.db).toBe("ok");
  });

  it("returns 503 when the database is down", async () => {
    const prisma = {
      $queryRaw: vi.fn().mockRejectedValue(new Error("connection refused")),
    };
    const controller = new HealthController(prisma as any);
    const err: any = await controller.check().catch((e) => e);
    expect(err.code).toBe(ErrorCode.SERVICE_UNAVAILABLE);
    expect(err.getStatus()).toBe(503);
  });
});
