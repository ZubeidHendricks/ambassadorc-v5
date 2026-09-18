import crypto from "crypto";
import prisma from "../lib/prisma";
import { decryptBankValue, getBankDetailsEncryptionKey } from "../lib/bank-crypto";
import { historicalPremiumMinorUnits } from "./historical-global-book";
import { HISTORICAL_REGISTER_OPERATION_LOCK_KEY } from "./register-promotion-lock";

const PAGE_SIZE = 200;
const PRODUCT_DESCRIPTION = "Imported product; no default rate configured. See source-specific premiums on records.";
// The current database column is VARCHAR(10). This is the unambiguous, storage-safe
// representation of HISTORICAL_UNVERIFIED until that existing column is enlarged.
export const HISTORICAL_UNVERIFIED_FOX_STATUS = "HIST_UNV";

const PRODUCTS = {
  LIFESAVER24: { name: "LifeSaver24", code: "REG-LS24", type: "SOS" },
  PSALIFESAVERLEGAL: { name: "PSA LIFESAVER LEGAL", code: "REG-PSALEGAL", type: "LEGAL" },
  LEGALNET: { name: "LEGALNET", code: "REG-LEGALNET", type: "LEGAL" },
  LIFESAVERLEGAL: { name: "LIFESAVER LEGAL", code: "REG-LSLEGAL", type: "LEGAL" },
} as const;

export type PromotionPreview = {
  sourceRows: number;
  alreadyImported: number;
  eligibleRows: number;
  clientsToCreate: number;
  productsToCreate: number;
  salesToCreate: number;
  policiesToCreate: number;
  reviewRows: number;
  skippedRows: number;
  warnings: string[];
  fingerprint: string;
};

export type PromotionCounts = {
  sourceRows: number;
  clientsCreated: number;
  productsCreated: number;
  salesCreated: number;
  policiesCreated: number;
  alreadyImported: number;
  skippedRows: number;
  reviewRows: number;
};

type ArchiveRow = {
  id: number;
  title: string | null;
  firstName: string | null;
  initials: string | null;
  surname: string | null;
  idNumber: string | null;
  cellNo: string | null;
  email: string | null;
  productType: string | null;
  salesAgent: string | null;
  deductionType: string | null;
  persalNumber: string | null;
  inceptionDateText: string | null;
  rawPayloadCiphertext: string;
  correctedSalesAgent?: string | null;
  identityType?: string | null;
  confirmedStatus?: string | null;
};

export type MappedPromotionRow = {
  sourceRowId: number;
  source: string;
  policyNumber: string;
  client: {
    idNumber: string;
    title: string | null;
    firstName: string;
    lastName: string;
    cellphone: string;
    email: string | null;
  };
  product: (typeof PRODUCTS)[keyof typeof PRODUCTS];
  capturedBy: string | null;
  collectionMethod: string | null;
  persalNumber: string | null;
  premiumAmount: string | null;
  inceptionDate: Date | null;
  review: boolean;
  verifiedRegisterStatus: string | null;
  /** Internal tie-breaker so a full source first name wins over initials. */
  clientNameQuality: number;
};

type Dependencies = {
  db: any;
  key: () => Buffer | null;
  decrypt: (ciphertext: string, key: Buffer) => string;
};

let dependencies: Dependencies = { db: prisma, key: getBankDetailsEncryptionKey, decrypt: decryptBankValue };

/** Test-only dependency seam; production callers must not configure this. */
export function setRegisterPromotionDependenciesForTests(overrides?: Partial<Dependencies>) {
  dependencies = overrides
    ? { ...dependencies, ...overrides }
    : { db: prisma, key: getBankDetailsEncryptionKey, decrypt: decryptBankValue };
}

function normalizedHeader(value: unknown) {
  const actual = sourceValue(value);
  return typeof actual === "string" ? actual.replace(/[^a-z0-9]/gi, "").toUpperCase() : "";
}

function sourceValue(value: unknown): unknown {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const item = value as { iso?: unknown; text?: unknown };
    return item.iso ?? item.text ?? value;
  }
  return value;
}

function effectiveValue(cell: any): unknown {
  if (cell?.dataType === "f") return cell.cachedValue ?? null;
  return cell?.cachedValue ?? cell?.value ?? null;
}

