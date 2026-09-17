/**
 * Read-only archive analysis.  This module deliberately has no model calls:
 * the only unencrypted values it returns are the small, administrator-visible
 * aggregate and source-location evidence described by contracts.ts.
 */
import prisma from "../../lib/prisma";
import { decryptBankValue, getBankDetailsEncryptionKey } from "../../lib/bank-crypto";
import {
  ClarificationRequired, UnsupportedArchiveAmbiguity, type AnalysisFacts, type Citation, type Dimension,
  type ImportRef, type Plan, type PremiumField, type PremiumStats, type QualityFacts,
  type RegisterType,
} from "./contracts";

const BATCH_SIZE = 500;
const MAX_GROUPS = 250;
const MAX_BATCH_QUERIES = 2_000;
const MAX_CITATIONS = 10;
const ALLOWED_FILTERS: Record<string, string> = {
  product: `r."productType"`, collection: `r."deductionType"`, sheet: `r."sourceSheet"`,
  registerType: `i."registerType"`, agent: `r."salesAgent"`, group: `r."groupName"`,
};
const DIMENSION_SQL: Record<Dimension, string> = {
  productType: `r."productType"`, salesAgent: `r."salesAgent"`, deductionType: `r."deductionType"`,
  sourceSheet: `r."sourceSheet"`, registerType: `i."registerType"`, groupName: `r."groupName"`,
};

type RawQuery = (sql: string, ...values: unknown[]) => Promise<any>;
type Dependencies = {
  query: RawQuery;
  decrypt: (ciphertext: string, key: Buffer) => string;
  key: () => Buffer | null;
};
let dependencies: Dependencies = {
  query: (sql, ...values) => prisma.$queryRawUnsafe(sql, ...values) as Promise<any>,
  decrypt: decryptBankValue,
  key: getBankDetailsEncryptionKey,
};
let usingTestDependencies = false;

/** Test-only seam. Production callers must not configure this. */
export function setRegisterAiAnalysisDependenciesForTests(overrides?: Partial<Dependencies>) {
  usingTestDependencies = Boolean(overrides);
  dependencies = overrides ? { ...dependencies, ...overrides } : {
    query: (sql, ...values) => prisma.$queryRawUnsafe(sql, ...values) as Promise<any>,
    decrypt: decryptBankValue, key: getBankDetailsEncryptionKey,
  };
}

function deadlineAt(options?: { deadline?: number }) {
  // deadline is an absolute epoch millisecond. A conservative default avoids
  // consuming a connection indefinitely when a very large archive is scanned.
  return options?.deadline ?? Date.now() + 45_000;
}
function checkDeadline(deadline: number) {
  if (Date.now() > deadline) throw new Error("Historical archive analysis timed out; no partial result was produced.");
}
async function query<T = any[]>(sql: string, values: unknown[], deadline: number): Promise<T> {
  checkDeadline(deadline);
  const result = usingTestDependencies
    ? await dependencies.query(sql, ...values) as T
    : await prisma.$transaction(async (tx) => {
      // SET LOCAL is scoped to this read-only transaction, so a stuck database
      // statement is cancelled server-side rather than merely abandoned here.
      const remaining = Math.max(1, deadline - Date.now());
      await tx.$executeRawUnsafe(`SET TRANSACTION READ ONLY`);
      await tx.$executeRawUnsafe(`SELECT set_config('statement_timeout', $1, true)`, `${remaining}ms`);
      return tx.$queryRawUnsafe<T>(sql, ...values);
    }, { timeout: Math.max(1, deadline - Date.now()) + 1_000 });
  checkDeadline(deadline);
  return result;
}
function registerType(value: unknown): RegisterType | null {
  return value === "LIFESAVER_24" || value === "LEGAL" ? value : null;
}

/** Captures the immutable import identities used by a subsequent analysis. */
export async function captureImportSet(): Promise<ImportRef[]> {
  const deadline = deadlineAt();
  const rows = await query<any[]>(
    `SELECT "id","contentHash","registerType","committedAt" FROM "historical_register_imports" ORDER BY "id"`,
    [], deadline,
  );
  return rows.map((row) => {
    const type = registerType(row.registerType);
    if (!Number.isInteger(Number(row.id)) || !type || typeof row.contentHash !== "string") {
      throw new Error("Historical archive contains an invalid import snapshot.");
    }
    const committed = row.committedAt instanceof Date ? row.committedAt.toISOString() : new Date(String(row.committedAt)).toISOString();
    if (committed === "Invalid Date") throw new Error("Historical archive contains an invalid import timestamp.");
    return { id: Number(row.id), contentHash: row.contentHash, registerType: type, committedAt: committed };
  });
}

