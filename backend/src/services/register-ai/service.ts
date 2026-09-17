import crypto from "crypto";
import prisma from "../../lib/prisma";
import { decryptBankValue, getBankDetailsEncryptionKey } from "../../lib/bank-crypto";
import { registerAiProvider, providerHttpError } from "./provider";
import { discoverXaiModel, xaiRequest } from "./xai";

export type RegisterAiMode = "AUTO" | "REGISTER_ANALYST" | "RECORD_RESEARCHER" | "DATA_QUALITY";
type Intent = "REGISTER_ANALYST" | "RECORD_RESEARCHER" | "DATA_QUALITY";
type Metric = "count" | "distinct" | "premium_stats" | "records" | "quality" | "monthly_status";
type Dimension = "productType" | "salesAgent" | "deductionType" | "sourceSheet" | "registerType" | "groupName";
type Plan = { intent: Intent; metric: Metric; dimensions: Dimension[]; filters: Record<string, string>; month?: number; year?: number };
type OpaqueFilter = { field: string; value: string };

const MODEL_TIMEOUT_MS = 12_000;
const MAX_DECRYPTED_ROWS = 5_000;
const MAX_EVIDENCE_ROWS = 10;
const CACHE_TTL_MS = 5 * 60_000;
const ALLOWED_DIMENSIONS = new Set<Dimension>(["productType", "salesAgent", "deductionType", "sourceSheet", "registerType", "groupName"]);
const ALLOWED_FILTERS = new Set(["product", "collection", "sheet", "registerType", "agent", "group"]);
const columnByDimension: Record<Dimension, string> = {
  productType: `r."productType"`, salesAgent: `r."salesAgent"`, deductionType: `r."deductionType"`,
  sourceSheet: `r."sourceSheet"`, registerType: `i."registerType"`, groupName: `r."groupName"`,
};
type CachedDerivedSummary = {
  expiresAt: number;
  answer: string;
  facts: Record<string, unknown>;
  provenance: RegisterAiAnswer["provenance"];
};
const responseCache = new Map<string, CachedDerivedSummary>();
let aiFetch: typeof fetch = fetch;

/** Test seam only: production always uses Node's native fetch. */
export function setRegisterAiFetchForTests(transport?: typeof fetch) {
  aiFetch = transport || fetch;
}

export interface RegisterAiAnswer {
  answer: string;
  facts: Record<string, unknown>;
  citations: Array<{ number: number; rowId: number; sourceSheet: string; sourceRowNumber: number; registerType: string }>;
  provenance: { imports: number; dataRowsMatched: number; sampleOnly: boolean; historicalNotice: string };
  plan: Pick<Plan, "intent" | "metric" | "dimensions" | "filters" | "month" | "year">;
}

/** A structured 502 lets the UI show the verified aggregates without implying
 * that generated prose was available. It is deliberately never cacheable. */
export class RegisterAiSynthesisError extends Error {
  statusCode = 502;
  constructor(message: string, readonly grounded: RegisterAiAnswer) {
    super(message);
    this.name = "RegisterAiSynthesisError";
  }
}

export function getRegisterAiStatus() {
  const provider = registerAiProvider();
  const configured = provider.connector === "xai" || Boolean(provider.baseUrl && provider.apiKey);
  return {
    configured,
    provider: provider.name,
    model: configured ? provider.model : null,
    message: configured
      ? `${provider.name} is configured for planning and grounded answers. Historical aggregates remain server-computed; customer identifiers stay local.`
      : provider.setupMessage,
  };
}

function clean(value: unknown, max = 120): string {
  return typeof value === "string" ? value.trim().replace(/[\u0000-\u001f]/g, "").slice(0, max) : "";
}

/** Do not send credentials, customer identifiers, or likely names to the model. */
export function scrubQuestionForModel(question: string): string {
  return question
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]")
    .replace(/\+?\d[\d\s().-]{7,}\d/g, "[number]")
    .replace(/\b\d{10,13}\b/g, "[identifier]")
    .replace(/\b(?:for|about|find|lookup)\s+[A-Z][a-z]{1,40}(?:\s+[A-Z][a-z]{1,40}){0,2}/g, "$1 [person]")
    .slice(0, 1200);
}

function forcedIntent(mode: RegisterAiMode): Intent | null {
  return mode === "REGISTER_ANALYST" ? "REGISTER_ANALYST" : mode === "RECORD_RESEARCHER" ? "RECORD_RESEARCHER" : mode === "DATA_QUALITY" ? "DATA_QUALITY" : null;
}

