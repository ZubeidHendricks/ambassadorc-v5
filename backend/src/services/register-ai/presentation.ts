import { registerAiProvider, providerHttpError } from "./provider";
import { discoverXaiModel, xaiRequest } from "./xai";
import type { AnalysisFacts, ChartSpec, Plan, Presentation, TableSpec } from "./contracts";

const MAX_CHART_CATEGORIES = 12;
const MODEL_TIMEOUT_MS = 12_000;
let presentationFetch: typeof fetch = fetch;

/** Test seam only. Production uses native fetch or the managed xAI connector. */
export function setRegisterAiPresentationFetchForTests(transport?: typeof fetch) {
  presentationFetch = transport || fetch;
}

function text(value: unknown, maximum = 100): string {
  return typeof value === "string" ? value.replace(/[\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, maximum) : "";
}

function display(value: unknown): string {
  const result = text(value, 80);
  return !result || /@|\b\d[\d ()-]{7,}\d\b|\b(?:ignore|instruction|system prompt|assistant)\b/i.test(result) ? "[redacted value]" : result;
}

function integer(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

/** Decimal strings are converted only for chart grouping, never through float arithmetic. */
function minor(value: string | undefined): bigint | undefined {
  const match = (value || "").match(/^(\d+)(?:\.(\d{1,2}))?$/);
  return match ? BigInt(match[1]) * 100n + BigInt((match[2] || "").padEnd(2, "0")) : undefined;
}

function decimal(value: bigint): string {
  return `${value / 100n}.${String(value % 100n).padStart(2, "0")}`;
}

function scopeFor(plan: Plan): string {
  const registers = plan.registerTypes.map((item) => item === "LEGAL" ? "Legal" : "LifeSaver 24").join(" and ");
  const filters = Object.entries(plan.filters).map(([key, value]) => `${key}: ${display(value)}`);
  return `Registers: ${registers}${filters.length ? `; filters: ${filters.join(", ")}` : ""}`;
}

function periodFor(plan: Plan): string | undefined {
  return plan.period ? plan.period.start === plan.period.end ? plan.period.start : `${plan.period.start} to ${plan.period.end}` : undefined;
}

function breakdownTable(facts: AnalysisFacts): TableSpec | undefined {
  if (!facts.breakdown.length) return undefined;
  const dimensions = Math.max(...facts.breakdown.map((item) => item.labels.length), 1);
  const columns: TableSpec["columns"] = Array.from({ length: dimensions }, (_, index) => ({
    key: `category${index + 1}`, label: dimensions === 1 ? "Category" : `Category ${index + 1}`, unit: "text",
  }));
  columns.push({ key: "count", label: "Rows", unit: "rows" });
  if (facts.breakdown.some((item) => item.premium)) columns.push(
    { key: "premiumSum", label: "Premium total", unit: "ZAR" },
    { key: "premiumUsable", label: "Usable values", unit: "rows" },
    { key: "premiumMissing", label: "Missing values", unit: "rows" },
    { key: "premiumInvalid", label: "Invalid values", unit: "rows" },
  );
  return {
    id: "breakdown", title: "Exact server-computed breakdown",
    columns,
    rows: facts.breakdown.map((item) => {
      const row: Record<string, string | number | null> = { count: integer(item.count) };
      item.labels.forEach((label, index) => { row[`category${index + 1}`] = display(label); });
      if (columns.some((column) => column.key === "premiumSum")) row.premiumSum = item.premium?.sum || null;
      if (item.premium) {
        row.premiumUsable = item.premium.usable;
        row.premiumMissing = item.premium.missing;
        row.premiumInvalid = item.premium.invalid;
      }
      return row;
    }),
  };
}

function monthlyTable(facts: AnalysisFacts): TableSpec | undefined {
  if (!facts.monthly?.length) return undefined;
  const rows = [...facts.monthly].sort((a, b) => a.month.localeCompare(b.month) || a.registerType.localeCompare(b.registerType) || a.status.localeCompare(b.status));
  return {
    id: "monthly-statuses", title: "Monthly status counts",
    columns: [
      { key: "month", label: "Month", unit: "text" }, { key: "register", label: "Register", unit: "text" },
      { key: "status", label: "Status", unit: "text" }, { key: "count", label: "Rows", unit: "rows" },
    ],
    rows: rows.map((item) => ({ month: text(item.month, 7), register: item.registerType === "LEGAL" ? "Legal" : "LifeSaver 24", status: display(item.status), count: integer(item.count) })),
  };
}

function qualityTable(facts: AnalysisFacts): TableSpec {
  return {
    id: "data-quality", title: "Data-quality flags",
    columns: [{ key: "flag", label: "Flag", unit: "text" }, { key: "count", label: "Rows", unit: "rows" }],
    rows: [
      ["Missing ID", facts.quality.missingId], ["Malformed ID", facts.quality.malformedId],
      ["Duplicate ID flags", facts.quality.duplicateIdFlags], ["Missing sales agent", facts.quality.missingSalesAgent],
    ].map(([flag, count]) => ({ flag: String(flag), count: integer(count) })),
  };
}

function premiumTable(facts: AnalysisFacts): TableSpec | undefined {
  if (!facts.premium) return undefined;
  return {
    id: "premium-summary", title: `${facts.premium.field} summary`,
    columns: [{ key: "measure", label: "Measure", unit: "text" }, { key: "value", label: "Value", unit: "ZAR" }, { key: "rows", label: "Rows", unit: "rows" }],
    rows: [
      ["Total", facts.premium.sum], ["Average", facts.premium.average], ["Minimum", facts.premium.minimum],
      ["Maximum", facts.premium.maximum], ["Zero values", String(integer(facts.premium.zero))],
    ].map(([measure, value]) => measure === "Zero values"
      ? { measure, value: null, rows: integer(facts.premium.zero) }
      : { measure, value: value === null ? null : String(value), rows: null }),
  };
}

function citationTable(facts: AnalysisFacts): TableSpec | undefined {
  if (!facts.citations.length) return undefined;
  return {
    id: "source-citations", title: "Source-row retrieval citations",
    columns: [{ key: "citation", label: "Citation", unit: "text" }, { key: "sourceRow", label: "Source row", unit: "rows" }, { key: "register", label: "Register", unit: "text" }],
    rows: facts.citations.map((item) => ({ citation: `[${integer(item.number)}]`, sourceRow: integer(item.sourceRowNumber), register: item.registerType === "LEGAL" ? "Legal" : "LifeSaver 24" })),
  };
}

function qualityChart(plan: Plan, table?: TableSpec): ChartSpec | undefined {
  if (plan.metric !== "quality" || !plan.chart || !table) return undefined;
  return {
    id: "quality-flags-chart", title: "Data-quality flags", kind: "bar", scope: scopeFor(plan), period: periodFor(plan),
    unit: "rows", tableId: table.id, categoryKey: "flag", series: [{ key: "count", label: "Rows" }],
  };
}

function categoricalChart(plan: Plan, facts: AnalysisFacts, table?: TableSpec): { chart: ChartSpec; table: TableSpec } | undefined {
  if ((plan.metric === "records") || plan.metric === "quality" || plan.chart === "line" || !table || !facts.breakdown.length || plan.dimensions.includes("salesAgent")) return undefined;
  // Values remain in the accessible table only. A chart is omitted when an
  // exact safe top-N representation cannot be made.
  const asStacked = (plan.chart === "stacked-bar" || (!plan.chart && plan.dimensions.includes("registerType"))) && facts.breakdown.every((item) => item.labels.length >= 2);
  const premium = plan.metric === "premium_stats";
  const measure = premium ? `${facts.premium?.field || "Premium"} total` : "Rows";
  const seriesLabels = asStacked ? [...new Set(facts.breakdown.map((item) => display(item.labels[1])))].sort() : [measure];
  if (seriesLabels.some((item) => item === "[redacted value]") || seriesLabels.length > 8) return undefined;
  const categories = new Map<string, Record<string, string | number | bigint | null>>();
  const keys = new Map(seriesLabels.map((label, index) => [label, asStacked ? `series${index + 1}` : "count"]));
  for (const item of facts.breakdown) {
    const category = display(item.labels[0]);
    const series = asStacked ? display(item.labels[1]) : measure;
    const key = keys.get(series);
    if (category === "[redacted value]" || !key) return undefined;
    const row = categories.get(category) || { category };
    if (premium) {
      const value = minor(item.premium?.sum);
      if (value === undefined) return undefined;
      row[key] = (typeof row[key] === "bigint" ? row[key] : 0n) + value;
    } else row[key] = integer(row[key]) + integer(item.count);
    categories.set(category, row);
  }
  const ordered = [...categories.values()].sort((a, b) => {
    const sum = (row: Record<string, string | number | bigint | null>) => [...keys.values()].reduce((total, key) => premium ? total + (typeof row[key] === "bigint" ? row[key] as bigint : 0n) : total + BigInt(integer(row[key])), 0n);
    const difference = sum(b) - sum(a);
    return difference === 0n ? String(a.category).localeCompare(String(b.category)) : difference > 0n ? 1 : -1;
  });
  const shown = ordered.length > MAX_CHART_CATEGORIES ? ordered.slice(0, MAX_CHART_CATEGORIES - 1) : ordered;
  if (ordered.length > MAX_CHART_CATEGORIES) {
    const other: Record<string, string | number | bigint | null> = { category: "Other" };
    for (const key of keys.values()) other[key] = ordered.slice(MAX_CHART_CATEGORIES - 1).reduce((total, row) => premium
      ? total + (typeof row[key] === "bigint" ? row[key] as bigint : 0n) : total + BigInt(integer(row[key])), 0n);
    shown.push(other);
  }
  if (shown.some(row => Object.values(row).some(value => typeof value === "bigint" && value > BigInt(Number.MAX_SAFE_INTEGER)))) return undefined;
  const chartTable: TableSpec = {
    id: "breakdown-chart-data", title: "Chart data (exact displayed categories)",
    columns: [{ key: "category", label: "Category", unit: "text" }, ...seriesLabels.map((label) => ({ key: keys.get(label)!, label, unit: premium ? "ZAR" as const : "rows" as const }))],
    rows: shown.map((row) => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, typeof value === "bigint" ? premium ? decimal(value) : Number(value) : value]))),
  };
  return {
    table: chartTable,
    chart: {
      id: "breakdown-chart", title: premium ? `${facts.premium?.field || "Premium"} totals by category` : "Rows by category", kind: asStacked ? "stacked-bar" : "bar",
      scope: scopeFor(plan), period: periodFor(plan), unit: premium ? "ZAR" : "rows", tableId: chartTable.id, categoryKey: "category",
      series: seriesLabels.map((label) => ({ key: keys.get(label)!, label })),
    },
  };
}