function validatePlan(plan: Plan, imports: ImportRef[]) {
  if (!plan || !Array.isArray(plan.dimensions) || plan.dimensions.length > 2 || new Set(plan.dimensions).size !== plan.dimensions.length) {
    throw new Error("Invalid historical archive analysis plan.");
  }
  if (plan.dimensions.some((dimension) => !Object.hasOwn(DIMENSION_SQL, dimension))) throw new Error("Analysis plan has a disallowed dimension.");
  if (!plan.filters || Object.entries(plan.filters).some(([key, value]) => !Object.hasOwn(ALLOWED_FILTERS, key) || typeof value !== "string" || !value)) {
    throw new Error("Analysis plan has a disallowed filter.");
  }
  if (!Array.isArray(plan.registerTypes) || plan.registerTypes.some((type) => !registerType(type))) throw new Error("Analysis plan has a disallowed register type.");
  if (plan.identity && (plan.metric !== "records" || !["idNumber", "cellNo", "email", "persalNumber"].includes(plan.identity.field) || !plan.identity.value)) {
    throw new Error("Exact record lookup requires an approved identifier.");
  }
  if (plan.metric === "records" && !plan.identity && !Object.keys(plan.filters).length) {
    throw new ClarificationRequired({ message: "Record research needs an exact supported identifier or source-value filter; an unfiltered archive sample is not a lookup result.", suggestions: ["Specify product: exact source value", "Specify source sheet: exact source value"] }, plan);
  }
}

function whereFor(plan: Plan, imports: ImportRef[]) {
  const params: unknown[] = [];
  const add = (fragment: string, value: unknown) => {
    params.push(value);
    return fragment.replace("?", `$${params.length}`);
  };
  const clauses = [`r."rowKind" = 'DATA'`, add(`r."importId" = ANY(?::int[])`, imports.map((item) => item.id))];
  // Snapshot IDs are the authority. Register types only narrow that frozen set.
  if (plan.registerTypes.length) clauses.push(add(`i."registerType" = ANY(?::text[])`, plan.registerTypes));
  for (const [filter, value] of Object.entries(plan.filters)) clauses.push(add(`LOWER(${ALLOWED_FILTERS[filter]}) = LOWER(?::text)`, value));
  if (plan.identity) clauses.push(add(`r."${plan.identity.field}" = ?`, plan.identity.value));
  return { where: `WHERE ${clauses.join(" AND ")}`, params };
}

function sourceText(value: unknown): string {
  if (value && typeof value === "object") {
    const cell = value as { iso?: unknown; text?: unknown };
    return sourceText(cell.iso ?? cell.text);
  }
  return typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
}
function safeLabel(value: unknown): string {
  const text = sourceText(value).replace(/[\u0000-\u001f]/g, "").slice(0, 120);
  return /@|(?:\d[\d ()-]{7,}\d)/.test(text) ? "[redacted source value]" : text || "[blank]";
}
function normalizeHeader(value: unknown) { return sourceText(value).replace(/[^a-z0-9]/gi, "").toUpperCase(); }