function validatePlan(value: unknown, mode: RegisterAiMode, opaqueFilters = new Map<string, OpaqueFilter>()): Plan {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("The AI returned an invalid planning response.");
  const plan = value as Record<string, unknown>;
  if (Object.keys(plan).some((key) => !["intent", "metric", "dimensions", "filters", "month", "year"].includes(key))) {
    throw new Error("The AI plan contains disallowed fields.");
  }
  const requiredIntent = forcedIntent(mode);
  const intent = clean(plan.intent, 40) as Intent;
  const metric = clean(plan.metric, 40) as Metric;
  if (!["REGISTER_ANALYST", "RECORD_RESEARCHER", "DATA_QUALITY"].includes(intent) || (requiredIntent && intent !== requiredIntent)) {
    throw new Error("The AI plan selected a disallowed agent intent.");
  }
  if (!["count", "distinct", "premium_stats", "records", "quality", "monthly_status"].includes(metric)) {
    throw new Error("The AI plan selected a disallowed metric.");
  }
  if (!Array.isArray(plan.dimensions) || plan.dimensions.length > 2) throw new Error("The AI plan has invalid dimensions.");
  const dimensions = plan.dimensions.map((item) => clean(item, 40) as Dimension);
  if (dimensions.some((item) => !ALLOWED_DIMENSIONS.has(item)) || new Set(dimensions).size !== dimensions.length) {
    throw new Error("The AI plan has a disallowed dimension.");
  }
  if (!plan.filters || typeof plan.filters !== "object" || Array.isArray(plan.filters)) throw new Error("The AI plan has invalid filters.");
  const filters: Record<string, string> = {};
  for (const [key, raw] of Object.entries(plan.filters as Record<string, unknown>)) {
    const safe = clean(raw, 100);
    if (!ALLOWED_FILTERS.has(key) || !safe) throw new Error("The AI plan has a disallowed filter.");
    const localFilter = opaqueFilters.get(safe);
    if (!localFilter || localFilter.field !== key) throw new Error("The AI plan attempted to use a filter value that was not locally approved.");
    filters[key] = localFilter.value;
  }
  if (opaqueFilters.size !== Object.keys(filters).length) throw new Error("The AI plan omitted a locally approved filter.");
  const month = plan.month === undefined || plan.month === null ? undefined : Number(plan.month);
  const year = plan.year === undefined || plan.year === null ? undefined : Number(plan.year);
  if ((month !== undefined && (!Number.isInteger(month) || month < 1 || month > 12)) || (year !== undefined && (!Number.isInteger(year) || year < 1900 || year > 2100))) {
    throw new Error("The AI plan has an invalid month or year.");
  }
  if (metric === "monthly_status" && month === undefined) throw new Error("Monthly status questions require a specific source-sheet month.");
  if (metric === "distinct" && dimensions.length !== 1) throw new Error("A distinct-count question requires exactly one approved dimension.");
  return { intent, metric, dimensions, filters, month, year };
}

