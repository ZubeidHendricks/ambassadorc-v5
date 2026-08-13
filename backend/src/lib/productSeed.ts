import prisma from "./prisma";

// ─── Product seeding (explicit only — never at request time) ────────────────

export const SYNC_TYPE_MAP: Record<string, string> = {
  "Life Saver Legal": "LEGAL",
  LegalNet: "LEGAL",
  "Life Saver 24": "LIFE_COVER",
  "Five-In-One": "FIVE_IN_ONE",
};

export const SYNC_PREMIUM_MAP: Record<string, number> = {
  "Life Saver Legal": 129,
  LegalNet: 129,
  "Life Saver 24": 199,
  "Five-In-One": 199,
};

// Built-in defaults used when no FoxPro sync data is available.
export const DEFAULT_PRODUCTS: { name: string; type: string; premiumAmount: number }[] = [
  { name: "Life Saver 24", type: "LIFE_COVER", premiumAmount: 199 },
  { name: "Life Saver Legal", type: "LEGAL", premiumAmount: 129 },
  { name: "LegalNet", type: "LEGAL", premiumAmount: 129 },
  { name: "Five-In-One", type: "FIVE_IN_ONE", premiumAmount: 199 },
];

export function slugifyProductCode(str: string): string {
  return str
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

/**
 * Explicit product seeding — invoked by an admin action (POST /api/products/seed-defaults)
 * or the seed script, never implicitly at request time. Prefers distinct product
 * names from FoxPro sync data when present; otherwise uses the built-in defaults.
 * Idempotent: existing products (matched by code) are left untouched.
 */
export async function seedDefaultProducts(): Promise<{ seeded: number; source: "sync" | "defaults" }> {
  let syncRows: { name: string }[] = [];
  try {
    syncRows = await prisma.$queryRawUnsafe<{ name: string }[]>(
      `SELECT DISTINCT "ProductName" as name FROM sync_sales_data
       WHERE "ProductName" IS NOT NULL AND "ProductName" != ''
       ORDER BY name`
    );
  } catch {
    // sync_sales_data table does not exist (FoxPro ETL not run) — use defaults
  }

  const source: "sync" | "defaults" = syncRows.length > 0 ? "sync" : "defaults";
  const candidates =
    syncRows.length > 0
      ? syncRows.map((r) => ({
          name: r.name,
          type: SYNC_TYPE_MAP[r.name] ?? "LEGAL",
          premiumAmount: SYNC_PREMIUM_MAP[r.name] ?? 129,
        }))
      : DEFAULT_PRODUCTS;

  let seeded = 0;
  for (const c of candidates) {
    const code = slugifyProductCode(c.name);
    await prisma.product.upsert({
      where: { code },
      create: {
        name: c.name,
        code,
        type: c.type as any,
        premiumAmount: c.premiumAmount,
        description: null,
      },
      update: {},
    });
    seeded++;
  }
  return { seeded, source };
}