/** Returns integer cents, distinguishing absent/invalid values from a real zero. */
export function parseMinorUnits(value: unknown): bigint | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  if (typeof value === "number" && (!Number.isFinite(value) || value < 0)) return null;
  // Numbers must already be representable in minor units.  Silently rounding
  // a cached numeric value such as 1.001 changes historical money.
  if (typeof value === "number") {
    const cents = value * 100, rounded = Math.round(cents);
    if (!Number.isSafeInteger(rounded) || Math.abs(cents - rounded) > 1e-9) return null;
  }
  let raw = String(value).trim().replace(/^ZAR\s*/i, "").replace(/^R\s*/i, "").replace(/\s/g, "");
  if (!raw || raw.startsWith("-") || /[^\d.,]/.test(raw)) return null;
  const commas = [...raw].filter((char) => char === ",").length;
  const dots = [...raw].filter((char) => char === ".").length;
  let decimal = "";
  if (commas && dots) {
    const separator = Math.max(raw.lastIndexOf(","), raw.lastIndexOf("."));
    decimal = raw.slice(separator + 1);
    const integer = raw.slice(0, separator), grouping = raw[separator] === "," ? "." : ",";
    if (!new RegExp(`^(?:\\d+|\\d{1,3}(?:\\${grouping}\\d{3})+)$`).test(integer)) return null;
    raw = integer.replace(new RegExp(`\\${grouping}`, "g"), "");
  } else if (commas || dots) {
    const separator = commas ? "," : ".";
    const pieces = raw.split(separator);
    if (pieces.length === 2 && pieces[0] === "" && pieces[1].length <= 2) {
      raw = "0"; decimal = pieces[1];
    } else if (pieces.length === 2 && /^\d+$/.test(pieces[0]) && pieces[1].length <= 2) {
      raw = pieces[0]; decimal = pieces[1];
    } else if (/^\d{1,3}(?:[,.]\d{3})+$/.test(raw)) raw = pieces.join("");
    else return null;
  }
  if (!/^\d+$/.test(raw) || (decimal && !/^\d{1,2}$/.test(decimal))) return null;
  try { return BigInt(raw) * 100n + BigInt((decimal + "00").slice(0, 2)); } catch { return null; }
}
function money(minor: bigint | null) {
  if (minor === null) return null;
  return `${minor / 100n}.${(minor % 100n).toString().padStart(2, "0")}`;
}
function average(sum: bigint, count: number) {
  if (!count) return null;
  const denominator = BigInt(count);
  const rounded = (sum + denominator / 2n) / denominator;
  return money(rounded);
}
type Accumulator = { usable: number; missing: number; invalid: number; zero: number; sum: bigint; min: bigint | null; max: bigint | null };
function emptyAccumulator(): Accumulator { return { usable: 0, missing: 0, invalid: 0, zero: 0, sum: 0n, min: null, max: null }; }
function addPremium(acc: Accumulator, found: boolean, raw: unknown) {
  if (!found || raw === null || raw === undefined || sourceText(raw) === "") { acc.missing++; return; }
  const value = parseMinorUnits(typeof raw === "number" || typeof raw === "string" ? raw : sourceText(raw));
  if (value === null) { acc.invalid++; return; }
  if (value === 0n) acc.zero++;
  acc.usable++; acc.sum += value;
  acc.min = acc.min === null || value < acc.min ? value : acc.min;
  acc.max = acc.max === null || value > acc.max ? value : acc.max;
}
function stats(acc: Accumulator, field: PremiumField): PremiumStats {
  return { field, usable: acc.usable, missing: acc.missing, invalid: acc.invalid, zero: acc.zero, sum: money(acc.sum)!, average: average(acc.sum, acc.usable), minimum: money(acc.min), maximum: money(acc.max) };
}