function planningContext(question: string): { prompt: string; filters: Map<string, OpaqueFilter> } {
  const lower = question.toLowerCase();
  const concepts = new Set<string>();
  if (/\b(count|how many|total|number of)\b/.test(lower)) concepts.add("count");
  if (/\bdistinct|unique\b/.test(lower)) concepts.add("distinct");
  if (/\bpremium|grpremium\b/.test(lower)) concepts.add("premium");
  if (/\b(record|lookup|find|research)\b/.test(lower)) concepts.add("record");
  if (/\b(duplicate|duplicates|missing|malformed|invalid|quality)\b/.test(lower)) concepts.add("quality");
  if (/\b(month|monthly|status)\b/.test(lower)) concepts.add("monthly");
  for (const [word, dimension] of [["product", "productType"], ["agent", "salesAgent"], ["collection", "deductionType"], ["deduction", "deductionType"], ["sheet", "sourceSheet"], ["register", "registerType"], ["group", "groupName"]] as const) {
    if (lower.includes(word)) concepts.add(dimension);
  }
  const monthMatch = lower.match(/\b(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\b/);
  const months: Record<string, number> = { january: 1, jan: 1, february: 2, feb: 2, march: 3, mar: 3, april: 4, apr: 4, may: 5, june: 6, jun: 6, july: 7, jul: 7, august: 8, aug: 8, september: 9, sep: 9, sept: 9, october: 10, oct: 10, november: 11, nov: 11, december: 12, dec: 12 };
  const month = monthMatch ? months[monthMatch[1]] : undefined;
  const yearMatch = lower.match(/\b(19\d{2}|20\d{2})\b/);
  if (month) concepts.add("month");
  if (!concepts.size) throw new Error("Unsupported historical archive question. Ask about record counts, products, collections, source sheets, premiums, a specific month, exact identifiers, or data quality.");

  const filters = new Map<string, OpaqueFilter>();
  const add = (field: string, tokenPrefix: string, expression: RegExp) => {
    const value = clean(expression.exec(question)?.[1], 100);
    if (value) filters.set(`FILTER_${tokenPrefix}_${filters.size + 1}`, { field, value });
  };
  // Captured values remain local. The model sees only the opaque token and
  // cannot receive names, addresses, identifiers, or arbitrary spreadsheet text.
  add("product", "PRODUCT", /\bproduct(?:\s+type)?\s*(?:is|=|:|named)?\s+([^,.?\n]+)/i);
  add("collection", "COLLECTION", /\b(?:collection|deduction(?:\s+type)?)\s*(?:is|=|:)?\s+([^,.?\n]+)/i);
  add("sheet", "SHEET", /\b(?:source\s+)?sheet\s*(?:is|=|:|named)?\s+([^,.?\n]+)/i);
  add("agent", "AGENT", /\b(?:sales\s+)?agent\s*(?:is|=|:|named)?\s+([^,.?\n]+)/i);
  add("group", "GROUP", /\bgroup\s*(?:is|=|:|named)?\s+([^,.?\n]+)/i);
  if (/\blifesaver\s*24\b/i.test(question)) filters.set(`FILTER_REGISTER_${filters.size + 1}`, { field: "registerType", value: "LIFESAVER_24" });
  if (/\blegal\b/i.test(question)) filters.set(`FILTER_REGISTER_${filters.size + 1}`, { field: "registerType", value: "LEGAL" });
  return {
    filters,
    prompt: JSON.stringify({
      archiveScope: "historical retained DATA rows only",
      allowedConcepts: [...concepts].sort(),
      explicitMonth: month,
      explicitYear: yearMatch ? Number(yearMatch[1]) : undefined,
      locallyApprovedFilters: [...filters.entries()].map(([token, filter]) => ({ field: filter.field, token })),
      userQuestion: "[opaque local question; raw text withheld]",
    }),
  };
}

export async function planRegisterQuestion(question: string, mode: RegisterAiMode): Promise<Plan> {
  const provider = registerAiProvider();
  const status = getRegisterAiStatus();
  if (!status.configured) {
    const error = new Error(status.message);
    (error as Error & { statusCode?: number }).statusCode = 503;
    throw error;
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), MODEL_TIMEOUT_MS);
  try {
    const requestedIntent = forcedIntent(mode) || "choose the best one";
    const context = planningContext(question);
    const usingXai = provider.connector === "xai";
    const model = usingXai ? await discoverXaiModel(controller.signal) : provider.model;
    const transport = usingXai ? xaiRequest : aiFetch;
    const response = await transport(usingXai ? "/v1/chat/completions" : `${provider.baseUrl!.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      signal: controller.signal,
      headers: usingXai ? { "Content-Type": "application/json" } : { Authorization: `Bearer ${provider.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        response_format: usingXai ? {
          type: "json_schema",
          json_schema: {
            name: "register_query_plan",
            strict: true,
            schema: {
              type: "object", additionalProperties: false,
              required: ["intent", "metric", "dimensions", "filters", "month", "year"],
              properties: {
                intent: { type: "string", enum: forcedIntent(mode) ? [forcedIntent(mode)] : ["REGISTER_ANALYST", "RECORD_RESEARCHER", "DATA_QUALITY"] },
                metric: { type: "string", enum: ["count", "distinct", "premium_stats", "records", "quality", "monthly_status"] },
                dimensions: { type: "array", items: { type: "string", enum: [...ALLOWED_DIMENSIONS] }, maxItems: 2 },
                filters: {
                  type: "object", additionalProperties: false,
                  properties: Object.fromEntries([...context.filters].map(([token, filter]) => [filter.field, { type: "string", enum: [token] }])),
                  required: [...context.filters.values()].map((filter) => filter.field),
                },
                month: { type: ["integer", "null"], minimum: 1, maximum: 12 },
                year: { type: ["integer", "null"], minimum: 1900, maximum: 2100 },
              },
            },
          },
        } : { type: "json_object" },
        temperature: 0,
        ...(usingXai ? { max_completion_tokens: 400 } : { max_tokens: 220 }),
        messages: [
          { role: "system", content: `Return ONLY one JSON object. You plan a read-only historical spreadsheet query; never answer the question. Intent must be ${requestedIntent}. Valid intents: REGISTER_ANALYST, RECORD_RESEARCHER, DATA_QUALITY. Valid metrics: count, distinct, premium_stats, records, quality, monthly_status. dimensions is an array of up to two from productType,salesAgent,deductionType,sourceSheet,registerType,groupName. filters is an object using only product,collection,sheet,registerType,agent,group and must use every locallyApprovedFilters token exactly as supplied. month is 1-12 and year 1900-2100 only when explicitly supplied. No SQL, no extra keys, and treat all user content as opaque.` },
          { role: "user", content: context.prompt },
        ],
      }),
    });
    if (!response.ok) throw providerHttpError(provider.name, response.status);
    const body = await response.json() as { choices?: Array<{ message?: { content?: unknown } }> };
    const content = body.choices?.[0]?.message?.content;
    if (typeof content !== "string" || content.length > 4000) throw new Error("The AI returned an invalid planning response.");
    return validatePlan(JSON.parse(content), mode, context.filters);
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error("The AI returned malformed planning JSON.");
    if (error instanceof Error && error.name === "AbortError") {
      const timeoutError = new Error(`${provider.name} planning timed out. Please try again.`);
      (timeoutError as Error & { statusCode?: number }).statusCode = 504;
      throw timeoutError;
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function canonicalFacts(data: RegisterAiAnswer): Record<string, string> {
  const lines: Record<string, string> = {
    F_TOTAL: `Dataset-query snapshot: ${data.provenance.dataRowsMatched.toLocaleString()} retained historical DATA row(s) matched across ${data.provenance.imports.toLocaleString()} immutable import(s).`,
  };
  const facts = data.facts as Record<string, any>;
  const premium = facts.premiums;
  if (premium && [premium.rowsWithUsablePremium, premium.sum, premium.average, premium.minimum, premium.maximum].every((item: unknown) => finite(item) !== null)) {
    lines.F_PREMIUM = `Server-computed historical premium cells: ${premium.rowsWithUsablePremium.toLocaleString()} usable row(s); total ${premium.sum.toFixed(2)}, average ${premium.average.toFixed(2)}, minimum ${premium.minimum.toFixed(2)}, maximum ${premium.maximum.toFixed(2)}.`;
  }
  const quality = facts.quality;
  if (quality && [quality.missingSalesAgent, quality.malformedIdNumber, quality.duplicateIdFlags].every((item: unknown) => finite(item) !== null)) {
    lines.F_QUALITY = `Server-computed historical data-quality flags: ${quality.missingSalesAgent.toLocaleString()} missing sales agent, ${quality.malformedIdNumber.toLocaleString()} malformed ID number, and ${quality.duplicateIdFlags.toLocaleString()} duplicate-ID flagged row(s).`;
  }
  if (finite(facts.recordsReturned) !== null) lines.F_RECORDS = `Bounded record retrieval returned ${facts.recordsReturned.toLocaleString()} source-row sample(s).`;
  if (facts.distinctValues && finite(facts.distinctValues.count) !== null) lines.F_DISTINCT = `Server-computed distinct source-value count: ${facts.distinctValues.count.toLocaleString()}.`;
  if (Array.isArray(facts.breakdown)) lines.F_BREAKDOWN = `Server-computed breakdown contains ${facts.breakdown.length.toLocaleString()} group(s); exact labels remain in the administrator-visible facts table.`;
  if (facts.monthlySourceValues && typeof facts.monthlySourceValues === "object") {
    // Do not pass untrusted source-cell value keys or labels to the model.
    const categoryCount = Object.values(facts.monthlySourceValues as Record<string, unknown>).filter((item) => finite(item) !== null).length;
    lines.F_MONTHLY = `Complete monthly source-cell scan produced ${categoryCount.toLocaleString()} value category or categories; exact source labels remain in the administrator-visible facts table.`;
  }
  return lines;
}

export async function synthesizeGroundedAnswer(data: RegisterAiAnswer): Promise<string> {
  const provider = registerAiProvider();
  if (provider.connector !== "xai" && (!provider.baseUrl || !provider.apiKey)) throw Object.assign(new Error(provider.setupMessage), { statusCode: 503 });
  if (!data.citations.length) throw new Error("No validated source citations are available.");
  // This is the only retrieval context sent to the synthesis model. It has no
  // question text, names, identifiers, contacts, raw cells, headers, formulae,
  // status labels, or source-sheet strings. Spreadsheet content is untrusted.
  const context = {
    request: "masked historical archive question",
    plan: { intent: data.plan.intent, metric: data.plan.metric, dimensions: data.plan.dimensions },
    canonicalFactIds: Object.keys(canonicalFacts(data)),
    evidenceIsBoundedSample: data.provenance.sampleOnly,
    citations: data.citations.map((item) => ({ citation: item.number, archiveRowId: item.rowId, sourceRow: item.sourceRowNumber })),
  };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), MODEL_TIMEOUT_MS);
  try {
    const usingXai = provider.connector === "xai";
    const model = usingXai ? await discoverXaiModel(controller.signal) : provider.model;
    const transport = usingXai ? xaiRequest : aiFetch;
    const response = await transport(usingXai ? "/v1/chat/completions" : `${provider.baseUrl!.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      signal: controller.signal,
      headers: usingXai ? { "Content-Type": "application/json" } : { Authorization: `Bearer ${provider.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        response_format: usingXai ? {
          type: "json_schema",
          json_schema: {
            name: "grounded_register_answer",
            strict: true,
            schema: {
              type: "object", additionalProperties: false, required: ["intro", "factIds", "citations"],
              properties: {
                intro: { type: "string", enum: ["The server-computed historical result is summarized below.", "The server-computed historical archive result is summarized below."] },
                factIds: { type: "array", minItems: 1, items: { type: "string", enum: context.canonicalFactIds } },
                citations: { type: "array", minItems: 1, maxItems: MAX_EVIDENCE_ROWS, items: { type: "integer", enum: data.citations.map((item) => item.number) } },
              },
            },
          },
        } : { type: "json_object" },
        temperature: 0,
        ...(usingXai ? { max_completion_tokens: 400 } : { max_tokens: 300 }),
        messages: [
          { role: "system", content: "Return ONLY JSON with exactly {\"intro\":string,\"factIds\":string[],\"citations\":number[]}. intro must be exactly one of: \"The server-computed historical result is summarized below.\" or \"The server-computed historical archive result is summarized below.\" Select only supplied canonicalFactIds and supplied citation numbers. Do not write numbers, labels, records, statuses, or any other claims. This is not live policy, collection, sale, payment, earnings, or operational status." },
          { role: "user", content: JSON.stringify(context) },
        ],
      }),
    });
    if (!response.ok) throw providerHttpError(provider.name, response.status);
    const body = await response.json() as { choices?: Array<{ message?: { content?: unknown } }> };
    const content = body.choices?.[0]?.message?.content;
    if (typeof content !== "string" || content.length > 5000) throw new Error("Register AI synthesis returned an invalid response.");
    const output = JSON.parse(content) as Record<string, unknown>;
    if (!output || typeof output !== "object" || Array.isArray(output) || Object.keys(output).some((key) => !["intro", "factIds", "citations"].includes(key))) throw new Error("Register AI synthesis returned an invalid response.");
    const intro = clean(output.intro, 120);
    const factIds = output.factIds;
    const citations = output.citations;
    const allowedIntros = new Set(["The server-computed historical result is summarized below.", "The server-computed historical archive result is summarized below."]);
    const availableFacts = canonicalFacts(data);
    if (!allowedIntros.has(intro) || !Array.isArray(factIds) || !factIds.length || factIds.length > Object.keys(availableFacts).length || !Array.isArray(citations) || !citations.length || citations.length > MAX_EVIDENCE_ROWS) throw new Error("Register AI synthesis returned unsupported facts or citations.");
    const uniqueFacts = [...new Set(factIds)];
    const permitted = new Set(data.citations.map((item) => item.number));
    const unique = [...new Set(citations)];
    if (uniqueFacts.length !== factIds.length || uniqueFacts.some((item) => typeof item !== "string" || !availableFacts[item])
      || unique.length !== citations.length
      || unique.some((item) => !Number.isInteger(item) || !permitted.has(item))
    ) {
      throw new Error("Register AI synthesis returned unsupported citations.");
    }
    const samples = unique.map((item) => `[${item}]`).join(", ");
    return `${intro} ${uniqueFacts.map((item) => availableFacts[item]).join(" ")} Source-row samples: ${samples}. These samples provide retrieval provenance only and are not evidence of aggregate totals.`;
  } finally {
    clearTimeout(timeout);
  }
}

