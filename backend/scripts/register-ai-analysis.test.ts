import assert from "node:assert/strict";
import {
  analyzeRegisters, captureImportSet, parseMinorUnits,
  setRegisterAiAnalysisDependenciesForTests,
} from "../src/services/register-ai/analysis";
import { ClarificationRequired, UnsupportedArchiveAmbiguity, type Plan } from "../src/services/register-ai/contracts";
import { resolveRegisterPlan } from "../src/services/register-ai/planner";
import { RegisterConversationCoordinator } from "../src/services/register-ai/conversations";
import { buildRegisterPresentation } from "../src/services/register-ai/presentation";

const imports = [{ id: 7, contentHash: "a".repeat(64), registerType: "LEGAL" as const, committedAt: "2024-01-01T00:00:00.000Z" }];
const plan = (metric: Plan["metric"], extra: Partial<Plan> = {}): Plan => ({
  intent: metric === "quality" ? "DATA_QUALITY" : metric === "records" ? "RECORD_RESEARCHER" : "REGISTER_ANALYST",
  metric, dimensions: [], filters: {}, registerTypes: [], ...extra,
});
const payload = (premium: unknown, headers: any[] = [{ column: 1, value: "PREMIUM" }]) => JSON.stringify({
  headers, cells: [{ column: 1, cachedValue: premium }],
});
const row = (id: number, rawPayloadCiphertext: string, more: Record<string, unknown> = {}) => ({
  id, sourceSheet: "__proto__", sourceRowNumber: id, registerType: "LEGAL", rawPayloadCiphertext,
  validationFlags: [], idNumber: null, salesAgent: "A", ...more,
});

function install(rows: any[]) {
  const seen: unknown[][] = [];
  setRegisterAiAnalysisDependenciesForTests({
    key: () => Buffer.from("test-only-key"),
    decrypt: (ciphertext) => ciphertext,
    query: async (sql, ...values) => {
      seen.push(values);
      assert.ok(values.some((value) => Array.isArray(value) && value.includes(7)), "every row query is pinned to snapshot import IDs");
      if (sql.includes(`COUNT(*)::int AS total`)) return [{ total: rows.length }];
      if (sql.includes(`sourceRowNumber",i."registerType"`)) return rows.slice(0, 10);
      const cursor = Number(values[values.length - 1] || 0);
      return rows.filter((item) => item.id > cursor).slice(0, 500);
    },
  });
  return seen;
}