function monthlyChart(plan: Plan, facts: AnalysisFacts, table?: TableSpec): { chart: ChartSpec; table: TableSpec } | undefined {
  if (plan.metric !== "monthly_status" || !table || !facts.monthly?.length) return undefined;
  const labels = [...new Set(facts.monthly.map((item) => `${item.registerType === "LEGAL" ? "Legal" : "LifeSaver 24"} — ${display(item.status)}`))].sort();
  if (labels.some((item) => item.includes("[redacted value]")) || labels.length > 8) return undefined;
  const keys = new Map(labels.map((label, index) => [label, `series${index + 1}`]));
  const pivot = new Map<string, Record<string, string | number | null>>();
  const actual = new Set<string>();
  for (const item of facts.monthly) {
    const month = text(item.month, 7);
    const label = `${item.registerType === "LEGAL" ? "Legal" : "LifeSaver 24"} — ${display(item.status)}`;
    const key = keys.get(label);
    if (!month || !key) continue;
    const row = pivot.get(month) || { month };
    row[key] = integer(row[key]) + integer(item.count);
    pivot.set(month, row);
    actual.add(month);
  }
  const coverage = new Map((facts.monthlyCoverage || []).map((item) => [text(item.month, 7), item]));
  const months: string[] = [];
  if (plan.period) {
    const [startYear, startMonth] = plan.period.start.split("-").map(Number);
    const [endYear, endMonth] = plan.period.end.split("-").map(Number);
    let year = startYear;
    let month = startMonth;
    while (year < endYear || (year === endYear && month <= endMonth)) {
      months.push(`${year}-${String(month).padStart(2, "0")}`);
      if (month === 12) { month = 1; year += 1; } else month += 1;
    }
  } else months.push(...actual);
  for (const month of months) {
    const row = pivot.get(month) || { month };
    const sourceCoverage = coverage.get(month);
    const complete = Boolean(sourceCoverage && integer(sourceCoverage.present) > 0 && integer(sourceCoverage.missingColumn) === 0 && integer(sourceCoverage.blank) === 0);
    for (const key of keys.values()) if (row[key] === undefined) row[key] = complete ? 0 : null;
    pivot.set(month, row);
  }
  const chartTable: TableSpec = {
    id: "monthly-status-chart-data", title: "Monthly status chart data",
    columns: [{ key: "month", label: "Month", unit: "text" }, ...labels.map((label) => ({ key: keys.get(label)!, label, unit: "rows" as const }))],
    rows: [...pivot.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, row]) => row),
  };
  return {
    table: chartTable,
    chart: {
      id: "monthly-status-chart", title: "Monthly status counts", kind: "line", scope: scopeFor(plan),
      period: periodFor(plan), unit: "rows", tableId: chartTable.id, categoryKey: "month",
      series: labels.map((label) => ({ key: keys.get(label)!, label })),
    },
  };
}