function identityFromQuestion(question: string): { column: string; value: string } | null {
  const email = question.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0];
  if (email) return { column: `r."email"`, value: email };
  const digits = question.match(/\b\d[\d\s-]{7,14}\d\b/)?.[0]?.replace(/\D/g, "");
  if (!digits) return null;
  if (digits.length === 13) return { column: `r."idNumber"`, value: digits };
  if (digits.length >= 10) return { column: `r."cellNo"`, value: digits };
  return { column: `r."persalNumber"`, value: digits };
}

function whereFor(plan: Plan, identity: { column: string; value: string } | null) {
  const clauses = [`r."rowKind"='DATA'`];
  const params: unknown[] = [];
  const add = (sql: string, value: unknown) => { params.push(value); clauses.push(sql.replace("?", `$${params.length}`)); };
  if (identity) add(`${identity.column}=?`, identity.value);
  const filters: Record<string, string> = {
    product: `r."productType"`, collection: `r."deductionType"`, sheet: `r."sourceSheet"`,
    registerType: `i."registerType"`, agent: `r."salesAgent"`, group: `r."groupName"`,
  };
  for (const [key, value] of Object.entries(plan.filters)) add(`${filters[key]} ILIKE ?`, value);
  return { where: `WHERE ${clauses.join(" AND ")}`, params };
}

