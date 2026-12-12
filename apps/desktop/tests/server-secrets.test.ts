import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, describe, expect, it } from "vitest";
import {
  requireDatabaseUrl,
  resolveJwtAccessSecret,
} from "../src/main/serverSecrets";

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chhapai-secrets-"));
  tempDirs.push(dir);
  return dir;
}

const fakeSafeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (value: string) =>
    Buffer.from(value.split("").reverse().join(""), "utf8"),
  decryptString: (value: Buffer) =>
    value.toString("utf8").split("").reverse().join(""),
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("embedded API secret configuration", () => {
  it("requires DATABASE_URL from the environment", () => {
    expect(() => requireDatabaseUrl({})).toThrow("DATABASE_URL is required");
    expect(() =>
      requireDatabaseUrl({ DATABASE_URL: "https://example.com" }),
    ).toThrow("PostgreSQL connection string");
    expect(
      requireDatabaseUrl({
        DATABASE_URL: "postgresql://localhost:5432/chhapai",
      }),
    ).toContain("postgresql://");
  });

  it("rejects a weak explicit JWT secret instead of falling back", () => {
    expect(() =>
      resolveJwtAccessSecret({
        env: { JWT_ACCESS_SECRET: "weak" },
        userDataDir: tempDir(),
        safeStorage: fakeSafeStorage,
      }),
    ).toThrow("too weak");
  });

  it("generates and persists a per-install encrypted JWT secret", () => {
    const dir = tempDir();
    const first = resolveJwtAccessSecret({
      env: {},
      userDataDir: dir,
      safeStorage: fakeSafeStorage,
    });
    const second = resolveJwtAccessSecret({
      env: {},
      userDataDir: dir,
      safeStorage: fakeSafeStorage,
    });

    expect(first.length).toBeGreaterThanOrEqual(32);
    expect(second).toBe(first);
    const stored = fs.readFileSync(path.join(dir, "jwt-access-secret.enc"));
    expect(stored.toString("utf8")).not.toContain(first);
  });

  it("fails clearly when secure storage is unavailable and no env secret exists", () => {
    expect(() =>
      resolveJwtAccessSecret({
        env: {},
        userDataDir: tempDir(),
        safeStorage: { ...fakeSafeStorage, isEncryptionAvailable: () => false },
      }),
    ).toThrow("JWT_ACCESS_SECRET is required");
  });
});
