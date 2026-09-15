/**
 * Provision (or re-provision) an administrator by mobile number.
 *
 * POST /api/auth/setup-admin is a one-shot bootstrap: it refuses as soon as
 * any ambassador row exists, so it cannot be used to add or repair an admin on
 * a database that already has accounts. This script is the supported path for
 * that case, and is idempotent — re-running it resets the password and
 * re-asserts the ADMIN role rather than creating a second account.
 *
 * Credentials are read from the environment so they never land in the
 * repository, in shell history, or in a log line:
 *
 *   ADMIN_MOBILE=0800000000 ADMIN_PASSWORD='...' npx tsx scripts/provision-admin.ts
 */
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

const prisma = new PrismaClient();

// Matches the cost factor used by the setup-admin bootstrap route, so an
// account provisioned here is indistinguishable from a bootstrapped one.
const BCRYPT_COST = 12;

async function main() {
  const mobileNo = (process.env.ADMIN_MOBILE || "").trim();
  const password = process.env.ADMIN_PASSWORD || "";
  const firstName = (process.env.ADMIN_FIRST_NAME || "System").trim();
  const lastName = (process.env.ADMIN_LAST_NAME || "Administrator").trim();
  const email = (process.env.ADMIN_EMAIL || "").trim() || null;

  if (!/^0\d{9}$/.test(mobileNo)) {
    throw new Error("ADMIN_MOBILE must be 10 digits starting with 0 (SA format).");
  }
  if (password.length < 8) {
    throw new Error("ADMIN_PASSWORD must be at least 8 characters.");
  }

  const passwordHash = await bcrypt.hash(password, BCRYPT_COST);
  const admin = await prisma.ambassador.upsert({
    where: { mobileNo },
    update: { passwordHash, role: "ADMIN", isActive: true },
    create: {
      firstName,
      lastName,
      mobileNo,
      passwordHash,
      email,
      province: "GAUTENG",
      department: "Administration",
      acceptTerms: true,
      isActive: true,
      role: "ADMIN",
    },
    select: { id: true, mobileNo: true, role: true, isActive: true, createdAt: true, updatedAt: true },
  });

  const created = admin.createdAt.getTime() === admin.updatedAt.getTime();
  console.log(`${created ? "Created" : "Updated"} administrator`, admin);
}

main()
  .catch((error) => {
    console.error("Admin provisioning failed:", (error as Error).message);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