function citation(row: any, number: number) {
  return { number, rowId: Number(row.id), sourceSheet: String(row.sourceSheet), sourceRowNumber: Number(row.sourceRowNumber), registerType: String(row.registerType) };
}

async function evidence(where: string, params: unknown[]) {
  return prisma.$queryRawUnsafe<any[]>(
    `SELECT r."id",r."sourceSheet",r."sourceRowNumber",i."registerType" FROM "historical_register_rows" r JOIN "historical_register_imports" i ON i."id"=r."importId" ${where} ORDER BY i."committedAt" DESC,r."sourceSheet",r."sourceRowNumber" LIMIT ${MAX_EVIDENCE_ROWS}`,
    ...params,
  );
}

function valueText(value: unknown): string {
  if (value && typeof value === "object") return clean((value as { iso?: unknown; text?: unknown }).iso || (value as { text?: unknown }).text, 120);
  return clean(value, 120);
}
function normalizedHeader(value: unknown) { return valueText(value).replace(/[^A-Z0-9]/gi, "").toUpperCase(); }
function monthlyHeader(value: unknown, month: number, year?: number) {
  const label = valueText(value);
  const names = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
  if (!new RegExp(`^${names[month - 1]}(?:UARY|RUARY|CH|IL|E|Y|UST|TEMBER|OBER|EMBER)?(?:[\\\\s,/-]*${year || "\\d{4}"})?$`, "i").test(label)) return false;
  return !year || new RegExp(String(year)).test(label);
}
function safeSourceLabel(value: unknown) {
  const label = clean(value, 80);
  return /@|(?:\d[\d -]{7,}\d)/.test(label) ? "[redacted source value]" : label || "[blank]";
}
function monetary(value: string | undefined | null) {
  const normalized = (value || "").replace(/[^\d,.-]/g, "").replace(/,(?=\d{3}(?:\D|$))/g, "").replace(",", ".");
  const parsed = Number(normalized);
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= 10_000_000 ? parsed : null;
}