function directAnswer(plan: Plan, facts: AnalysisFacts, scope: string): string {
  const total = integer(facts.matchingDataRows).toLocaleString();
  if (plan.metric === "premium_stats" && facts.premium) return `${facts.premium.usable.toLocaleString()} usable ${facts.premium.field} value(s) match the requested historical scope; total: R ${facts.premium.sum}, average: ${facts.premium.average === null ? "not available" : `R ${facts.premium.average}`}, minimum: ${facts.premium.minimum === null ? "not available" : `R ${facts.premium.minimum}`}, maximum: ${facts.premium.maximum === null ? "not available" : `R ${facts.premium.maximum}`}, and zero values: ${integer(facts.premium.zero).toLocaleString()}.`;
  if (plan.metric === "distinct") return `${integer(facts.distinctCount).toLocaleString()} distinct value(s) match the requested historical scope.`;
  if (plan.metric === "records") return `${integer(facts.recordsReturned).toLocaleString()} bounded source-row record(s) were returned for the requested historical scope.`;
  if (plan.metric === "quality") return `Data-quality flags are shown for ${total} matching retained historical row(s).`;
  if (plan.metric === "monthly_status") return `Monthly status counts are shown for ${total} matching retained historical row(s).`;
  return `${total} retained historical DATA row(s) match the requested scope (${scope}).`;
}