function sourceCell(payload: any, wanted: string): unknown {
  const columns = (Array.isArray(payload?.headers) ? payload.headers : [])
    .filter((header: any) => normalizedHeader(header?.value) === wanted)
    .map((header: any) => Number(header.column))
    .filter((column: number) => Number.isSafeInteger(column) && column > 0);
  if (columns.length !== 1) return null;
  const cell = (Array.isArray(payload?.cells) ? payload.cells : [])
    .find((candidate: any) => Number(candidate?.column) === columns[0]);
  return effectiveValue(cell);
}

function clean(value: unknown, max: number): string | null {
  const actual = sourceValue(value);
  if (actual === null || actual === undefined) return null;
  const result = String(actual).trim().replace(/[\u0000-\u001f]/g, "").slice(0, max);
  return result || null;
}

function normalizedId(value: unknown): string | null {
  const digits = clean(value, 100)?.replace(/\D/g, "") ?? "";
  return /^\d{13}$/.test(digits) ? digits : null;
}

function normalizedCell(value: unknown): string | null {
  let digits = clean(value, 100)?.replace(/\D/g, "") ?? "";
  if (/^27\d{9}$/.test(digits)) digits = `0${digits.slice(2)}`;
  // Excel commonly stores South African national mobile numbers numerically
  // and therefore drops the single trunk-prefix zero. Restore it only for the
  // well-defined nine-digit mobile ranges (6/7/8), never by generic padding.
  if (/^[678]\d{8}$/.test(digits)) digits = `0${digits}`;
  return /^0\d{9}$/.test(digits) ? digits : null;
}

function productFor(value: unknown): (typeof PRODUCTS)[keyof typeof PRODUCTS] | null {
  const key = normalizedHeader(value);
  return PRODUCTS[key as keyof typeof PRODUCTS] ?? null;
}

function exactMoney(value: unknown): string | null {
  const units = historicalPremiumMinorUnits(sourceValue(value));
  // Sale/Policy premiumAmount is DECIMAL(10,2).
  return units === null || units > 9_999_999_999n
    ? null
    : `${units / 100n}.${(units % 100n).toString().padStart(2, "0")}`;
}

/** Strict source date parsing. Ambiguous dates and impossible calendar dates are rejected. */
export function parseHistoricalInceptionDate(value: unknown): Date | null {
  const actual = sourceValue(value);
  if (actual instanceof Date && !Number.isNaN(actual.getTime())) {
    return new Date(Date.UTC(actual.getUTCFullYear(), actual.getUTCMonth(), actual.getUTCDate()));
  }
  if (typeof actual !== "string") return null;
  const text = actual.trim();
  let year: number, month: number, day: number;
  let match = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:T.*)?$/.exec(text);
  if (match) {
    year = Number(match[1]); month = Number(match[2]); day = Number(match[3]);
  } else {
    match = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(text);
    if (!match) return null;
    day = Number(match[1]); month = Number(match[2]); year = Number(match[3]);
  }
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1) return null;
  const result = new Date(Date.UTC(year, month - 1, day));
  return result.getUTCFullYear() === year && result.getUTCMonth() === month - 1 && result.getUTCDate() === day ? result : null;
}

/** Pure mapping used by both preview/commit and regression tests. */
export function mapHistoricalPromotionRow(row: Omit<ArchiveRow, "rawPayloadCiphertext">, payload: unknown): MappedPromotionRow | null {
  const idNumber = normalizedId(row.idNumber);
  const cellphone = normalizedCell(row.cellNo);
  const lastName = clean(row.surname, 100);
  const firstName = clean(row.firstName, 100) ?? clean(row.initials, 100);
  const product = productFor(row.productType ?? sourceCell(payload, "PRODUCTTYPE"));
  if (!idNumber || !cellphone || !lastName || !firstName || !product) return null;
  // PREMIUM is selected by exact normalized header, so GR PREMIUM can never be
  // mistaken for it. Formula cells use only their source cachedValue.
  const premiumAmount = exactMoney(sourceCell(payload, "PREMIUM"));
  const inceptionDate = parseHistoricalInceptionDate(
    sourceCell(payload, "INCEPTIONDATE") ?? row.inceptionDateText,
  );
  return {
    sourceRowId: Number(row.id),
    source: `HISTORICAL_REGISTER:${row.id}`,
    policyNumber: `REGISTER-${row.id}`,
    client: {
      idNumber,
      title: clean(row.title, 10),
      firstName,
      lastName,
      cellphone,
      email: clean(row.email, 255),
    },
    product,
    capturedBy: clean(row.correctedSalesAgent, 200) ?? clean(row.salesAgent, 200),
    collectionMethod: clean(row.deductionType, 20),
    persalNumber: clean(row.persalNumber, 40),
    premiumAmount,
    inceptionDate,
    review: premiumAmount === null || inceptionDate === null,
    verifiedRegisterStatus: clean(row.confirmedStatus, 20),
    clientNameQuality: clean(row.firstName, 100) ? 2 : 1,
  };
}