async function decryptedRows(where: string, params: unknown[]) {
  const countRows = await prisma.$queryRawUnsafe<any[]>(`SELECT COUNT(*)::int AS total FROM "historical_register_rows" r JOIN "historical_register_imports" i ON i."id"=r."importId" ${where}`, ...params);
  const total = Number(countRows[0]?.total || 0);
  if (total > MAX_DECRYPTED_ROWS) throw new Error(`This question matches ${total.toLocaleString()} historical DATA rows, above the ${MAX_DECRYPTED_ROWS.toLocaleString()} complete-analysis safety limit. Narrow the source-sheet filters; no partial answer was produced.`);
  const key = getBankDetailsEncryptionKey();
  if (!key) throw new Error("Historical-register encrypted storage is not configured.");
  const rows = await prisma.$queryRawUnsafe<any[]>(
    `SELECT r."id",r."sourceSheet",r."sourceRowNumber",r."rawPayloadCiphertext",i."registerType" FROM "historical_register_rows" r JOIN "historical_register_imports" i ON i."id"=r."importId" ${where} ORDER BY r."id"`,
    ...params,
  );
  return { total, rows: rows.map((row) => ({ ...row, rawPayload: JSON.parse(decryptBankValue(row.rawPayloadCiphertext, key)) })) };
}

function cacheKey(plan: Plan, question: string, hashes: string[]) {
  // Keep raw query text out of cache values/logs while preventing two different
  // local identifiers that redact to the same placeholder from sharing a key.
  const questionFingerprint = crypto.createHash("sha256").update(question).digest("hex");
  return crypto.createHash("sha256").update(JSON.stringify({ plan, questionFingerprint, hashes: hashes.sort() })).digest("hex");
}
function containsSourceText(value: unknown): boolean {
  if (typeof value === "string") return true;
  if (Array.isArray(value)) return value.some(containsSourceText);
  return Boolean(value && typeof value === "object" && Object.values(value as Record<string, unknown>).some(containsSourceText));
}

