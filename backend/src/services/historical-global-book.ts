import prisma from "../lib/prisma";
import { decryptBankValue, getBankDetailsEncryptionKey } from "../lib/bank-crypto";

const BATCH_SIZE = 500;
const MAX_BATCHES = 2_000;
const REPORT_TIMEOUT_MS = 90_000;

export interface HistoricalGlobalBookReport {
  source: "historical-registers";
  year: number;
  month: number | null;
  months: Array<{ key: string; label: string }>;
  imports: Array<{ id: number; registerType: string; sourceName: string; dataRows: number }>;
  dataRows: number;
  monthly: Array<{ month: string; recordedRows: number; blankRows: number; missingColumnRows: number }>;
  statusRows: Array<{ collectionMethod: string; status: string; counts: Record<string, number> }>;
  productRows: Array<{
    registerType: string;
    product: string;
    counts: Record<string, number>;
    premiumTotals: Record<string, string | null>;
    grPremiumTotals: Record<string, string | null>;
  }>;
  warnings: string[];
  generatedAt: string;
  sourceArchive: "immutable encrypted historical register imports";
  sourceSheets: Array<{ importId: number; sheet: string; dataRows: number }>;
  premiumCoverage: Array<{
    month: string;
    premiumUsableRows: number;
    premiumMissingRows: number;
    premiumInvalidRows: number;
    grPremiumUsableRows: number;
    grPremiumMissingRows: number;
    grPremiumInvalidRows: number;
  }>;
}

type Dependencies = {
  query: (sql: string, ...values: unknown[]) => Promise<any[]>;
  decrypt: (ciphertext: string, key: Buffer) => string;
  key: () => Buffer | null;
  now: () => Date;
};

let dependencies: Dependencies = {
  query: (sql, ...values) => prisma.$queryRawUnsafe<any[]>(sql, ...values),
  decrypt: decryptBankValue,
  key: getBankDetailsEncryptionKey,
  now: () => new Date(),
};
let testDependencies = false;

/** Test-only seam. Production callers must not configure this. */
export function setHistoricalGlobalBookDependenciesForTests(overrides?: Partial<Dependencies>) {
  testDependencies = Boolean(overrides);
  dependencies = overrides ? { ...dependencies, ...overrides } : {
    query: (sql, ...values) => prisma.$queryRawUnsafe<any[]>(sql, ...values),
    decrypt: decryptBankValue,
    key: getBankDetailsEncryptionKey,
    now: () => new Date(),
  };
}

function safeYear(year: number) {
  if (!Number.isSafeInteger(year) || year < 2000 || year > 2100) throw new Error("Report year must be between 2000 and 2100.");
}

function sourceValue(value: unknown): unknown {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const item = value as { iso?: unknown; text?: unknown };
    return item.iso ?? item.text ?? value;
  }
  return value;
}

function exactText(value: unknown): string | null {
  const item = sourceValue(value);
  if (item === null || item === undefined) return null;
  if (typeof item === "string") return item.trim() ? item : null;
  if (typeof item === "number" && Number.isFinite(item)) return String(item);
  if (typeof item === "boolean") return String(item);
  return JSON.stringify(item);
}

function normalizedHeader(value: unknown) {
  const item = sourceValue(value);
  return typeof item === "string" ? item.replace(/[^a-z0-9]/gi, "").toUpperCase() : "";
}

function strictHeaderMonth(value: unknown): { year: number; month: number } | null {
  let text: string | null = null;
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const item = value as { kind?: unknown; iso?: unknown };
    if (item.kind === "datetime" && typeof item.iso === "string") text = item.iso;
  } else if (typeof value === "string") {
    text = value.trim();
  }
  if (!text) return null;
  const date = /^(\d{4})[-/](\d{2})[-/](\d{2})(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?)?$/.exec(text);
  if (date) {
    const year = Number(date[1]), month = Number(date[2]), day = Number(date[3]);
    if (month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate()) return null;
    return { year, month };
  }
  const named = /^(JANUARY|FEBRUARY|MARCH|APRIL|MAY|JUNE|JULY|AUGUST|SEPTEMBER|OCTOBER|NOVEMBER|DECEMBER|JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|SEPT|OCT|NOV|DEC)[\s,/-]+(\d{4})$/i.exec(text);
  if (!named) return null;
  const month = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"]
    .indexOf(named[1].slice(0, 3).toUpperCase()) + 1;
  return { year: Number(named[2]), month };
}