async function sourceFingerprint(db: any): Promise<{ sourceRows: number; fingerprint: string }> {
  const imports = await db.$queryRawUnsafe(
    `SELECT i."id",i."contentHash",i."dataRows",
       (SELECT COALESCE(string_agg(concat_ws(':',c."sourceRowId",c."salesAgent",c."identityType",c."confirmedStatus",c."note",c."updatedAt"),'|' ORDER BY c."sourceRowId"),'')
          FROM "historical_register_corrections" c) AS "correctionState"
       FROM "historical_register_imports" i ORDER BY i."id"`,
  );
  const countRows = await db.$queryRawUnsafe(
    `SELECT COUNT(*)::int AS count FROM "historical_register_rows" WHERE "rowKind"='DATA'`,
  );
  const sourceRows = Number(countRows[0]?.count ?? 0);
  const expected = imports.reduce((sum: number, item: any) => sum + Number(item.dataRows), 0);
  if (sourceRows !== expected) throw new Error("Historical archive row count does not match immutable import metadata.");
  const fingerprint = crypto.createHash("sha256")
    .update(JSON.stringify(imports.map((item: any) => [Number(item.id), String(item.contentHash), Number(item.dataRows), item.correctionState ?? ""])))
    .update(`:${sourceRows}:promotion-v1`)
    .digest("hex");
  return { sourceRows, fingerprint };
}

type SkipReasons = { identity: number; passport: number; contact: number; name: number; product: number };

function skipReason(row: ArchiveRow, payload: unknown): keyof SkipReasons | null {
  if (row.identityType === "PASSPORT") return "passport";
  if (!normalizedId(row.idNumber)) return "identity";
  if (!normalizedCell(row.cellNo)) return "contact";
  if (!clean(row.surname, 100) || !(clean(row.firstName, 100) ?? clean(row.initials, 100))) return "name";
  if (!productFor(row.productType ?? sourceCell(payload, "PRODUCTTYPE"))) return "product";
  return null;
}

async function readMappedRows(): Promise<{ rows: MappedPromotionRow[]; sourceRows: number; fingerprint: string; skippedRows: number; skipReasons: SkipReasons }> {
  const db = dependencies.db;
  const freshness = await sourceFingerprint(db);
  const key = dependencies.key();
  if (freshness.sourceRows && !key) throw new Error("Historical-register encrypted storage is not configured.");
  const rows: MappedPromotionRow[] = [];
  const skipReasons: SkipReasons = { identity: 0, passport: 0, contact: 0, name: 0, product: 0 };
  let cursor = 0;
  let scanned = 0;
  for (;;) {
    const page = await db.$queryRawUnsafe(
      `SELECT r."id",r."title",r."firstName",r."initials",r."surname",r."idNumber",r."cellNo",r."email",r."productType",
              r."salesAgent",r."deductionType",r."persalNumber",r."inceptionDateText",r."rawPayloadCiphertext",
              c."salesAgent" AS "correctedSalesAgent",c."identityType",c."confirmedStatus"
       FROM "historical_register_rows" r
       LEFT JOIN "historical_register_corrections" c ON c."sourceRowId"=r."id"
       WHERE r."rowKind"='DATA' AND r."id">$1 ORDER BY r."id" LIMIT ${PAGE_SIZE}`,
      cursor,
    );
    if (!page.length) break;
    for (const row of page) {
      cursor = Number(row.id);
      scanned++;
      let payload: unknown;
      try {
        payload = JSON.parse(dependencies.decrypt(String(row.rawPayloadCiphertext), key!));
      } catch {
        throw new Error("Historical archive contains unreadable encrypted row data.");
      }
      const mapped = mapHistoricalPromotionRow(row, payload);
      if (mapped) rows.push(mapped);
      else {
        const reason = skipReason(row, payload);
        if (reason) skipReasons[reason]++;
      }
    }
    if (page.length < PAGE_SIZE) break;
  }
  if (scanned !== freshness.sourceRows) throw new Error("Historical archive changed during the promotion scan; refresh the preview.");
  // Rows are source-id ordered. Choose the earliest highest-quality identity
  // record for each normalized ID and use it consistently without updating any
  // pre-existing native Client.
  const canonicalClients = new Map<string, MappedPromotionRow>();
  for (const row of rows) {
    const current = canonicalClients.get(row.client.idNumber);
    if (!current || row.clientNameQuality > current.clientNameQuality) canonicalClients.set(row.client.idNumber, row);
  }
  for (const row of rows) row.client = canonicalClients.get(row.client.idNumber)!.client;
  return { rows, ...freshness, skippedRows: freshness.sourceRows - rows.length, skipReasons };
}

