import { PrismaClient, UserRole } from "@prisma/client";
import * as argon2 from "argon2";
import * as dotenv from "dotenv";
import { validateSeedConfig } from "./seed-config.js";

dotenv.config();

async function main() {
  const { shopSlug, shopName, adminEmail, adminPassword } =
    validateSeedConfig();
  const prisma = new PrismaClient();

  try {
    console.log(`[Seed] Checking shop: ${shopSlug}...`);

    let shop = await prisma.shop.findUnique({
      where: { slug: shopSlug },
    });

    if (!shop) {
      shop = await prisma.shop.create({
        data: {
          slug: shopSlug,
          name: shopName,
          nameUrdu: "چھپائی مین برانچ",
          isOpen: true,
          autoPrint: true,
          rateBwSingle: 5.0,
          rateBwDouble: 4.0,
          rateColorSingle: 30.0,
          rateColorDouble: 25.0,
          paperSizeMultiplierA3: 2.0,
          paperSizeMultiplierLegal: 1.5,
          maxFileMb: 25,
          maxPages: 200,
          retentionMinutes: 60,
          pendingExpiryHours: 24,
        },
      });
      console.log(`[Seed] Created shop: ${shop.name} (${shop.id})`);
    } else {
      console.log(`[Seed] Shop already exists: ${shop.name} (${shop.id})`);
    }

    console.log(`[Seed] Checking admin user: ${adminEmail}...`);

    let admin = await prisma.adminUser.findUnique({
      where: { email: adminEmail },
    });

    if (!admin) {
      const passwordHash = await argon2.hash(adminPassword);
      admin = await prisma.adminUser.create({
        data: {
          shopId: shop.id,
          email: adminEmail,
          name: "Shop Owner",
          passwordHash,
          role: UserRole.OWNER,
          isActive: true,
        },
      });
      console.log(`[Seed] Created owner admin: ${admin.email} (${admin.id})`);
    } else {
      if (admin.shopId !== shop.id) {
        throw new Error(
          "[Seed] SEED_ADMIN_EMAIL already belongs to a different shop. " +
            "Refusing to reassign it. Use a different email or fix the " +
            "existing user manually.",
        );
      }
      console.log(
        `[Seed] Admin user already exists: ${admin.email} (${admin.id})`,
      );
    }

    console.log("[Seed] Seeding completed successfully.");
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error("[Seed] Error during seeding:", e);
  process.exit(1);
});