function effectiveCell(cell: any): { value: unknown; missingFormulaCache: boolean } {
  const formula = cell?.dataType === "f";
  if (formula) {
    if (cell.cachedValue === null || cell.cachedValue === undefined) return { value: null, missingFormulaCache: true };
    return { value: cell.cachedValue, missingFormulaCache: false };
  }
  return { value: cell?.cachedValue ?? cell?.value, missingFormulaCache: false };
}

/** Exact decimal parser: no floating-point aggregation and no rounding. */
export function historicalPremiumMinorUnits(value: unknown): bigint | null {
  const item = sourceValue(value);
  if (typeof item !== "string" && typeof item !== "number") return null;
  if (typeof item === "number" && (!Number.isFinite(item) || item < 0)) return null;
  let raw = String(item).trim().replace(/^ZAR\s*/i, "").replace(/^R\s*/i, "").replace(/\s/g, "");
  if (!raw || raw.startsWith("-") || /[^\d.,]/.test(raw)) return null;
  const comma = raw.lastIndexOf(","), dot = raw.lastIndexOf(".");
  const separator = Math.max(comma, dot);
  let whole = raw, fraction = "";
  if (separator >= 0) {
    const trailing = raw.length - separator - 1;
    if (trailing <= 2) {
      whole = raw.slice(0, separator);
      fraction = raw.slice(separator + 1);
      const grouping = raw[separator] === "," ? "." : ",";
      if (whole.includes(raw[separator]) || !new RegExp(`^(?:\\d+|\\d{1,3}(?:\\${grouping}\\d{3})+)$`).test(whole || "0")) return null;
      whole = whole.replace(new RegExp(`\\${grouping}`, "g"), "");
    } else if (/^\d{1,3}(?:[,.]\d{3})+$/.test(raw)) {
      whole = raw.replace(/[,.]/g, "");
    } else return null;
  }
  if (!/^\d+$/.test(whole || "0") || (fraction && !/^\d{1,2}$/.test(fraction))) return null;
  try {
    const minor = BigInt(whole || "0") * 100n + BigInt((fraction + "00").slice(0, 2));
    if (typeof item === "number" && Math.abs(Number(item) * 100 - Number(minor)) > 1e-9) return null;
    return minor;
  } catch {
    return null;
  }
}

function money(value: bigint) {
  return `${value / 100n}.${(value % 100n).toString().padStart(2, "0")}`;
}

type PremiumAccumulator = { usable: number; missing: number; invalid: number; sum: bigint };
function premiumAccumulator(): PremiumAccumulator { return { usable: 0, missing: 0, invalid: 0, sum: 0n }; }
function addPremium(acc: PremiumAccumulator, found: boolean, value: unknown) {
  if (!found || exactText(value) === null) { acc.missing++; return; }
  const parsed = historicalPremiumMinorUnits(value);
  if (parsed === null) { acc.invalid++; return; }
  acc.usable++;
  acc.sum += parsed;
}

function mapHeaders(payload: any) {
  const map = new Map<number, unknown>();
  for (const header of Array.isArray(payload?.headers) ? payload.headers : []) {
    const column = Number(header?.column);
    if (Number.isSafeInteger(column) && column > 0) map.set(column, header.value);
  }
  return map;
}

function mapCells(payload: any) {
  const map = new Map<number, any>();
  for (const cell of Array.isArray(payload?.cells) ? payload.cells : []) {
    const column = Number(cell?.column);
    if (Number.isSafeInteger(column) && column > 0) map.set(column, cell);
  }
  return map;
}

async function reportQuery(sql: string, values: unknown[], deadline: number) {
  if (Date.now() > deadline) throw new Error("Historical Global Book scan timed out; no partial report was produced.");
  if (testDependencies) return dependencies.query(sql, ...values);
  return prisma.$transaction(async (tx) => {
    const remaining = Math.max(1, deadline - Date.now());
    await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
    await tx.$executeRawUnsafe(`SELECT set_config('statement_timeout', $1, true)`, `${remaining}ms`);
    return tx.$queryRawUnsafe<any[]>(sql, ...values);
  }, { timeout: Math.max(1, deadline - Date.now()) + 1_000 });
}