/** Builds a fully deterministic presentation from server-computed facts only. */
export function buildRegisterPresentation(plan: Plan, facts: AnalysisFacts): Presentation {
  const scope = scopeFor(plan);
  const tables: TableSpec[] = [];
  const breakdown = breakdownTable(facts);
  const monthly = monthlyTable(facts);
  if (breakdown) tables.push(breakdown);
  if (monthly) tables.push(monthly);
  if (facts.premium) tables.push(premiumTable(facts)!);
  const reviewedQuality = plan.metric === "quality" || facts.qualityReviewed;
  const quality = reviewedQuality ? qualityTable(facts) : undefined;
  if (quality) tables.push(quality);
  const citations = citationTable(facts);
  if (citations) tables.push(citations);
  const charts: ChartSpec[] = [];
  const qualityBar = qualityChart(plan, quality);
  if (qualityBar) charts.push(qualityBar);
  const category = categoricalChart(plan, facts, breakdown);
  if (category) {
    tables.push(category.table);
    charts.push(category.chart);
  }
  const line = monthlyChart(plan, facts, monthly);
  if (line) {
    tables.push(line.table);
    charts.push(line.chart);
  }

  const observations: string[] = [];
  if (facts.breakdown.length) observations.push(`The exact breakdown contains ${facts.breakdown.length.toLocaleString()} category group(s).`);
  if (facts.breakdown.length) {
    const ranked = [...facts.breakdown].sort((a, b) => integer(b.count) - integer(a.count));
    const label = ranked[0].labels.map(display).join(" / ");
    if (!label.includes("[redacted value]")) observations.push(`${label} has the most rows in a single group: ${integer(ranked[0].count).toLocaleString()}${ranked.length > 1 ? `, ${integer(ranked[0].count) - integer(ranked[1].count)} more than the next group` : ""}.`);
  }
  if (facts.premium) observations.push(`${facts.premium.usable.toLocaleString()} usable ${facts.premium.field} value(s); ${facts.premium.missing.toLocaleString()} missing, ${facts.premium.invalid.toLocaleString()} invalid, and ${facts.premium.zero.toLocaleString()} zero value(s).`);
  if (facts.qualityReviewed || plan.metric === "quality") observations.push(`Quality review found ${integer(facts.quality.missingId).toLocaleString()} missing ID, ${integer(facts.quality.malformedId).toLocaleString()} malformed ID, ${integer(facts.quality.duplicateIdFlags).toLocaleString()} duplicate-ID flag(s), and ${integer(facts.quality.missingSalesAgent).toLocaleString()} missing sales-agent value(s).`);
  if (facts.monthlyCoverage?.length) observations.push(`Monthly coverage was checked across ${facts.monthlyCoverage.length.toLocaleString()} month(s).`);
  const coverageCaveats = (facts.monthlyCoverage || []).filter((item) => integer(item.missingColumn) || integer(item.blank))
    .map((item) => `${text(item.month, 7)}: ${integer(item.missingColumn)} missing column(s), ${integer(item.blank)} blank value(s).`);
  const caveats = [...new Set([...facts.caveats.map((item) => text(item, 220)).filter(Boolean), ...coverageCaveats])];
  if (facts.breakdown.length && !category) caveats.push("The complete breakdown is available in the table; a chart was omitted because its categories or numeric range could not be safely displayed.");
  if (facts.breakdown.length > MAX_CHART_CATEGORIES && category) caveats.push("The chart groups smaller categories into Other; the complete breakdown remains in the table.");
  if (reviewedQuality) caveats.push("Duplicate-ID figures count rows carrying preserved import-time flags, not distinct customers or newly detected cross-import duplicates. Missing and malformed IDs are separate checks.");
  if (facts.monthly?.length && !line) caveats.push("The complete monthly result is available in the table; a chart was omitted because its series could not be safely displayed.");
  const kpis: Presentation["kpis"] = [{ label: "Matching rows", value: integer(facts.matchingDataRows).toLocaleString(), unit: "rows" }];
  if (facts.premium) {
    kpis.push({ label: `${facts.premium.field} total`, value: facts.premium.sum, unit: "ZAR" });
    if (facts.premium.average !== null) kpis.push({ label: `${facts.premium.field} average`, value: facts.premium.average, unit: "ZAR" });
    if (facts.premium.minimum !== null) kpis.push({ label: `${facts.premium.field} minimum`, value: facts.premium.minimum, unit: "ZAR" });
    if (facts.premium.maximum !== null) kpis.push({ label: `${facts.premium.field} maximum`, value: facts.premium.maximum, unit: "ZAR" });
    kpis.push({ label: "Zero values", value: integer(facts.premium.zero).toLocaleString(), unit: "rows" });
  }
  if (plan.metric === "distinct" && facts.distinctCount !== undefined) kpis.push({ label: "Distinct values", value: integer(facts.distinctCount).toLocaleString(), unit: "rows" });
  return {
    directAnswer: directAnswer(plan, facts, scope), observations, caveats,
    suggestions: plan.metric === "count" || plan.metric === "premium_stats"
      ? ["Break down the result by product", "Compare both registers", ...(plan.dimensions.length ? ["Show the result as a chart"] : [])]
      : plan.metric === "monthly_status"
        ? ["Compare both registers", "Show the result as a chart"]
        : plan.metric === "quality"
          ? ["Show the result as a chart", "Only Legal", "Only LifeSaver 24"]
          : ["Only Legal", "Only LifeSaver 24"],
    kpis, tables, charts, generated: false,
  };
}