async function existingState(db: any, rows: MappedPromotionRow[]) {
  const sources = rows.map((row) => row.source);
  const policyNumbers = rows.map((row) => row.policyNumber);
  const ids = [...new Set(rows.map((row) => row.client.idNumber))];
  const codes = [...new Set(rows.map((row) => row.product.code))];
  const [sales, policies, clients, products] = await Promise.all([
    db.sale.findMany({ where: { source: { in: sources } }, select: { source: true } }),
    db.policy.findMany({ where: { policyNumber: { in: policyNumbers } }, select: { policyNumber: true } }),
    ids.length ? db.$queryRawUnsafe(
      `SELECT "idNumber" FROM "clients"
       WHERE regexp_replace("idNumber", '[^0-9]', '', 'g')=ANY($1::text[])
       ORDER BY "id"`,
      ids,
    ) : [],
    db.product.findMany({ where: { code: { in: codes } }, select: { code: true } }),
  ]);
  return {
    sources: new Set(sales.map((item: any) => item.source)),
    policies: new Set(policies.map((item: any) => item.policyNumber)),
    clients: new Set(clients.map((item: any) => normalizedId(item.idNumber)).filter(Boolean)),
    products: new Set(products.map((item: any) => item.code)),
  };
}

export async function previewPromotion(): Promise<PromotionPreview> {
  const scan = await readMappedRows();
  const existing = await existingState(dependencies.db, scan.rows);
  const importable = scan.rows.filter((row) => !existing.sources.has(row.source) && !existing.policies.has(row.policyNumber));
  const alreadyImported = scan.rows.length - importable.length;
  const missingPremium = importable.filter((row) => row.premiumAmount === null).length;
  const missingDate = importable.filter((row) => row.inceptionDate === null).length;
  return {
    sourceRows: scan.sourceRows,
    alreadyImported,
    eligibleRows: scan.rows.length,
    clientsToCreate: new Set(importable.filter((row) => !existing.clients.has(row.client.idNumber)).map((row) => row.client.idNumber)).size,
    productsToCreate: new Set(importable.filter((row) => !existing.products.has(row.product.code)).map((row) => row.product.code)).size,
    salesToCreate: importable.length,
    policiesToCreate: importable.filter((row) => row.premiumAmount !== null && row.inceptionDate !== null).length,
    reviewRows: importable.filter((row) => row.review).length,
    skippedRows: scan.skippedRows,
    warnings: [
      "Imported records default to unverified NEW/PENDING; confirmed-cancelled duplicates stay CANCELLED. Importing does not activate collections, documents, leads, dialling, referrals, earnings, or commissions.",
      "Policy references beginning REGISTER- are internal archive references, not insurer-issued policy numbers.",
      "Products are inactive with a zero default rate because no agreed default rate is configured; source PREMIUM is retained per sale.",
      `Skipped source rows by first actionable reason: invalid/missing 13-digit ID ${scan.skipReasons.identity}; verified passport awaiting passport-aware client support ${scan.skipReasons.passport}; invalid/missing cellphone ${scan.skipReasons.contact}; missing first-name/initials or surname ${scan.skipReasons.name}; unrecognized product ${scan.skipReasons.product}.`,
      `Review sales without a policy: missing/invalid/out-of-range exact source PREMIUM ${missingPremium}; missing/invalid source inception date ${missingDate}. Reasons may overlap. A null sale premium means the source PREMIUM was not safely usable; no default was substituted.`,
    ],
    fingerprint: scan.fingerprint,
  };
}