export async function buildHistoricalGlobalBook(year: number, month: number | null): Promise<HistoricalGlobalBookReport> {
  safeYear(year);
  if (month !== null && (!Number.isSafeInteger(month) || month < 1 || month > 12)) throw new Error("Report month must be between 1 and 12.");
  const deadline = Date.now() + REPORT_TIMEOUT_MS;
  const importsRaw = await reportQuery(
    `SELECT "id","registerType","sourceName","dataRows","sheetSummary" FROM "historical_register_imports" ORDER BY "id"`,
    [], deadline,
  );
  const imports = importsRaw.map((item) => ({
    id: Number(item.id), registerType: String(item.registerType), sourceName: String(item.sourceName), dataRows: Number(item.dataRows),
  }));
  if (imports.some((item) => !Number.isSafeInteger(item.id) || item.id < 1 || !["LIFESAVER_24", "LEGAL"].includes(item.registerType) || !Number.isSafeInteger(item.dataRows) || item.dataRows < 0)) {
    throw new Error("Historical archive import metadata is invalid; no partial report was produced.");
  }
  const selected = (month === null ? Array.from({ length: 12 }, (_, index) => index + 1) : [month])
    .map((number) => ({ number, key: `${year}-${String(number).padStart(2, "0")}`, label: new Date(Date.UTC(year, number - 1, 1)).toLocaleString("en-ZA", { month: "long", timeZone: "UTC" }) }));
  const monthlyMap = new Map(selected.map((item) => [item.key, { month: item.key, recordedRows: 0, blankRows: 0, missingColumnRows: 0 }]));
  const premiumCoverage = new Map(selected.map((item) => [item.key, {
    month: item.key, premiumUsableRows: 0, premiumMissingRows: 0, premiumInvalidRows: 0,
    grPremiumUsableRows: 0, grPremiumMissingRows: 0, grPremiumInvalidRows: 0,
  }]));
  const status = new Map<string, { collectionMethod: string; status: string; counts: Record<string, number> }>();
  const products = new Map<string, HistoricalGlobalBookReport["productRows"][number] & {
    premium: Record<string, PremiumAccumulator>; grPremium: Record<string, PremiumAccumulator>;
  }>();
  const sourceSheets = new Map<string, { importId: number; sheet: string; dataRows: number }>();
  const warnings: string[] = [
    "Counts are source-row counts, not unique policies. Duplicate customers and overlapping workbook rows are retained without deduplication.",
    "Monthly cells are exact historical status text. A blank means no recorded status in that source cell; statuses are not interpreted as active, paying, successful, or collected.",
    "Premium totals are exact sums of source-listed PREMIUM values only for source rows having a recorded status in that month; they are not collected revenue. GR PREMIUM is reported separately without inference.",
    "An exact workbook file is idempotent by content hash; different imported workbooks may overlap and no rows are silently discarded.",
  ];
  if (!imports.length) warnings.push("The historical register archive is empty; this report contains no sample or operational fallback data.");
  if (imports.length > 1) warnings.push("Multiple imported workbooks are included and may overlap.");
  const key = dependencies.key();
  if (!key && imports.length) throw new Error("Historical-register encrypted storage is not configured.");
  let cursor = 0, batches = 0, dataRows = 0, missingFormulaCaches = 0;
  for (;;) {
    if (++batches > MAX_BATCHES) throw new Error("Historical Global Book scan exceeded its bounded query budget; no partial report was produced.");
    const rows = imports.length ? await reportQuery(
      `SELECT r."id",r."importId",r."sourceSheet",r."sourceRowNumber",r."productType",r."deductionType",r."rawPayloadCiphertext",i."registerType"
       FROM "historical_register_rows" r JOIN "historical_register_imports" i ON i."id"=r."importId"
       WHERE r."rowKind"='DATA' AND r."importId"=ANY($1::int[]) AND r."id">$2 ORDER BY r."id" LIMIT ${BATCH_SIZE}`,
      [imports.map((item) => item.id), cursor], deadline,
    ) : [];
    if (!rows.length) break;
    for (const row of rows) {
      if (Date.now() > deadline) throw new Error("Historical Global Book scan timed out; no partial report was produced.");
      cursor = Number(row.id);
      let payload: any;
      try { payload = JSON.parse(dependencies.decrypt(String(row.rawPayloadCiphertext), key!)); }
      catch { throw new Error("Historical archive contains unreadable encrypted row data; no partial report was produced."); }
      dataRows++;
      const sourceKey = `${row.importId}\u0000${row.sourceSheet}`;
      const sheetEntry = sourceSheets.get(sourceKey) ?? { importId: Number(row.importId), sheet: String(row.sourceSheet), dataRows: 0 };
      sheetEntry.dataRows++;
      sourceSheets.set(sourceKey, sheetEntry);
      const headers = mapHeaders(payload), cells = mapCells(payload);
      const monthColumns = new Map<string, number>();
      let premiumColumn: number | null = null, grPremiumColumn: number | null = null;
      let productColumn: number | null = null, collectionColumn: number | null = null;
      for (const [column, header] of headers) {
        const date = strictHeaderMonth(header);
        if (date?.year === year) {
          const monthKey = `${year}-${String(date.month).padStart(2, "0")}`;
          if (monthColumns.has(monthKey)) throw new Error(`Historical source row has multiple strict date columns for ${monthKey}; no partial report was produced.`);
          monthColumns.set(monthKey, column);
        }
        const normalized = normalizedHeader(header);
        if (normalized === "PREMIUM") {
          if (premiumColumn !== null) throw new Error("Historical source row has multiple PREMIUM columns; no partial report was produced.");
          premiumColumn = column;
        }
        if (normalized === "GRPREMIUM") {
          if (grPremiumColumn !== null) throw new Error("Historical source row has multiple GR PREMIUM columns; no partial report was produced.");
          grPremiumColumn = column;
        }
        if (normalized === "PRODUCTTYPE") {
          if (productColumn !== null) throw new Error("Historical source row has multiple PRODUCT TYPE columns; no partial report was produced.");
          productColumn = column;
        }
        if (normalized === "DEDUCTIONTYPE") {
          if (collectionColumn !== null) throw new Error("Historical source row has multiple DEDUCTION TYPE columns; no partial report was produced.");
          collectionColumn = column;
        }
      }
      const premiumCell = premiumColumn === null ? { value: null, missingFormulaCache: false } : effectiveCell(cells.get(premiumColumn));
      const grPremiumCell = grPremiumColumn === null ? { value: null, missingFormulaCache: false } : effectiveCell(cells.get(grPremiumColumn));
      const collectionMethod = exactText(collectionColumn === null ? row.deductionType : effectiveCell(cells.get(collectionColumn)).value) ?? "[blank]";
      const product = exactText(productColumn === null ? row.productType : effectiveCell(cells.get(productColumn)).value) ?? "[blank]";
      const productKey = `${row.registerType}\u0000${product}`;
      const productEntry = products.get(productKey) ?? {
        registerType: String(row.registerType), product, counts: {}, premiumTotals: {}, grPremiumTotals: {}, premium: {}, grPremium: {},
      };
      for (const selectedMonth of selected) {
        const coverage = monthlyMap.get(selectedMonth.key)!;
        const column = monthColumns.get(selectedMonth.key);
        if (column === undefined) { coverage.missingColumnRows++; continue; }
        const observed = effectiveCell(cells.get(column));
        if (observed.missingFormulaCache) missingFormulaCaches++;
        const rawStatus = exactText(observed.value);
        if (rawStatus === null) { coverage.blankRows++; continue; }
        coverage.recordedRows++;
        if (premiumCell.missingFormulaCache) missingFormulaCaches++;
        if (grPremiumCell.missingFormulaCache) missingFormulaCaches++;
        const statusKey = `${collectionMethod}\u0000${rawStatus}`;
        const statusEntry = status.get(statusKey) ?? { collectionMethod, status: rawStatus, counts: {} };
        statusEntry.counts[selectedMonth.key] = (statusEntry.counts[selectedMonth.key] ?? 0) + 1;
        status.set(statusKey, statusEntry);
        productEntry.counts[selectedMonth.key] = (productEntry.counts[selectedMonth.key] ?? 0) + 1;
        const premiumAcc = productEntry.premium[selectedMonth.key] ?? premiumAccumulator();
        const grPremiumAcc = productEntry.grPremium[selectedMonth.key] ?? premiumAccumulator();
        addPremium(premiumAcc, premiumColumn !== null, premiumCell.value);
        addPremium(grPremiumAcc, grPremiumColumn !== null, grPremiumCell.value);
        productEntry.premium[selectedMonth.key] = premiumAcc;
        productEntry.grPremium[selectedMonth.key] = grPremiumAcc;
      }
      products.set(productKey, productEntry);
    }
    if (rows.length < BATCH_SIZE) break;
  }
  const expectedDataRows = imports.reduce((sum, item) => sum + item.dataRows, 0);
  if (dataRows !== expectedDataRows) throw new Error("Historical archive row count does not match immutable import metadata; no partial report was produced.");
  for (const item of importsRaw) {
    const summary = typeof item.sheetSummary === "string" ? JSON.parse(item.sheetSummary) : item.sheetSummary;
    if (!Array.isArray(summary)) throw new Error("Historical archive sheet metadata is invalid; no partial report was produced.");
    for (const sheet of summary) {
      if (typeof sheet?.name !== "string" || !Number.isSafeInteger(Number(sheet?.dataRows)) || Number(sheet.dataRows) < 0) {
        throw new Error("Historical archive sheet metadata is invalid; no partial report was produced.");
      }
      const sourceKey = `${item.id}\u0000${sheet.name}`;
      if (!sourceSheets.has(sourceKey)) sourceSheets.set(sourceKey, { importId: Number(item.id), sheet: sheet.name, dataRows: Number(sheet.dataRows) });
    }
  }
  if (missingFormulaCaches) warnings.push(`${missingFormulaCaches} selected monthly formula cells had no cached value and were reported as blank; formulas were not evaluated.`);
  for (const entry of products.values()) {
    for (const selectedMonth of selected) {
      entry.counts[selectedMonth.key] ??= 0;
      const premium = entry.premium[selectedMonth.key];
      const grPremium = entry.grPremium[selectedMonth.key];
      entry.premiumTotals[selectedMonth.key] = premium?.usable ? money(premium.sum) : null;
      entry.grPremiumTotals[selectedMonth.key] = grPremium?.usable ? money(grPremium.sum) : null;
      const coverage = premiumCoverage.get(selectedMonth.key)!;
      coverage.premiumUsableRows += premium?.usable ?? 0;
      coverage.premiumMissingRows += premium?.missing ?? 0;
      coverage.premiumInvalidRows += premium?.invalid ?? 0;
      coverage.grPremiumUsableRows += grPremium?.usable ?? 0;
      coverage.grPremiumMissingRows += grPremium?.missing ?? 0;
      coverage.grPremiumInvalidRows += grPremium?.invalid ?? 0;
    }
    delete (entry as any).premium;
    delete (entry as any).grPremium;
  }
  for (const entry of status.values()) {
    for (const selectedMonth of selected) entry.counts[selectedMonth.key] ??= 0;
  }
  const premiumExceptions = [...premiumCoverage.values()].reduce((sum, item) => sum + item.premiumMissingRows + item.premiumInvalidRows, 0);
  const grPremiumExceptions = [...premiumCoverage.values()].reduce((sum, item) => sum + item.grPremiumMissingRows + item.grPremiumInvalidRows, 0);
  if (premiumExceptions) warnings.push(`PREMIUM totals include usable source values only and are partial known-value subtotals where coverage reports missing or invalid PREMIUM values (${premiumExceptions} row-month values).`);
  if (grPremiumExceptions) warnings.push(`GR PREMIUM totals include usable source values only and are partial known-value subtotals where coverage reports missing or invalid GR PREMIUM values (${grPremiumExceptions} row-month values).`);
  return {
    source: "historical-registers", year, month, months: selected.map(({ key: monthKey, label }) => ({ key: monthKey, label })),
    imports, dataRows, monthly: [...monthlyMap.values()],
    statusRows: [...status.values()].sort((a, b) => a.collectionMethod.localeCompare(b.collectionMethod) || a.status.localeCompare(b.status)),
    productRows: [...products.values()].sort((a, b) => a.registerType.localeCompare(b.registerType) || a.product.localeCompare(b.product)),
    warnings, generatedAt: dependencies.now().toISOString(), sourceArchive: "immutable encrypted historical register imports",
    sourceSheets: [...sourceSheets.values()].sort((a, b) => a.importId - b.importId || a.sheet.localeCompare(b.sheet)),
    premiumCoverage: [...premiumCoverage.values()],
  };
}