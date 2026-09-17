/**
 * Opt-in live provider check, using only synthetic inputs and facts.
 * No database queries, customer records, writes, or credential output.
 */
import assert from "node:assert/strict";
import { getRegisterAiStatus } from "../src/services/register-ai/service";
import { resolveRegisterPlan } from "../src/services/register-ai/planner";
import { buildRegisterPresentation, generateRegisterAnswer } from "../src/services/register-ai/presentation";
import type { AnalysisFacts } from "../src/services/register-ai/contracts";

async function run() {
  if (!process.argv.includes("--live")) throw new Error("Pass --live to authorize a small number of billable provider requests.");
  const status = getRegisterAiStatus();
  assert.equal(status.provider, "Grok (xAI)");
  assert.equal(status.configured, true);
  const count = await resolveRegisterPlan("How many records?", "REGISTER_ANALYST");
  assert.equal(count.intent, "REGISTER_ANALYST");
  assert.equal(count.metric, "count");
  const quality = await resolveRegisterPlan("Find duplicates and missing fields", "DATA_QUALITY");
  assert.equal(quality.metric, "quality");
  const lookup = await resolveRegisterPlan("Find record", "RECORD_RESEARCHER");
  assert.equal(lookup.metric, "records");
  const facts: AnalysisFacts = {
    matchingDataRows: 42, recordsReturned: 1,
    imports: [{ id: 1, contentHash: "synthetic-only", registerType: "LEGAL", committedAt: "2025-01-01T00:00:00.000Z" }],
    citations: [{ number: 1, rowId: 1, sourceSheet: "SYNTHETIC", sourceRowNumber: 2, registerType: "LEGAL" }],
    quality: { missingId: 0, malformedId: 0, duplicateIdFlags: 0, missingSalesAgent: 0 },
    breakdown: [], caveats: [],
  };
  const generated = await generateRegisterAnswer(buildRegisterPresentation(count, facts));
  assert(generated.directAnswer.includes("42") && generated.generated);
  console.log(`PASS: live ${status.provider} (${getRegisterAiStatus().model}) — analyst, quality, researcher planning and validated synthesis. Synthetic data only; no database access.`);
}

run().catch((error) => {
  console.error(error instanceof Error ? error.message : "Live provider verification failed.");
  process.exitCode = 1;
});