type DecryptedRow = any & { rawPayload: any };
async function scanRows(where: string, params: unknown[], deadline: number, onRow: (row: DecryptedRow) => void) {
  const key = dependencies.key();
  if (!key) throw new Error("Historical-register encrypted storage is not configured.");
  let cursor = 0, batches = 0, scanned = 0;
  for (;;) {
    if (++batches > MAX_BATCH_QUERIES) throw new Error("Historical archive scan exceeded its bounded query budget; no partial result was produced.");
    const rows = await query<any[]>(
      `SELECT r."id",r."sourceSheet",r."sourceRowNumber",r."validationFlags",r."idNumber",r."salesAgent",r."productType",r."deductionType",r."groupName",r."rawPayloadCiphertext",i."registerType"
       FROM "historical_register_rows" r JOIN "historical_register_imports" i ON i."id"=r."importId" ${where}
       AND r."id" > $${params.length + 1} ORDER BY r."id" ASC LIMIT ${BATCH_SIZE}`,
      [...params, cursor], deadline,
    );
    if (!rows.length) return scanned;
    for (const row of rows) {
      checkDeadline(deadline);
      cursor = Number(row.id);
      let payload: any;
      try { payload = JSON.parse(dependencies.decrypt(row.rawPayloadCiphertext, key)); }
      catch { throw new Error("Historical archive contains unreadable encrypted row data; no partial result was produced."); }
      onRow({ ...row, rawPayload: payload });
      scanned++;
    }
    if (rows.length < BATCH_SIZE) return scanned;
  }
}
function headers(payload: any): Map<number, unknown> {
  const result = new Map<number, unknown>();
  for (const cell of Array.isArray(payload?.headers) ? payload.headers : []) if (Number.isInteger(Number(cell?.column))) result.set(Number(cell.column), cell.value);
  return result;
}
function cells(payload: any): Map<number, any> {
  const result = new Map<number, any>();
  for (const cell of Array.isArray(payload?.cells) ? payload.cells : []) if (Number.isInteger(Number(cell?.column))) result.set(Number(cell.column), cell);
  return result;
}
function cached(cell: any) { return cell?.cachedValue ?? cell?.value; }
function fieldColumns(payload: any, field: PremiumField) {
  return [...headers(payload).entries()].filter(([, value]) => normalizeHeader(value) === field).map(([column]) => column);
}
function premiumFromRow(row: DecryptedRow, field: PremiumField): { found: boolean; value: unknown } {
  const columns = fieldColumns(row.rawPayload, field);
  if (columns.length > 1) throw new UnsupportedArchiveAmbiguity(`Unsupported archive ambiguity: a source row has multiple ${field} columns. A sheet filter cannot distinguish columns within that row. No partial premium result was returned. Ask a different question that does not use this field, or use an archive with unambiguous columns.`);
  return columns.length ? { found: true, value: cached(cells(row.rawPayload).get(columns[0])) } : { found: false, value: null };
}
function labelsFor(row: any, dimensions: Dimension[]) {
  return dimensions.map((dimension) => safeLabel(dimension === "registerType" ? row.registerType : row[dimension]));
}
function citation(row: any, number: number): Citation {
  const type = registerType(row.registerType);
  if (!type) throw new Error("Invalid register type in captured archive row.");
  return { number, rowId: Number(row.id), sourceSheet: safeLabel(row.sourceSheet), sourceRowNumber: Number(row.sourceRowNumber), registerType: type };
}

/** Record-research specialist: only source locations, never decrypted content. */
export async function sampleResearchEvidence(where: string, params: unknown[], deadline: number): Promise<Citation[]> {
  const evidence = await query<any[]>(
    `SELECT r."id",r."sourceSheet",r."sourceRowNumber",i."registerType" FROM "historical_register_rows" r JOIN "historical_register_imports" i ON i."id"=r."importId" ${where} ORDER BY r."id" LIMIT ${MAX_CITATIONS}`,
    params, deadline,
  );
  return evidence.map((row, index) => citation(row, index + 1));
}

/** Register-analyst primitive used by every specialist before aggregation. */
export async function computeRegisterCount(where: string, params: unknown[], deadline: number): Promise<number> {
  const rows = await query<any[]>(
    `SELECT COUNT(*)::int AS total FROM "historical_register_rows" r JOIN "historical_register_imports" i ON i."id"=r."importId" ${where}`,
    params, deadline,
  );
  return Number(rows[0]?.total ?? 0);
}

/** SQL-only quality reviewer: it intentionally never decrypts source cells. */
export async function computeQualityFacts(plan: Plan, imports: ImportRef[], options?: { deadline?: number }): Promise<QualityFacts> {
  validatePlan(plan, imports);
  if (!imports.length) return { missingId: 0, malformedId: 0, duplicateIdFlags: 0, missingSalesAgent: 0 };
  const deadline = deadlineAt(options), { where, params } = whereFor(plan, imports);
  const rows = await query<any[]>(
    `SELECT
       SUM(CASE WHEN r."idNumber" IS NULL OR BTRIM(r."idNumber")='' THEN 1 ELSE 0 END)::int AS "missingId",
       SUM(CASE WHEN (r."idNumber" IS NOT NULL AND BTRIM(r."idNumber")<>'' AND regexp_replace(r."idNumber",'\\s','','g') !~ '^[0-9]{13}$')
                    OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(COALESCE(r."validationFlags"::jsonb,'[]'::jsonb)) flag(value) WHERE flag.value='MALFORMED_ID_NUMBER') THEN 1 ELSE 0 END)::int AS "malformedId",
       SUM(CASE WHEN EXISTS (SELECT 1 FROM jsonb_array_elements_text(COALESCE(r."validationFlags"::jsonb,'[]'::jsonb)) flag(value) WHERE flag.value LIKE 'DUPLICATE_ID_NUMBER:%') THEN 1 ELSE 0 END)::int AS "duplicateIdFlags",
       SUM(CASE WHEN r."salesAgent" IS NULL OR BTRIM(r."salesAgent")='' OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(COALESCE(r."validationFlags"::jsonb,'[]'::jsonb)) flag(value) WHERE flag.value='MISSING_SALES_AGENT') THEN 1 ELSE 0 END)::int AS "missingSalesAgent"
     FROM "historical_register_rows" r JOIN "historical_register_imports" i ON i."id"=r."importId" ${where}`,
    params, deadline,
  );
  const value = rows[0] || {};
  return {
    missingId: Number(value.missingId ?? 0), malformedId: Number(value.malformedId ?? 0),
    duplicateIdFlags: Number(value.duplicateIdFlags ?? 0), missingSalesAgent: Number(value.missingSalesAgent ?? 0),
  };
}