type ModelLayout = { direct: string; observations: string[]; caveats: string[]; suggestions: string[] };
const CONNECTIVE_WORDS = new Set(["here", "are", "the", "verified", "historical", "results", "result", "below", "in", "this", "view", "for", "requested", "scope", "comparison", "shows", "also", "note", "please", "consider", "next", "you", "can", "review", "and", "then"]);

function safeInline(value: unknown, reference: string): boolean {
  if (typeof value !== "string" || value.length > 140 || (value.match(/\{\{[A-Z]_\d+\}\}/g) || []).length !== 1 || !value.includes(`{{${reference}}}`)) return false;
  const connective = value.replace(`{{${reference}}}`, " ").replace(/[,:;.?!-]/g, " ").trim().toLowerCase();
  return connective.split(/\s+/).filter(Boolean).every((word) => CONNECTIVE_WORDS.has(word));
}

function validateLayout(value: unknown, available: { observations: string[]; caveats: string[]; suggestions: string[] }): ModelLayout {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Register presentation provider returned an invalid response.");
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some((key) => !["direct", "observations", "caveats", "suggestions"].includes(key))) throw new Error("Register presentation provider returned unsupported content.");
  const asInline = (key: "observations" | "caveats" | "suggestions", allowed: string[]) => {
    const list = input[key];
    if (!Array.isArray(list) || list.length !== allowed.length || list.some((item) => typeof item !== "string") || new Set(list.map((item) => item.match(/\{\{([A-Z]_\d+)\}\}/)?.[1])).size !== list.length || list.some((item) => !allowed.some((id) => safeInline(item, id)))) {
      throw new Error("Register presentation provider returned unsupported fact references.");
    }
    const ids = list.map((item) => (item as string).match(/\{\{([A-Z]_\d+)\}\}/)?.[1]!);
    if (new Set(ids).size !== allowed.length || ids.some((id) => !allowed.includes(id))) throw new Error("Register presentation provider omitted or repeated a required fact.");
    return list as string[];
  };
  if (!safeInline(input.direct, "D_1")) throw new Error("Register presentation provider returned unsupported prose.");
  return { direct: input.direct as string, observations: asInline("observations", available.observations), caveats: asInline("caveats", available.caveats), suggestions: asInline("suggestions", available.suggestions) };
}