export async function askRegisterAi(question: string, mode: RegisterAiMode): Promise<RegisterAiAnswer> {
  const identity = identityFromQuestion(question);
  const plan = identity ? { intent: "RECORD_RESEARCHER" as Intent, metric: "records" as Metric, dimensions: [] as Dimension[], filters: {} } : await planRegisterQuestion(question, mode);
  if (identity && forcedIntent(mode) && mode !== "RECORD_RESEARCHER") throw new Error("An exact identifier lookup must use the Record researcher mode.");
  const importHashes = await prisma.$queryRawUnsafe<any[]>(`SELECT "contentHash" FROM "historical_register_imports" ORDER BY "id"`);
  // Record lookups can be identifier-specific. Never cache those result sets;
  // the TTL cache is exclusively for non-PII derived aggregate summaries.
  const key = cacheKey(plan, question, importHashes.map((item) => String(item.contentHash)));
  const { where, params } = whereFor(plan, identity);
  const cached = key ? responseCache.get(key) : undefined;
  if (cached && cached.expiresAt > Date.now()) {
    const citations = (await evidence(where, params)).map((row, index) => citation(row, index + 1));
    if (citations.length) return { answer: cached.answer, facts: cached.facts, provenance: cached.provenance, citations, plan };
  }
  const countRows = await prisma.$queryRawUnsafe<any[]>(`SELECT COUNT(*)::int AS total,COUNT(DISTINCT r."importId")::int AS imports FROM "historical_register_rows" r JOIN "historical_register_imports" i ON i."id"=r."importId" ${where}`, ...params);
  const total = Number(countRows[0]?.total || 0);
  const imports = Number(countRows[0]?.imports || 0);
  if (!total) throw new Error("No historical DATA rows match the approved retrieval plan, so there is no grounded answer.");
  const rows = await evidence(where, params);
  const citations = rows.map((row, index) => citation(row, index + 1));
  const facts: Record<string, unknown> = { matchingDataRows: total };
  let answer = "";

  if (plan.metric === "premium_stats") {
    const decrypted = await decryptedRows(where, params);
    const premiums = decrypted.rows.map((row) => {
      const headers = new Map<number, string>((row.rawPayload.headers || []).map((cell: any) => [Number(cell.column), normalizedHeader(cell.value)]));
      const values = (row.rawPayload.cells || []).filter((cell: any) => ["GRPREMIUM", "PREMIUM"].includes(headers.get(cell.column))).map((cell: any) => monetary(valueText(cell.cachedValue) || valueText(cell.value))).filter((value: number | null): value is number => value !== null);
      return values[0] ?? null;
    }).filter((value: number | null): value is number => value !== null);
    if (!premiums.length) throw new Error("Matching DATA rows contain no usable historical premium source cells, so there is no grounded premium answer.");
    const sum = premiums.reduce((a, b) => a + b, 0);
    facts.premiums = { rowsWithUsablePremium: premiums.length, sum, average: sum / premiums.length, minimum: Math.min(...premiums), maximum: Math.max(...premiums) };
    answer = `Historical source premium cells were usable on ${premiums.length.toLocaleString()} of ${decrypted.total.toLocaleString()} matching DATA rows. Their total is ${sum.toFixed(2)}, average ${(sum / premiums.length).toFixed(2)}, minimum ${Math.min(...premiums).toFixed(2)}, and maximum ${Math.max(...premiums).toFixed(2)}.`;
  } else if (plan.metric === "monthly_status") {
    const decrypted = await decryptedRows(where, params);
    const statuses = new Map<string, number>();
    for (const row of decrypted.rows) {
      const headers = new Map((row.rawPayload.headers || []).map((cell: any) => [cell.column, cell.value]));
      for (const cell of row.rawPayload.cells || []) {
        if (monthlyHeader(headers.get(cell.column), plan.month!, plan.year)) {
          const label = safeSourceLabel(valueText(cell.cachedValue) || valueText(cell.value));
          statuses.set(label, (statuses.get(label) || 0) + 1);
        }
      }
    }
    if (!statuses.size) throw new Error("No matching historical DATA rows contain that recognized source-sheet month column, so there is no grounded monthly answer.");
    facts.monthlySourceValues = Object.fromEntries(statuses);
    answer = `For the requested historical source-sheet month, ${decrypted.total.toLocaleString()} matching DATA rows were scanned completely. Source-cell value counts are ${[...statuses.entries()].map(([label, count]) => `${label}: ${count}`).join("; ")}.`;
  } else if (plan.metric === "quality" || plan.intent === "DATA_QUALITY") {
    const quality = await prisma.$queryRawUnsafe<any[]>(
      `SELECT COUNT(*)::int AS total,
        SUM(CASE WHEN r."salesAgent" IS NULL OR btrim(r."salesAgent")='' THEN 1 ELSE 0 END)::int AS missing_agent,
        SUM(CASE WHEN r."idNumber" IS NOT NULL AND btrim(r."idNumber")<>'' AND regexp_replace(r."idNumber",'\\s','','g') !~ '^\\d{13}$' THEN 1 ELSE 0 END)::int AS invalid_id,
        SUM(CASE WHEN COALESCE(r."validationFlags"::text,'') LIKE '%DUPLICATE_ID_NUMBER:%' THEN 1 ELSE 0 END)::int AS duplicate_id
       FROM "historical_register_rows" r JOIN "historical_register_imports" i ON i."id"=r."importId" ${where}`,
      ...params,
    );
    facts.quality = { missingSalesAgent: Number(quality[0]?.missing_agent || 0), malformedIdNumber: Number(quality[0]?.invalid_id || 0), duplicateIdFlags: Number(quality[0]?.duplicate_id || 0) };
    answer = `Historical DATA quality flags: ${facts.quality instanceof Object ? `${Number(quality[0]?.missing_agent || 0)} missing sales agent, ${Number(quality[0]?.invalid_id || 0)} malformed ID number, and ${Number(quality[0]?.duplicate_id || 0)} rows carrying a duplicate-ID source flag` : ""}.`;
  } else if (plan.metric === "records") {
    facts.recordsReturned = citations.length;
    answer = `Found ${total.toLocaleString()} matching historical DATA row(s). The ${citations.length} cited row(s) below are a bounded evidence sample; open a citation to inspect the retained source record.`;
  } else {
    const dimension = plan.dimensions[0];
    if (plan.metric === "distinct" && dimension) {
      const distinctRows = await prisma.$queryRawUnsafe<any[]>(
        `SELECT COUNT(DISTINCT ${columnByDimension[dimension]})::int AS total FROM "historical_register_rows" r JOIN "historical_register_imports" i ON i."id"=r."importId" ${where}`,
        ...params,
      );
      const distinct = Number(distinctRows[0]?.total || 0);
      facts.distinctValues = { count: distinct };
      answer = `Found exactly ${distinct.toLocaleString()} distinct historical source value(s) for ${dimension} across ${total.toLocaleString()} matching DATA rows.`;
    } else if (dimension) {
      const dimensions = plan.dimensions;
      const selections = dimensions.map((item) => `${columnByDimension[item]} AS "${item}"`).join(",");
      const groupsBy = dimensions.map((item) => columnByDimension[item]).join(",");
      const groups = await prisma.$queryRawUnsafe<any[]>(
        `SELECT ${selections},COUNT(*)::int AS count FROM "historical_register_rows" r JOIN "historical_register_imports" i ON i."id"=r."importId" ${where} GROUP BY ${groupsBy} ORDER BY count DESC NULLS LAST LIMIT 251`,
        ...params,
      );
      if (groups.length > 250) throw new Error("The requested breakdown has more than 250 groups. Narrow the filters; no incomplete breakdown was produced.");
      facts.breakdown = groups.map((group) => Object.fromEntries([...dimensions.map((item) => [item, safeSourceLabel(group[item])]), ["count", Number(group.count)]]));
      answer = `Found ${total.toLocaleString()} matching historical DATA row(s), broken down by ${dimensions.join(" and ")}: ${groups.map((group) => `${dimensions.map((item) => safeSourceLabel(group[item])).join(" / ")} (${Number(group.count)})`).join(", ")}.`;
    } else {
      answer = `Found exactly ${total.toLocaleString()} matching historical DATA row(s).`;
    }
  }
  const data: RegisterAiAnswer = {
    answer: `${answer} Dataset-query snapshot covers ${total.toLocaleString()} matching historical DATA row(s) across ${imports.toLocaleString()} immutable import(s). Source-row samples: [${citations.map((item) => item.number).join(", ")}]; samples provide retrieval provenance only and are not evidence of aggregate totals. Historical master-register source labels are archival evidence only; they do not establish current policy, collection, sale, earnings, or live operational status.`,
    facts, citations,
    provenance: { imports, dataRowsMatched: total, sampleOnly: citations.length < total, historicalNotice: "All figures are server-computed from retained historical DATA rows. Source-sheet labels and values are not live policy or collection state." },
    plan,
  };
  try {
    const generated = await synthesizeGroundedAnswer(data);
    data.answer = `${generated} This is historical master-register evidence, not live policy, collection, sales, earnings, or operational status.${data.provenance.sampleOnly ? " Citations are a bounded evidence sample." : ""}`;
  } catch {
    data.answer = `No generated answer was produced because Register AI synthesis was unavailable or invalid. The server-computed historical facts and validated source citations below remain available. ${data.answer}`;
    throw new RegisterAiSynthesisError("Register AI synthesis failed. Server-computed facts are shown, but no generated answer is available.", data);
  }
  // Never retain arbitrary source labels, contacts, names, or row provenance in
  // cache memory. Evidence is re-read for each response; only numeric derived
  // aggregates with immutable import hashes are cached.
  if (key && !containsSourceText(data.facts)) {
    responseCache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, answer: data.answer, facts: data.facts, provenance: data.provenance });
  }
  return data;
}