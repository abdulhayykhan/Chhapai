import crypto from "crypto";
import fs from "fs";
import path from "path";

export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
}

const MIN_JWT_ACCESS_SECRET_LENGTH = 32;
const SECRET_FILE_NAME = "jwt-access-secret.enc";

export function requireDatabaseUrl(env: NodeJS.ProcessEnv): string {
  const databaseUrl = env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new Error(
      "DATABASE_URL is required to start the embedded API. Set it in the environment before launching Chhapai.",
    );
  }
  if (
    !databaseUrl.startsWith("postgresql://") &&
    !databaseUrl.startsWith("postgres://")
  ) {
    throw new Error(
      "DATABASE_URL must be a PostgreSQL connection string. The embedded API was not started.",
    );
  }
  return databaseUrl;
}

function validateJwtAccessSecret(secret: string, source: string): string {
  const normalized = secret.trim();
  if (normalized.length < MIN_JWT_ACCESS_SECRET_LENGTH) {
    throw new Error(
      `${source} is too weak. JWT_ACCESS_SECRET must contain at least 32 characters.`,
    );
  }
  const lower = normalized.toLowerCase();
  if (
    ["replace", "change-me", "change_me", "example", "placeholder"].some(
      (marker) => lower.includes(marker),
    )
  ) {
    throw new Error(
      `${source} still contains a placeholder value. Set a unique random JWT_ACCESS_SECRET.`,
    );
  }
  return normalized;
}

/**
 * Resolution order:
 * 1. An explicit JWT_ACCESS_SECRET from the environment.
 * 2. A per-install random secret encrypted with Electron safeStorage
 *    (Windows DPAPI on the shop PC) in the app userData directory.
 *
 * There is deliberately no known or default fallback. If neither source is
 * available, the embedded API must not start.
 */
export function resolveJwtAccessSecret(options: {
  env: NodeJS.ProcessEnv;
  userDataDir: string;
  safeStorage: SafeStorageLike;
}): string {
  const fromEnv = options.env.JWT_ACCESS_SECRET;
  if (fromEnv !== undefined) {
    return validateJwtAccessSecret(fromEnv, "JWT_ACCESS_SECRET");
  }

  if (!options.safeStorage.isEncryptionAvailable()) {
    throw new Error(
      "JWT_ACCESS_SECRET is required because secure per-install secret storage is unavailable on this device.",
    );
  }

  fs.mkdirSync(options.userDataDir, { recursive: true });
  const secretPath = path.join(options.userDataDir, SECRET_FILE_NAME);

  if (fs.existsSync(secretPath)) {
    let decrypted: string;
    try {
      decrypted = options.safeStorage.decryptString(
        fs.readFileSync(secretPath),
      );
    } catch {
      throw new Error(
        "The stored per-install JWT secret could not be decrypted. Set JWT_ACCESS_SECRET explicitly or remove the corrupted secret file from the app data directory.",
      );
    }
    return validateJwtAccessSecret(decrypted, "Stored JWT secret");
  }

  const generated = crypto.randomBytes(48).toString("base64url");
  const encrypted = options.safeStorage.encryptString(generated);
  const tempPath = `${secretPath}.tmp`;
  fs.writeFileSync(tempPath, encrypted, { mode: 0o600 });
  fs.renameSync(tempPath, secretPath);
  return generated;
}