export async function promoteRegisters(adminId: number, fingerprint?: string): Promise<PromotionCounts> {
  if (!Number.isSafeInteger(adminId) || adminId < 1) throw new Error("A valid importing administrator is required.");
  const owner = await dependencies.db.ambassador.findUnique({
    where: { id: adminId }, select: { id: true, role: true, isActive: true },
  });
  if (!owner?.isActive || owner.role !== "ADMIN") throw new Error("A valid active importing administrator is required.");
  const scan = await readMappedRows();
  if (fingerprint && fingerprint !== scan.fingerprint) {
    const error = new Error("The historical archive changed after preview. Refresh the preview before committing.") as Error & { statusCode: number };
    error.statusCode = 409;
    throw error;
  }
  const result: PromotionCounts = {
    sourceRows: scan.sourceRows, clientsCreated: 0, productsCreated: 0, salesCreated: 0,
    policiesCreated: 0, alreadyImported: 0, skippedRows: scan.skippedRows, reviewRows: 0,
  };
  for (let offset = 0; offset < scan.rows.length; offset += PAGE_SIZE) {
    const chunk = scan.rows.slice(offset, offset + PAGE_SIZE);
    const chunkResult = await dependencies.db.$transaction(async (tx: any) => {
      const counts = {
        clientsCreated: 0, productsCreated: 0, salesCreated: 0,
        policiesCreated: 0, alreadyImported: 0, reviewRows: 0,
      };
      await tx.$executeRawUnsafe(
        `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`,
        HISTORICAL_REGISTER_OPERATION_LOCK_KEY,
      );
      const currentOwner = await tx.ambassador.findUnique({
        where: { id: adminId }, select: { role: true, isActive: true },
      });
      if (!currentOwner?.isActive || currentOwner.role !== "ADMIN") {
        throw new Error("The importing administrator is no longer active or authorized.");
      }
      const fresh = await sourceFingerprint(tx);
      if (fresh.fingerprint !== scan.fingerprint) {
        const error = new Error("The historical archive changed during promotion. Refresh the preview.") as Error & { statusCode: number };
        error.statusCode = 409;
        throw error;
      }
      const state = await existingState(tx, chunk);
      const pending = chunk.filter((row) => !state.sources.has(row.source) && !state.policies.has(row.policyNumber));
      counts.alreadyImported = chunk.length - pending.length;
      if (!pending.length) {
        await tx.auditLog.create({
          data: {
            userId: String(adminId), action: "HISTORICAL_REGISTER_PROMOTION_CHUNK",
            entity: "HistoricalRegister", entityId: "aggregate",
            details: { sourceRows: chunk.length, ...counts }, ipAddress: null,
          },
        });
        return counts;
      }

      const uniqueClients = [...new Map(pending.map((row) => [row.client.idNumber, row.client])).values()];
      const newClients = uniqueClients.filter((client) => !state.clients.has(client.idNumber));
      if (newClients.length) {
        const created = await tx.client.createMany({ data: newClients, skipDuplicates: true });
        counts.clientsCreated += created.count;
      }
      const uniqueProducts = [...new Map(pending.map((row) => [row.product.code, row.product])).values()];
      const newProducts = uniqueProducts.filter((product) => !state.products.has(product.code));
      if (newProducts.length) {
        const created = await tx.product.createMany({
          data: newProducts.map((product) => ({
            ...product, premiumAmount: "0.00", description: PRODUCT_DESCRIPTION, isActive: false,
          })),
          skipDuplicates: true,
        });
        counts.productsCreated += created.count;
      }
      const [clients, products] = await Promise.all([
        tx.$queryRawUnsafe(
          `SELECT "id","idNumber" FROM "clients"
           WHERE regexp_replace("idNumber", '[^0-9]', '', 'g')=ANY($1::text[])
           ORDER BY "id"`,
          uniqueClients.map((item) => item.idNumber),
        ),
        tx.product.findMany({ where: { code: { in: uniqueProducts.map((item) => item.code) } }, select: { id: true, code: true } }),
      ]);
      const clientIds = new Map<string, number>();
      for (const item of clients) {
        const id = normalizedId(item.idNumber);
        if (id && !clientIds.has(id)) clientIds.set(id, item.id);
      }
      const productIds = new Map(products.map((item: any) => [item.code, item.id]));
      const saleData = pending.map((row) => {
        const clientId = clientIds.get(row.client.idNumber);
        const productId = productIds.get(row.product.code);
        if (!clientId || !productId) throw new Error("Promotion could not resolve its client or product.");
        return {
            clientId, productId, agentId: adminId,
            status: row.verifiedRegisterStatus === "CANCELLED" ? "CANCELLED" : "NEW",
            source: row.source,
            capturedBy: row.capturedBy, foxStatus: HISTORICAL_UNVERIFIED_FOX_STATUS,
            premiumAmount: row.premiumAmount, collectionMethod: row.collectionMethod,
            persalNumber: row.persalNumber,
        };
      });
      const salesCreated = await tx.sale.createMany({ data: saleData });
      counts.salesCreated += salesCreated.count;
      const sales = await tx.sale.findMany({
        where: { source: { in: pending.map((row) => row.source) } },
        select: { id: true, source: true },
      });
      const saleIds = new Map(sales.map((item: any) => [item.source, item.id]));
      const policyData = pending.flatMap((row) => {
        if (row.premiumAmount === null || row.inceptionDate === null) {
          counts.reviewRows++;
          return [];
        }
        const clientId = clientIds.get(row.client.idNumber);
        const productId = productIds.get(row.product.code);
        const saleId = saleIds.get(row.source);
        if (!clientId || !productId || !saleId) throw new Error("Promotion could not resolve its policy relations.");
        return [{
          clientId, productId, saleId, policyNumber: row.policyNumber,
          status: row.verifiedRegisterStatus === "CANCELLED" ? "CANCELLED" : "PENDING",
          premiumAmount: row.premiumAmount, startDate: row.inceptionDate,
          endDate: row.verifiedRegisterStatus === "CANCELLED" ? new Date() : null,
        }];
      });
      if (policyData.length) {
        // Do not suppress a late native policy-number collision: rolling back
        // this chunk is safer than retaining a historical sale whose policy was
        // silently skipped. A retry will observe and skip that native record.
        const policiesCreated = await tx.policy.createMany({ data: policyData });
        counts.policiesCreated += policiesCreated.count;
      }
      await tx.auditLog.create({
        data: {
          userId: String(adminId), action: "HISTORICAL_REGISTER_PROMOTION_CHUNK",
          entity: "HistoricalRegister", entityId: "aggregate",
          details: { sourceRows: chunk.length, ...counts }, ipAddress: null,
        },
      });
      return counts;
    }, { maxWait: 15_000, timeout: 120_000 });
    result.clientsCreated += chunkResult.clientsCreated;
    result.productsCreated += chunkResult.productsCreated;
    result.salesCreated += chunkResult.salesCreated;
    result.policiesCreated += chunkResult.policiesCreated;
    result.alreadyImported += chunkResult.alreadyImported;
    result.reviewRows += chunkResult.reviewRows;
  }
  return result;
}

export async function promotionStatus() {
  const db = dependencies.db;
  const [source, sales, policies, clients, products] = await Promise.all([
    db.$queryRawUnsafe(`SELECT COUNT(*)::int AS count FROM "historical_register_rows" WHERE "rowKind"='DATA'`),
    db.sale.count({ where: { source: { startsWith: "HISTORICAL_REGISTER:" } } }),
    db.policy.count({ where: { policyNumber: { startsWith: "REGISTER-" }, sale: { source: { startsWith: "HISTORICAL_REGISTER:" } } } }),
    db.$queryRawUnsafe(`SELECT COUNT(DISTINCT "clientId")::int AS count FROM "sales" WHERE "source" LIKE 'HISTORICAL_REGISTER:%'`),
    db.product.count({ where: { code: { in: Object.values(PRODUCTS).map((item) => item.code) } } }),
  ]);
  return {
    sourceRows: Number(source[0]?.count ?? 0), importedSales: sales, importedPolicies: policies,
    clients: Number(clients[0]?.count ?? 0), products, legacyDisabled: true,
  };
}