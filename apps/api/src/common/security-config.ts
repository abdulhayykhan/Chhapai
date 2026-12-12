export const MIN_JWT_ACCESS_SECRET_LENGTH = 32;
export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

export const DEFAULT_CORS_ORIGINS = [
  "https://chhapai-web.vercel.app",
  "http://localhost:3000",
  "http://localhost:5173",
] as const;

const PLACEHOLDER_MARKERS = [
  "replace",
  "change-me",
  "change_me",
  "example",
  "placeholder",
  "default-",
  "default_",
];

export function requireJwtAccessSecret(value: string | undefined): string {
  const secret = value?.trim();
  if (!secret) {
    throw new Error(
      "JWT_ACCESS_SECRET is required. Set a random secret of at least 32 characters.",
    );
  }
  if (secret.length < MIN_JWT_ACCESS_SECRET_LENGTH) {
    throw new Error(
      "JWT_ACCESS_SECRET is too weak. Set a random secret of at least 32 characters.",
    );
  }
  const normalized = secret.toLowerCase();
  if (PLACEHOLDER_MARKERS.some((marker) => normalized.includes(marker))) {
    throw new Error(
      "JWT_ACCESS_SECRET still contains a placeholder value. Set a unique random secret.",
    );
  }
  return secret;
}

export function parseCorsOrigins(value: string | undefined): string[] {
  if (value === undefined) {
    return [...DEFAULT_CORS_ORIGINS];
  }

  const origins = value
    .split(",")
    .map((origin) => origin.trim().replace(/\/+$/, ""))
    .filter(Boolean);

  if (origins.length === 0) {
    throw new Error(
      "CORS_ORIGINS must contain at least one explicit http or https origin.",
    );
  }
  if (origins.includes("*")) {
    throw new Error(
      "CORS_ORIGINS must not contain the wildcard origin. List explicit origins instead.",
    );
  }

  const validated = origins.map((origin) => {
    let url: URL;
    try {
      url = new URL(origin);
    } catch {
      throw new Error(`CORS_ORIGINS contains an invalid origin: ${origin}`);
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new Error(`CORS_ORIGINS contains a non-http origin: ${origin}`);
    }
    if (url.origin !== origin) {
      throw new Error(
        `CORS_ORIGINS entries must be origins without paths: ${origin}`,
      );
    }
    return url.origin;
  });

  return [...new Set(validated)];
}

export function isCorsOriginAllowed(
  origin: string | undefined,
  configuredOrigins: string | undefined = process.env.CORS_ORIGINS,
): boolean {
  if (!origin) {
    return true;
  }
  return parseCorsOrigins(configuredOrigins).includes(
    origin.replace(/\/+$/, ""),
  );
}

export const UPLOAD_LIMITS = {
  fileSize: MAX_UPLOAD_BYTES,
  files: 1,
} as const;

export const THROTTLER_OPTIONS = [
  {
    name: "default",
    ttl: 60000,
    limit: 100,
  },
] as const;
