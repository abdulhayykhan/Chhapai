export interface SeedConfig {
  databaseUrl: string;
  shopSlug: string;
  shopName: string;
  adminEmail: string;
  adminPassword: string;
}

const PLACEHOLDER_MARKERS = [
  "replace",
  "change-me",
  "change_me",
  "example",
  "placeholder",
];

function containsPlaceholder(value: string): boolean {
  const normalized = value.toLowerCase();
  return PLACEHOLDER_MARKERS.some((marker) => normalized.includes(marker));
}

export function validateSeedConfig(
  env: NodeJS.ProcessEnv = process.env,
): SeedConfig {
  // Provisioning is explicit and operator-run only. In production it also
  // requires an explicit confirmation flag so a stray seed run cannot
  // create accounts on a live database.
  if (
    env.NODE_ENV?.trim() === "production" &&
    env.SEED_ALLOW_PRODUCTION?.trim().toLowerCase() !== "true"
  ) {
    throw new Error(
      "Refusing to seed with NODE_ENV=production. Set " +
        "SEED_ALLOW_PRODUCTION=true only for an intentional first-time " +
        "provisioning run.",
    );
  }

  const databaseUrl = env.DATABASE_URL?.trim();
  if (!databaseUrl || containsPlaceholder(databaseUrl)) {
    throw new Error(
      "DATABASE_URL is required before seeding. Set a real PostgreSQL connection string.",
    );
  }
  if (
    !databaseUrl.startsWith("postgresql://") &&
    !databaseUrl.startsWith("postgres://")
  ) {
    throw new Error("DATABASE_URL must be a PostgreSQL connection string.");
  }

  const adminEmail = env.SEED_ADMIN_EMAIL?.trim().toLowerCase();
  if (!adminEmail || containsPlaceholder(adminEmail)) {
    throw new Error(
      "SEED_ADMIN_EMAIL is required before seeding. Set the shop owner email explicitly.",
    );
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(adminEmail)) {
    throw new Error("SEED_ADMIN_EMAIL must be a valid email address.");
  }

  const adminPassword = env.SEED_ADMIN_PASSWORD;
  if (!adminPassword || containsPlaceholder(adminPassword)) {
    throw new Error(
      "SEED_ADMIN_PASSWORD is required before seeding. Set a unique strong password explicitly.",
    );
  }
  const strongEnough =
    adminPassword.length >= 16 &&
    /[a-z]/.test(adminPassword) &&
    /[A-Z]/.test(adminPassword) &&
    /[0-9]/.test(adminPassword) &&
    /[^A-Za-z0-9]/.test(adminPassword);
  if (!strongEnough) {
    throw new Error(
      "SEED_ADMIN_PASSWORD is too weak. Use at least 16 characters with upper and lower case letters, a number, and a symbol.",
    );
  }

  return {
    databaseUrl,
    shopSlug: env.SEED_SHOP_SLUG?.trim() || "main-branch",
    shopName: env.SEED_SHOP_NAME?.trim() || "Chhapai Main Branch",
    adminEmail,
    adminPassword,
  };
}