async function main() {
  assert.equal(parseMinorUnits("1,234.56"), 123456n);
  assert.equal(parseMinorUnits(".50"), 50n);
  assert.equal(parseMinorUnits(1.001), null);
  assert.equal(parseMinorUnits("1,2,3.45"), null);
  assert.equal(parseMinorUnits(0), 0n);
  assert.equal(parseMinorUnits(null), null);
  assert.equal(parseMinorUnits("not money"), null);

  // Regression: complete aggregation is keyset-batched, not capped at 5,000.
  const seen = install(Array.from({ length: 5_001 }, (_, index) => row(index + 1, payload(index % 2 ? "1.25" : null))));
  const premium = await analyzeRegisters(plan("premium_stats", { premiumField: "PREMIUM" }), imports);
  assert.equal(premium.matchingDataRows, 5_001);
  assert.equal(premium.premium?.usable, 2_500);
  assert.equal(premium.premium?.missing, 2_501);
  assert.equal(premium.premium?.sum, "3125.00");
  // Eleven bounded keyset fetches cover 5,001 rows; this protects against both
  // a one-shot decrypted result array and the former hard 5,000-row ceiling.
  assert.equal(seen.filter((values) => typeof values.at(-1) === "number").length, 11);

  // An explicit field does not inspect/validate an unrelated duplicate field.
  install([row(1, payload(1.25, [{ column: 1, value: "PREMIUM" }, { column: 2, value: "GRPREMIUM" }, { column: 3, value: "GRPREMIUM" }]))]);
  assert.equal((await analyzeRegisters(plan("premium_stats", { premiumField: "PREMIUM" }), imports)).premium?.sum, "1.25");

  // Ambiguous explicit premium columns must ask, rather than pick a convenient one.
  install([row(1, payload("10.00", [{ column: 1, value: "PREMIUM" }, { column: 2, value: "GRPREMIUM" }]))]);
  await assert.rejects(() => analyzeRegisters(plan("premium_stats"), imports), ClarificationRequired);
  for (const [question, duplicateHeader] of [
    ["Total GRPREMIUM for product Widget", "GRPREMIUM"],
    ["Show monthly statuses for 2024-01 for product Widget", "2024-01"],
  ]) {
    install([row(1, payload("1", [{ column: 1, value: duplicateHeader }, { column: 2, value: duplicateHeader }]), { sourceSheet: "Annual Register" })]);
    const coordinator = new RegisterConversationCoordinator({
      captureImports: async () => imports,
      resolvePlan: resolveRegisterPlan,
      analyze: analyzeRegisters,
      quality: async () => ({ missingId: 0, malformedId: 0, duplicateIdFlags: 0, missingSalesAgent: 0 }),
      present: buildRegisterPresentation,
      generate: async value => ({ ...value, generated: true }),
    });
    const before = await coordinator.ask(301, "Count Legal rows for product Widget", "AUTO");
    for (const request of [question, `${question} for source sheet: Annual Register`]) {
      await assert.rejects(() => coordinator.ask(301, request, "AUTO", before.conversationId), (error: unknown) => {
        assert(error instanceof UnsupportedArchiveAmbiguity);
        assert.equal(error.retryable, false);
        assert(!(error instanceof ClarificationRequired), "within-sheet duplicates never advertise an impossible clarification");
        return true;
      });
    }
    const recovered = await coordinator.ask(301, "Count rows by product", "AUTO", before.conversationId);
    assert.equal(recovered.status, "complete", "a supported question can follow a terminal ambiguity without resetting the session");
    assert.deepEqual(recovered.result!.plan.filters, { product: "Widget" });
    assert.deepEqual(recovered.result!.plan.registerTypes, ["LEGAL"]);
    assert.equal(recovered.result!.plan.metric, "count", "failed analysis never overwrites the last approved scope");
  }

  // Monthly labels are raw source values (not money); a dangerous key stays an
  // ordinary array value and cannot alter an accumulator object's prototype.
  install([row(1, payload("__proto__", [{ column: 1, value: "2024-01-01" }]))]);
  const monthly = await analyzeRegisters(plan("monthly_status", { period: { start: "2024-01", end: "2024-02" } }), imports);
  assert.deepEqual(monthly.monthlyCoverage, [
    { month: "2024-01", present: 1, missingColumn: 0, blank: 0 },
    { month: "2024-02", present: 0, missingColumn: 1, blank: 0 },
  ]);
  assert.equal(monthly.monthly?.[0]?.status, "__proto__");
  install([row(1, payload("ACTIVE", [{ column: 1, value: { kind: "datetime", iso: "2024-01-01T00:00:00" } }]))]);
  assert.equal((await analyzeRegisters(plan("monthly_status", { period: { start: "2024-01", end: "2024-01" } }), imports)).monthly?.[0]?.count, 1, "retained Excel datetime headers retain their source month");
  install([row(1, payload("ACTIVE", [{ column: 1, value: "JAN" }]), { sourceSheet: "Annual Register" })]);
  const yearlessPlan = plan("monthly_status", { period: { start: "2024-01", end: "2024-01" } });
  let yearlessClarification: ClarificationRequired | undefined;
  try { await analyzeRegisters(yearlessPlan, imports); } catch (error) {
    assert(error instanceof ClarificationRequired);
    yearlessClarification = error;
  }
  assert(yearlessClarification?.pendingPlan);
  const resolvedYearless = await resolveRegisterPlan("source sheet: Annual Register", "AUTO", yearlessClarification.pendingPlan);
  const yearlessResult = await analyzeRegisters(resolvedYearless, imports);
  assert.equal(yearlessResult.monthly?.[0]?.month, "2024-01");
  assert.equal(yearlessResult.monthly?.[0]?.count, 1);
  assert(yearlessResult.caveats.some(caveat => caveat.includes("headers themselves do not establish that year")));
  let lookupQueries = 0;
  setRegisterAiAnalysisDependenciesForTests({ query: async () => { lookupQueries++; return []; } });
  await assert.rejects(() => analyzeRegisters(plan("records"), imports), ClarificationRequired);
  assert.equal(lookupQueries, 0, "unfiltered record research never queries unrelated archive rows");
  const caseQueries: string[] = [];
  setRegisterAiAnalysisDependenciesForTests({
    query: async (sql, ...values) => {
      caseQueries.push(sql);
      assert(sql.includes('LOWER(r."productType") = LOWER('), "natural filters use case-insensitive exact equality");
      assert(values.includes("wIdGeT"), "source values remain bound parameters, not interpolated SQL");
      if (sql.includes('COUNT(*)::int AS total')) return [{ total: "Widget".toLowerCase() === String(values.find(value => value === "wIdGeT")).toLowerCase() ? 1 : 0 }];
      if (sql.includes('SELECT DISTINCT')) return [{ id: 7 }];
      return [];
    },
  });
  assert.equal((await analyzeRegisters(plan("count", { filters: { product: "wIdGeT" } }), imports)).matchingDataRows, 1);
  assert.equal(caseQueries.length, 3);

  // No query starts once the coordinator deadline has elapsed.
  install([row(1, payload("1"))]);
  await assert.rejects(() => analyzeRegisters(plan("count"), imports, { deadline: Date.now() - 1 }), /timed out/);

  // An empty frozen import set is a valid empty archive and makes no row query.
  let emptyQueries = 0;
  setRegisterAiAnalysisDependenciesForTests({ query: async () => { emptyQueries++; return []; } });
  const empty = await analyzeRegisters(plan("count"), []);
  assert.equal(empty.matchingDataRows, 0);
  assert.equal(emptyQueries, 0);

  setRegisterAiAnalysisDependenciesForTests({
    query: async (sql) => {
      assert.match(sql, /historical_register_imports/);
      return [{ id: 7, contentHash: "a".repeat(64), registerType: "LEGAL", committedAt: "2024-01-01T00:00:00.000Z" }];
    },
  });
  assert.deepEqual(await captureImportSet(), imports);
  setRegisterAiAnalysisDependenciesForTests();
  console.log("register-ai analysis tests passed");
}
main().catch((error) => { console.error(error); process.exitCode = 1; });