import { describe, expect, it } from "vitest";
import { HttpException, HttpStatus } from "@nestjs/common";
import { AuthService } from "../src/auth/auth.service.js";
import { JwtAuthGuard } from "../src/auth/jwt-auth.guard.js";
import { AdminGateway } from "../src/realtime/admin.gateway.js";
import { AuthController } from "../src/auth/auth.controller.js";
import { PublicController } from "../src/public/public.controller.js";
import { AllExceptionsFilter } from "../src/common/filters/http-exception.filter.js";
import {
  MAX_UPLOAD_BYTES,
  UPLOAD_LIMITS,
  isCorsOriginAllowed,
  parseCorsOrigins,
  requireJwtAccessSecret,
  THROTTLER_OPTIONS,
} from "../src/common/security-config.js";
import { validateSeedConfig } from "../prisma/seed-config.js";

const strongSecret = "s".repeat(48);
const configWith = (value: string | undefined) => ({
  get: (key: string) => (key === "JWT_ACCESS_SECRET" ? value : undefined),
});

describe("P0 security configuration", () => {
  it("requires a strong JWT access secret with no fallback", () => {
    expect(() => requireJwtAccessSecret(undefined)).toThrow(
      "JWT_ACCESS_SECRET is required",
    );
    expect(() => requireJwtAccessSecret("too-short")).toThrow("too weak");
    expect(() =>
      requireJwtAccessSecret("REPLACE_WITH_A_LONG_RANDOM_VALUE_123456"),
    ).toThrow("placeholder");
    expect(requireJwtAccessSecret(strongSecret)).toBe(strongSecret);

    expect(
      () => new AuthService({} as any, {} as any, configWith(undefined) as any),
    ).toThrow("JWT_ACCESS_SECRET is required");
    expect(
      () => new JwtAuthGuard({} as any, configWith("weak") as any),
    ).toThrow("too weak");
    expect(
      () => new AdminGateway({} as any, configWith(undefined) as any),
    ).toThrow("JWT_ACCESS_SECRET is required");
  });

  it("uses an explicit CORS allowlist and rejects wildcard origins", () => {
    expect(parseCorsOrigins(undefined)).toContain(
      "https://chhapai-web.vercel.app",
    );
    expect(
      parseCorsOrigins("https://shop.example.com/, http://localhost:3000"),
    ).toEqual(["https://shop.example.com", "http://localhost:3000"]);
    expect(() => parseCorsOrigins("*")).toThrow("wildcard");
    expect(() => parseCorsOrigins("https://shop.example.com/path")).toThrow(
      "without paths",
    );
    expect(isCorsOriginAllowed("https://evil.example.com")).toBe(false);
    expect(isCorsOriginAllowed(undefined)).toBe(true);
  });

  it("requires explicit strong seed credentials", () => {
    const strongPassword = `Aa1!${"x".repeat(16)}`;
    expect(() => validateSeedConfig({})).toThrow("DATABASE_URL is required");
    expect(() =>
      validateSeedConfig({
        DATABASE_URL: "postgresql://localhost:5432/chhapai",
      }),
    ).toThrow("SEED_ADMIN_EMAIL is required");
    expect(() =>
      validateSeedConfig({
        DATABASE_URL: "postgresql://localhost:5432/chhapai",
        SEED_ADMIN_EMAIL: "owner@shop.pk",
        SEED_ADMIN_PASSWORD: "weak",
      }),
    ).toThrow("too weak");
    expect(
      validateSeedConfig({
        DATABASE_URL: "postgresql://localhost:5432/chhapai",
        SEED_ADMIN_EMAIL: " Owner@Shop.pk ",
        SEED_ADMIN_PASSWORD: strongPassword,
      }).adminEmail,
    ).toBe("owner@shop.pk");
  });

  it("caps uploads at 50 MB and maps Multer rejection to FILE_TOO_LARGE", () => {
    expect(MAX_UPLOAD_BYTES).toBe(50 * 1024 * 1024);
    expect(UPLOAD_LIMITS).toEqual({ fileSize: MAX_UPLOAD_BYTES, files: 1 });

    let status = 0;
    let payload: any;
    const response = {
      status: (value: number) => {
        status = value;
        return response;
      },
      json: (value: unknown) => {
        payload = value;
        return response;
      },
    };
    const host = {
      switchToHttp: () => ({ getResponse: () => response }),
    } as any;
    new AllExceptionsFilter().catch(
      new HttpException("Payload Too Large", HttpStatus.PAYLOAD_TOO_LARGE),
      host,
    );
    expect(status).toBe(413);
    expect(payload.error.code).toBe("FILE_TOO_LARGE");
  });

  it("applies restrictive throttles only as default overrides on their routes", () => {
    const limitFor = (handler: Function, name = "default") =>
      Reflect.getMetadata(`THROTTLER:LIMIT${name}`, handler);

    expect(limitFor(AuthController.prototype.login)).toBe(5);
    expect(limitFor(PublicController.prototype.uploadFile)).toBe(10);
    expect(limitFor(PublicController.prototype.createJob)).toBe(20);
    expect(limitFor(PublicController.prototype.getJob)).toBeUndefined();
    expect(
      limitFor(PublicController.prototype.uploadFile, "uploads"),
    ).toBeUndefined();
    expect(
      limitFor(PublicController.prototype.createJob, "jobs"),
    ).toBeUndefined();
    expect(limitFor(AuthController.prototype.login, "login")).toBeUndefined();

    expect(THROTTLER_OPTIONS).toEqual([
      { name: "default", ttl: 60000, limit: 100 },
    ]);
  });

  it("refuses to seed in production without explicit confirmation", () => {
    const strongPassword = `Aa1!${"x".repeat(16)}`;
    const base = {
      DATABASE_URL: "postgresql://user:pass@localhost:5432/chhapai",
      SEED_ADMIN_EMAIL: "owner@shop.pk",
      SEED_ADMIN_PASSWORD: strongPassword,
    };
    expect(() =>
      validateSeedConfig({ ...base, NODE_ENV: "production" }),
    ).toThrow("SEED_ALLOW_PRODUCTION");
    expect(
      validateSeedConfig({
        ...base,
        NODE_ENV: "production",
        SEED_ALLOW_PRODUCTION: "true",
      }).adminEmail,
    ).toBe("owner@shop.pk");
  });
});
