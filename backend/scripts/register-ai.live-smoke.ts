/**
 * Opt-in live provider check, using only synthetic inputs and facts.
 * No database queries, customer records, writes, or credential output.
 */
import assert from "node:assert/strict";
import { getRegisterAiStatus, planRegisterQuestion, synthesizeGroundedAnswer } from "../src/services/register-ai/service";

async function run() {
  if (!process.argv.includes("--live")) throw new Error("Pass --live to authorize a small number of billable provider requests.");
  const status = getRegisterAiStatus();
  assert.equal(status.provider, "Grok (xAI)");
  assert.equal(status.configured, true);
  const count = await planRegisterQuestion("How many records?", "REGISTER_ANALYST");
  assert.equal(count.intent, "REGISTER_ANALYST");
  assert.equal(count.metric, "count");
  const quality = await planRegisterQuestion("Find duplicates and missing fields", "DATA_QUALITY");
  assert.equal(quality.metric, "quality");
  const lookup = await planRegisterQuestion("Find record", "RECORD_RESEARCHER");
  assert.equal(lookup.metric, "records");
  const answer = await synthesizeGroundedAnswer({
    answer: "",
    facts: { matchingDataRows: 42, recordsReturned: 1 },
    citations: [{ number: 1, rowId: 1, sourceSheet: "SYNTHETIC", sourceRowNumber: 2, registerType: "LEGAL" }],
    provenance: { imports: 1, dataRowsMatched: 42, sampleOnly: true, historicalNotice: "Synthetic fixture only" },
    plan: count,
  });
  assert(answer.includes("42") && answer.includes("[1]"));
  console.log(`PASS: live ${status.provider} (${getRegisterAiStatus().model}) — analyst, quality, researcher planning and validated synthesis. Synthetic data only; no database access.`);
}

run().catch((error) => {
  console.error(error instanceof Error ? error.message : "Live provider verification failed.");
  process.exitCode = 1;
});