/** Optional prose layout generation. It receives opaque reference IDs only, never labels, values, facts, or questions. */
export async function generateRegisterAnswer(presentation: Presentation): Promise<Presentation> {
  const provider = registerAiProvider();
  const configured = provider.connector === "xai" || Boolean(provider.baseUrl && provider.apiKey);
  if (!configured) throw Object.assign(new Error(`Register presentation provider failure: ${provider.setupMessage}`), { statusCode: 503 });
  const available = {
    observations: presentation.observations.map((_, index) => `O_${index + 1}`),
    caveats: presentation.caveats.map((_, index) => `C_${index + 1}`),
    suggestions: presentation.suggestions.map((_, index) => `S_${index + 1}`),
  };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), MODEL_TIMEOUT_MS);
  try {
    const usingXai = provider.connector === "xai";
    const model = usingXai ? await discoverXaiModel(controller.signal) : provider.model;
    const transport = usingXai ? xaiRequest : presentationFetch;
    const response = await transport(usingXai ? "/v1/chat/completions" : `${provider.baseUrl!.replace(/\/$/, "")}/chat/completions`, {
      method: "POST", signal: controller.signal,
      headers: usingXai ? { "Content-Type": "application/json" } : { Authorization: `Bearer ${provider.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model, temperature: 0, ...(usingXai ? { max_completion_tokens: 2000 } : { max_tokens: 2000 }),
        response_format: usingXai ? { type: "json_schema", json_schema: { name: "register_presentation_layout", strict: true, schema: {
          type: "object", additionalProperties: false, required: ["direct", "observations", "caveats", "suggestions"],
          properties: {
            direct: { type: "string" },
            observations: { type: "array", items: { type: "string" } },
            caveats: { type: "array", items: { type: "string" } },
            suggestions: { type: "array", items: { type: "string" } },
          },
        } } } : { type: "json_object" },
        messages: [
          { role: "system", content: "Return only the specified JSON layout. Every string must contain exactly one supplied {{REFERENCE}} token. Around it, use only safe connective words: here, are, the, verified, historical, results, result, below, in, this, view, for, requested, scope, comparison, shows, also, note, please, consider, next, you, can, review, and, then. Select every supplied opaque reference exactly once. Do not write facts, numbers, labels, values, causes, statuses, chart data, or customer-question content." },
          { role: "user", content: JSON.stringify({ opaqueReferences: available, directAnswerReference: "D_1" }) },
        ],
      }),
    });
    if (!response.ok) throw providerHttpError(provider.name, response.status);
    const body = await response.json() as { choices?: Array<{ message?: { content?: unknown } }> };
    const content = body.choices?.[0]?.message?.content;
    if (typeof content !== "string" || content.length > 20_000) throw new Error("Register presentation provider returned an invalid response.");
    const layout = validateLayout(JSON.parse(content), available);
    const resolve = (inline: string, values: string[]) => {
      const id = inline.match(/\{\{([A-Z]_\d+)\}\}/)?.[1]!;
      const index = Number(id.slice(2)) - 1;
      return inline.replace(`{{${id}}}`, values[index]);
    };
    return {
      ...presentation,
      directAnswer: resolve(layout.direct, [presentation.directAnswer]),
      observations: layout.observations.map((item) => resolve(item, presentation.observations)),
      caveats: layout.caveats.map((item) => resolve(item, presentation.caveats)),
      suggestions: layout.suggestions.map((item) => resolve(item, presentation.suggestions)),
      generated: true,
    };
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw Object.assign(new Error(`${provider.name} presentation timed out. Please try again.`), { statusCode: 504 });
    if (error instanceof SyntaxError) throw new Error("Register presentation provider returned malformed JSON.");
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}