/** Register-analyst specialist entry point (the dispatch wrapper is below). */
export async function registerAnalyst(plan: Plan, imports: ImportRef[], options?: { deadline?: number }): Promise<AnalysisFacts> {
  return analyze(plan, imports, options, "REGISTER_ANALYST");
}
export async function recordResearcher(plan: Plan, imports: ImportRef[], options?: { deadline?: number }): Promise<AnalysisFacts> {
  return analyze(plan, imports, options, "RECORD_RESEARCHER");
}
export async function dataQualitySpecialist(plan: Plan, imports: ImportRef[], options?: { deadline?: number }): Promise<AnalysisFacts> {
  return analyze(plan, imports, options, "DATA_QUALITY");
}

/** Routes a validated plan to an independently-testable specialist. */
export async function analyzeRegisters(plan: Plan, imports: ImportRef[], options?: { deadline?: number }): Promise<AnalysisFacts> {
  if (plan.intent === "REGISTER_ANALYST") return registerAnalyst(plan, imports, options);
  if (plan.intent === "RECORD_RESEARCHER") return recordResearcher(plan, imports, options);
  return dataQualitySpecialist(plan, imports, options);
}

async function analyze(plan: Plan, imports: ImportRef[], options: { deadline?: number } | undefined, expectedIntent: Plan["intent"]): Promise<AnalysisFacts> {
  validatePlan(plan, imports);
  if (plan.intent !== expectedIntent) throw new Error("Analysis was sent to the wrong specialist.");
  if (!imports.length) {
    return {
      matchingDataRows: 0, imports: [], citations: [],
      quality: { missingId: 0, malformedId: 0, duplicateIdFlags: 0, missingSalesAgent: 0 },
      breakdown: [], caveats: [],
    };
  }
  const deadline = deadlineAt(options), { where, params } = whereFor(plan, imports);
  const matchingDataRows = await computeRegisterCount(where, params, deadline);
  const matchingImportRows = await query<any[]>(
    `SELECT DISTINCT r."importId" AS id FROM "historical_register_rows" r JOIN "historical_register_imports" i ON i."id"=r."importId" ${where}`,
    params, deadline,
  );
  const matchedIds = new Set(matchingImportRows.map((row) => Number(row.id)));
  const facts: AnalysisFacts = {
    matchingDataRows, imports: imports.filter((item) => matchedIds.has(item.id)), citations: await sampleResearchEvidence(where, params, deadline),
    quality: { missingId: 0, malformedId: 0, duplicateIdFlags: 0, missingSalesAgent: 0 }, breakdown: [], caveats: [],
  };
  if (!matchingDataRows) return facts;
  if (plan.metric === "records") { facts.recordsReturned = facts.citations.length; return facts; }
  if (plan.metric === "count" || plan.metric === "distinct") {
    if (plan.metric === "distinct") {
      const dimension = plan.dimensions[0];
      if (!dimension) throw new Error("Distinct analysis needs one dimension.");
      const result = await query<any[]>(`SELECT COUNT(DISTINCT ${DIMENSION_SQL[dimension]})::int AS total FROM "historical_register_rows" r JOIN "historical_register_imports" i ON i."id"=r."importId" ${where}`, params, deadline);
      facts.distinctCount = Number(result[0]?.total ?? 0); return facts;
    }
    if (!plan.dimensions.length) return facts;
    const columns = plan.dimensions.map((dimension, index) => `${DIMENSION_SQL[dimension]} AS "d${index}"`).join(",");
    const grouped = await query<any[]>(
      `SELECT ${columns},COUNT(*)::int AS count FROM "historical_register_rows" r JOIN "historical_register_imports" i ON i."id"=r."importId" ${where} GROUP BY ${plan.dimensions.map((dimension) => DIMENSION_SQL[dimension]).join(",")} ORDER BY count DESC LIMIT ${MAX_GROUPS + 1}`,
      params, deadline,
    );
    if (grouped.length > MAX_GROUPS) throw new Error(`Analysis has more than ${MAX_GROUPS} groups. Narrow the filters; no truncated result was produced.`);
    facts.breakdown = grouped.map((row) => ({ labels: plan.dimensions.map((_, index) => safeLabel(row[`d${index}`])), count: Number(row.count) }));
    return facts;
  }
  if (plan.metric === "quality") {
    facts.quality = await computeQualityFacts(plan, imports, { deadline });
    return facts;
  }
  if (plan.metric === "premium_stats") {
    type PremiumCandidate = { seen: boolean; total: Accumulator; groups: Map<string, { labels: string[]; acc: Accumulator }> };
    const candidates: Record<PremiumField, PremiumCandidate> = {
      PREMIUM: { seen: false, total: emptyAccumulator(), groups: new Map() },
      GRPREMIUM: { seen: false, total: emptyAccumulator(), groups: new Map() },
    };
    const scanned = await scanRows(where, params, deadline, (row) => {
      const fields: PremiumField[] = plan.premiumField ? [plan.premiumField] : ["PREMIUM", "GRPREMIUM"];
      for (const candidateField of fields) {
        const candidate = candidates[candidateField], value = premiumFromRow(row, candidateField);
        candidate.seen ||= value.found;
        addPremium(candidate.total, value.found, value.value);
        if (plan.dimensions.length) {
          const labels = labelsFor(row, plan.dimensions), key = JSON.stringify(labels);
          const group = candidate.groups.get(key) || { labels, acc: emptyAccumulator() };
          addPremium(group.acc, value.found, value.value); candidate.groups.set(key, group);
          if (candidate.groups.size > MAX_GROUPS) throw new Error(`Analysis has more than ${MAX_GROUPS} groups. Narrow the filters; no truncated result was produced.`);
        }
      }
    });
    if (scanned !== matchingDataRows) throw new Error("Historical archive changed during analysis; no partial result was produced.");
    const field = plan.premiumField || (candidates.PREMIUM.seen && candidates.GRPREMIUM.seen
      ? (() => { throw new ClarificationRequired({ message: "Both PREMIUM and GRPREMIUM occur in the matching archive. Please choose one.", suggestions: ["Use PREMIUM", "Use GRPREMIUM"] }, plan); })()
      : candidates.GRPREMIUM.seen ? "GRPREMIUM" : "PREMIUM");
    const selected = candidates[field];
    if (selected.groups.size > MAX_GROUPS) throw new Error(`Analysis has more than ${MAX_GROUPS} groups. Narrow the filters; no truncated result was produced.`);
    facts.premium = stats(selected.total, field);
    facts.breakdown = [...selected.groups.values()].map((group) => ({ labels: group.labels, count: group.acc.usable + group.acc.missing + group.acc.invalid, premium: stats(group.acc, field) }));
    return facts;
  }
  if (plan.metric === "monthly_status") {
    const period = plan.period;
    if (!period || !/^\d{4}-\d{2}$/.test(period.start) || !/^\d{4}-\d{2}$/.test(period.end) || period.start > period.end) {
      throw new ClarificationRequired({ message: "Monthly analysis requires an inclusive YYYY-MM range.", suggestions: ["Specify a start and end month"] }, plan);
    }
    const months: string[] = [];
    for (let cursor = period.start; cursor <= period.end;) {
      if (months.length >= 120) throw new ClarificationRequired({ message: "Monthly analysis is limited to 120 months per request. Please narrow the range.", suggestions: ["Use a shorter date range"] }, plan);
      months.push(cursor); const [year, month] = cursor.split("-").map(Number); cursor = `${month === 12 ? year + 1 : year}-${String(month === 12 ? 1 : month + 1).padStart(2, "0")}`;
    }
    const monthly = new Map<string, number>(), coverage = new Map<string, { present: number; missingColumn: number; blank: number }>();
    let interpretedYearlessHeaders = false;
    for (const month of months) coverage.set(month, { present: 0, missingColumn: 0, blank: 0 });
    const scanned = await scanRows(where, params, deadline, (row) => {
      const byMonth = new Map<string, number[]>();
      for (const [column, header] of headers(row.rawPayload)) {
        const label = sourceText(header), iso = label.match(/^(\d{4})[-/](\d{1,2})(?:[-/]\d{1,2}(?:T[\d:.]+(?:Z|[+-]\d{2}:\d{2})?)?)?$/);
        const named = label.match(/^(JANUARY|FEBRUARY|MARCH|APRIL|MAY|JUNE|JULY|AUGUST|SEPTEMBER|OCTOBER|NOVEMBER|DECEMBER|JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|SEPT|OCT|NOV|DEC)(?:[\s,/-]+(\d{4}))?$/i);
        let month: string | null = iso ? `${iso[1]}-${iso[2].padStart(2, "0")}` : null;
        if (named) {
          if (!named[2]) {
            const monthNumber = String(["JAN","FEB","MAR","APR","MAY","JUN","JUL","AUG","SEP","OCT","NOV","DEC"].indexOf(named[1].slice(0, 3).toUpperCase()) + 1).padStart(2, "0");
            if (months.some(item => item.endsWith(`-${monthNumber}`))) {
              if (!plan.filters.sheet || period.start.slice(0, 4) !== period.end.slice(0, 4)) {
                throw new ClarificationRequired({
                  message: "A matching month header has no year. Choose an exact source sheet and a month range within one explicit year to interpret it.",
                  suggestions: !plan.filters.sheet ? ["Specify source sheet: exact source value"] : [`Show monthly statuses for ${period.start}`],
                }, plan);
              }
              month = `${period.start.slice(0, 4)}-${monthNumber}`;
              interpretedYearlessHeaders = true;
            }
          }
          else month = `${named[2]}-${String(["JAN","FEB","MAR","APR","MAY","JUN","JUL","AUG","SEP","OCT","NOV","DEC"].indexOf(named[1].slice(0, 3).toUpperCase()) + 1).padStart(2, "0")}`;
        }
        if (month && coverage.has(month)) byMonth.set(month, [...(byMonth.get(month) || []), column]);
      }
      for (const month of months) {
        const columns = byMonth.get(month) || [], item = coverage.get(month)!;
        if (columns.length > 1) throw new UnsupportedArchiveAmbiguity(`Unsupported archive ambiguity: multiple columns within one source row match ${month}. A sheet filter cannot distinguish those columns. No partial monthly result was returned. Ask a different question that does not use this month, or use an archive with unambiguous columns.`);
        if (!columns.length) { item.missingColumn++; continue; }
        const value = cached(cells(row.rawPayload).get(columns[0]));
        if (sourceText(value) === "") { item.blank++; continue; }
        item.present++; const key = `${month}\u0000${row.registerType}\u0000${safeLabel(value)}`; monthly.set(key, (monthly.get(key) || 0) + 1);
        if (monthly.size > 10_000) throw new Error("Monthly analysis has too many distinct source values. Narrow the scope; no truncated result was produced.");
      }
    });
    if (scanned !== matchingDataRows) throw new Error("Historical archive changed during analysis; no partial result was produced.");
    if (interpretedYearlessHeaders) facts.caveats.push("Yearless month headers were interpreted using your exact source-sheet filter and explicitly selected single-year range; the headers themselves do not establish that year.");
    facts.monthly = [...monthly.entries()].map(([key, count]) => { const [month, type, status] = key.split("\u0000"); return { month, registerType: type as RegisterType, status, count }; }).sort((a, b) => a.month.localeCompare(b.month) || a.registerType.localeCompare(b.registerType) || a.status.localeCompare(b.status));
    facts.monthlyCoverage = months.map((month) => ({ month, ...coverage.get(month)! }));
    return facts;
  }
  throw new Error("Unsupported historical archive metric.");
}