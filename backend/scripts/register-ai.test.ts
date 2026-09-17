import assert from "node:assert/strict";
import { RegisterConversationCoordinator, type CoordinatorTools } from "../src/services/register-ai/conversations";
import { ClarificationRequired, type AnalysisFacts, type ImportRef, type Plan, type Presentation } from "../src/services/register-ai/contracts";
import { resolveRegisterPlan } from "../src/services/register-ai/planner";
import { buildRegisterPresentation, generateRegisterAnswer, setRegisterAiPresentationFetchForTests } from "../src/services/register-ai/presentation";
import { setXaiTransportForTests } from "../src/services/register-ai/xai";

const importSet: ImportRef[] = [{
  id: 7, contentHash: "synthetic-import-hash", registerType: "LEGAL", committedAt: "2025-01-02T00:00:00.000Z",
}];

function plan(overrides: Partial<Plan> = {}): Plan {
  return {
    intent: "REGISTER_ANALYST", metric: "count", dimensions: ["productType"], filters: {},
    registerTypes: ["LEGAL"], chart: "bar", ...overrides,
  };
}

function facts(matchingDataRows = 3): AnalysisFacts {
  return {
    matchingDataRows, imports: importSet.map((item) => ({ ...item })), citations: matchingDataRows ? [{
      number: 1, rowId: 42, sourceSheet: "Synthetic register", sourceRowNumber: 9, registerType: "LEGAL",
    }] : [],
    quality: { missingId: 1, malformedId: 0, duplicateIdFlags: 1, missingSalesAgent: 0 },
    breakdown: matchingDataRows ? [{ labels: ["LifeSaver"], count: matchingDataRows }] : [],
    caveats: [],
  };
}

function presentation(): Presentation {
  return {
    directAnswer: "Server-computed result.", observations: ["Verified observation"], caveats: [],
    suggestions: ["Show a chart"], kpis: [{ label: "Matching rows", value: "3", unit: "rows" }],
    tables: [], charts: [{
      id: "chart", title: "Synthetic chart", kind: "bar", scope: "Synthetic", unit: "rows",
      tableId: "table", categoryKey: "category", series: [{ key: "count", label: "Rows" }],
    }],
    generated: false,
  };
}

function tools(overrides: Partial<CoordinatorTools> = {}): CoordinatorTools {
  return {
    captureImports: async () => importSet.map((item) => ({ ...item })),
    resolvePlan: async () => plan(),
    analyze: async () => facts(),
    quality: async () => facts().quality,
    present: () => presentation(),
    generate: async (value) => ({ ...value, directAnswer: `Generated: ${value.directAnswer}`, generated: true }),
    ...overrides,
  };
}

async function coordinatorTests() {
  const scopedAnalyses: Plan[] = [];
  const scopedCoordinator = new RegisterConversationCoordinator(tools({
    resolvePlan: resolveRegisterPlan,
    analyze: async (approved) => { scopedAnalyses.push(structuredClone(approved)); return facts(); },
    present: buildRegisterPresentation,
  }));
  const scopedFirst = await scopedCoordinator.ask(101, "Count Legal rows for product: Widget", "AUTO");
  const emitted = scopedFirst.result!.presentation.suggestions;
  let scopedLatest = scopedFirst;
  for (let step = 0; step < 2; step++) {
    const suggestion = step === 0 ? emitted[0] : scopedLatest.result!.presentation.suggestions.find(value => value === "Show the result as a chart")!;
    const followup = await scopedCoordinator.ask(101, suggestion, "AUTO", scopedFirst.conversationId);
    assert.equal(followup.status, "complete");
    assert.equal(followup.conversationId, scopedFirst.conversationId);
    scopedLatest = followup;
  }
  assert(scopedAnalyses.every(value => value.filters.product === "Widget" && value.registerTypes.join() === "LEGAL" && value.metric === "count"),
    "the coordinator passes the complete Legal/product scope to analysis for exact UI suggestions");
  assert.deepEqual(scopedAnalyses[1].dimensions, ["productType"]);
  assert.deepEqual(scopedAnalyses[2], { ...scopedAnalyses[1], chart: "bar" });
  for (const reset of ["start over", "reset scope", "new question"]) {
    const resetCoordinator = new RegisterConversationCoordinator(tools({
      resolvePlan: resolveRegisterPlan, present: buildRegisterPresentation,
    }));
    const beforeReset = await resetCoordinator.ask(201, "Count Legal rows for product Widget", "AUTO");
    assert.deepEqual(beforeReset.result!.plan.filters, { product: "Widget" });
    const cleared = await resetCoordinator.ask(201, reset, "AUTO", beforeReset.conversationId);
    assert.equal(cleared.status, "clarification");
    const afterReset = await resetCoordinator.ask(201, cleared.clarification!.suggestions[0], "AUTO", cleared.conversationId);
    assert.deepEqual(afterReset.result!.plan.filters, {});
    assert.deepEqual(afterReset.result!.plan.registerTypes, ["LIFESAVER_24", "LEGAL"]);
    assert.equal(afterReset.conversationId, beforeReset.conversationId, "scope reset preserves the captured import snapshot/session");
  }
  let clock = 1_000;
  const captures: number[] = [];
  const observedImports: ImportRef[][] = [];
  const coordinator = new RegisterConversationCoordinator(tools({
    now: () => clock,
    captureImports: async () => {
      captures.push(1);
      return [{ ...importSet[0], contentHash: `snapshot-${captures.length}` }];
    },
    analyze: async (_plan, imports) => {
      observedImports.push(structuredClone(imports));
      return facts();
    },
  }));

  const first = await coordinator.ask(11, "count by product", "AUTO");
  const otherAdmin = await coordinator.ask(12, "count by product", "AUTO");
  assert.notEqual(first.conversationId, otherAdmin.conversationId, "contexts are private to each administrator");
  assert.equal(captures.length, 2);
  await assert.rejects(
    () => coordinator.ask(12, "follow up", "AUTO", first.conversationId),
    (error: any) => error?.statusCode === 410,
    "another administrator cannot use a private conversation",
  );
  await coordinator.ask(11, "follow up", "AUTO", first.conversationId);
  assert.equal(captures.length, 2, "follow-ups must reuse the captured snapshot");
  assert.deepEqual(observedImports.map((items) => items[0].contentHash), ["snapshot-1", "snapshot-2", "snapshot-1"]);

  clock += 30 * 60_000;
  await assert.rejects(
    () => coordinator.ask(11, "after expiry", "AUTO", first.conversationId),
    (error: any) => error?.statusCode === 410,
    "expired contexts are explicitly unavailable",
  );
  const replacement = await coordinator.ask(11, "new conversation", "AUTO");
  coordinator.clear(11, replacement.conversationId);
  await assert.rejects(
    () => coordinator.ask(11, "after reset", "AUTO", replacement.conversationId),
    (error: any) => error?.statusCode === 410,
    "a deleted context is never silently recreated",
  );

  const limited = new RegisterConversationCoordinator(tools());
  let limitedId = "";
  for (let turn = 0; turn < 20; turn++) {
    const result = await limited.ask(21, `turn ${turn}`, "AUTO", limitedId || undefined);
    limitedId = result.conversationId;
    assert.equal(result.turn, turn + 1);
  }
  await assert.rejects(
    () => limited.ask(21, "one too many", "AUTO", limitedId),
    (error: any) => error?.statusCode === 410 && /20-turn/.test(error.message),
  );

  let releaseAnalysis!: () => void;
  const waiting = new Promise<void>((resolve) => { releaseAnalysis = resolve; });
  const concurrent = new RegisterConversationCoordinator(tools({ analyze: async () => {
    await waiting;
    return facts();
  } }));
  const inFlight = concurrent.ask(31, "slow question", "AUTO");
  await assert.rejects(
    () => concurrent.ask(31, "second question", "AUTO"),
    (error: any) => error?.statusCode === 429,
    "each administrator has one bounded in-flight request",
  );
  concurrent.clearOwner(31);
  releaseAnalysis();
  await assert.rejects(
    () => inFlight,
    (error: any) => error?.statusCode === 410,
    "a reset while work is in flight cannot release stale facts",
  );
  await concurrent.ask(31, "busy flag released", "AUTO");

  const priorInputs: Array<Plan | undefined> = [];
  const immutableImports = [{ ...importSet[0] }];
  const followups = new RegisterConversationCoordinator(tools({
    captureImports: async () => immutableImports,
    resolvePlan: async (question, _mode, previous) => {
      priorInputs.push(previous);
      if (question === "need premium") {
        throw new ClarificationRequired(
          { message: "Choose a premium field.", suggestions: ["Use PREMIUM"] },
          plan({ metric: "premium_stats", premiumField: undefined }),
        );
      }
      return plan({ filters: { product: "Follow-up" } });
    },
    analyze: async (_plan, imports) => {
      // A specialist must not be able to mutate the next turn's captured snapshot.
      imports[0].contentHash = "attempted-mutation";
      return facts();
    },
  }));
  const clarification = await followups.ask(41, "need premium", "AUTO");
  assert.equal(clarification.status, "clarification");
  const clarified = await followups.ask(41, "use PREMIUM", "AUTO", clarification.conversationId);
  assert.equal(clarified.status, "complete");
  assert.equal(priorInputs[1]?.metric, "premium_stats", "pending scope becomes the next local follow-up scope");
  await followups.ask(41, "another follow up", "AUTO", clarified.conversationId);
  assert.equal(priorInputs[2]?.filters.product, "Follow-up", "stored plans are passed as clones");
  assert.equal(immutableImports[0].contentHash, "synthetic-import-hash", "captured import references are immutable across follow-ups");

  const trace: string[] = [];
  const automatic = new RegisterConversationCoordinator(tools({
    resolvePlan: async () => { trace.push("resolve"); return plan(); },
    analyze: async () => { trace.push("analyze"); return facts(); },
    quality: async () => { trace.push("quality"); return facts().quality; },
    present: () => { trace.push("present"); return presentation(); },
    generate: async (value) => { trace.push("generate"); return { ...value, generated: true }; },
  }));
  const auto = await automatic.ask(51, "count by product", "AUTO");
  assert.deepEqual(trace, ["resolve", "analyze", "quality", "present", "generate"]);
  assert.deepEqual(auto.result?.specialists.map((item) => item.id), ["REGISTER_ANALYST", "RECORD_RESEARCHER", "DATA_QUALITY", "PRESENTATION"]);

  const identifiers: string[] = [];
  const identity = new RegisterConversationCoordinator(tools({
    resolvePlan: async (question) => {
      const value = question.includes("1111111111111") ? "1111111111111" : "2222222222222";
      identifiers.push(value);
      return plan({ intent: "RECORD_RESEARCHER", metric: "records", identity: { field: "idNumber", value } });
    },
  }));
  const lookupOne = await identity.ask(61, "find 1111111111111", "RECORD_RESEARCHER");
  const lookupTwo = await identity.ask(61, "find 2222222222222", "RECORD_RESEARCHER");
  assert.deepEqual(identifiers, ["1111111111111", "2222222222222"], "exact lookups cannot share a context cache entry");
  assert.equal("identity" in (lookupOne.result?.plan || {}), false, "identifier scope is never public");
  assert.equal("identity" in (lookupTwo.result?.plan || {}), false, "identifier scope is never public");

  const factsOnly = new RegisterConversationCoordinator(tools({
    generate: async () => { throw new Error("synthetic provider outage"); },
  }));
  const degraded = await factsOnly.ask(71, "chart result", "AUTO");
  assert.equal(degraded.status, "facts_only");
  assert.equal(degraded.result?.facts.matchingDataRows, 3);
  assert.equal(degraded.result?.presentation.charts.length, 1);
  assert.equal(degraded.result?.presentation.generated, false);

  let generated = 0;
  const empty = new RegisterConversationCoordinator(tools({
    analyze: async () => facts(0),
    generate: async (value) => { generated++; return value; },
  }));
  const noRows = await empty.ask(81, "count none", "AUTO");
  assert.equal(noRows.status, "empty");
  assert.equal(noRows.result?.facts.matchingDataRows, 0);
  assert.equal(generated, 0, "zero-result responses are explicit and make no AI request");
}

async function providerTests() {
  const resolved = await resolveRegisterPlan("Count rows by product and show a chart", "AUTO");
  assert.equal(resolved.metric, "count");
  assert.equal(resolved.chart, "bar", "local planning remains independent of any provider");

  process.env.REGISTER_AI_PROVIDER = "replit";
  process.env.AI_INTEGRATIONS_OPENAI_BASE_URL = "https://synthetic.invalid/v1";
  process.env.AI_INTEGRATIONS_OPENAI_API_KEY = "synthetic-test-only";
  let replitPayload = "";
  setRegisterAiPresentationFetchForTests(async (_url, init) => {
    replitPayload = String(init?.body);
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({
      direct: "Verified historical result: {{D_1}}", observations: ["Here are {{O_1}}"], caveats: [], suggestions: ["Please consider {{S_1}}"],
    }) } }] }));
  });
  const rendered = await generateRegisterAnswer({
    ...presentation(),
    directAnswer: "Secret identifier 1111111111111 from Private Sheet",
  });
  assert.equal(rendered.generated, true);
  assert(!replitPayload.includes("1111111111111") && !replitPayload.includes("Private Sheet"), "provider layouts receive opaque references only");

  process.env.REGISTER_AI_PROVIDER = "xai";
  delete process.env.XAI_MODEL;
  let catalogCalls = 0;
  let xaiPayload = "";
  setXaiTransportForTests(async (path, init) => {
    assert.equal(new Headers(init?.headers).has("Authorization"), false, "managed xAI auth is never copied into requests");
    if (path === "/v1/models") {
      catalogCalls++;
      return new Response(JSON.stringify({ data: [{ id: "grok-test-reasoning" }, { id: "grok-test-non-reasoning" }, { id: "grok-imagine-image" }] }));
    }
    xaiPayload = String(init?.body);
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({
      direct: "Here are {{D_1}}", observations: ["Here are {{O_1}}"], caveats: [], suggestions: ["Please consider {{S_1}}"],
    }) } }] }));
  });
  await generateRegisterAnswer({ ...presentation(), directAnswer: "Source: confidential@example.test" });
  await generateRegisterAnswer(presentation());
  assert.equal(catalogCalls, 1, "only public xAI model metadata is cached");
  assert(xaiPayload.includes("grok-test-non-reasoning"));
  assert(!xaiPayload.includes("confidential@example.test"), "xAI never receives source values");

  process.env.XAI_MODEL = "not-in-catalog";
  setXaiTransportForTests(async () => new Response(JSON.stringify({ data: [{ id: "grok-test-non-reasoning" }] })));
  await assert.rejects(() => generateRegisterAnswer(presentation()), /No substitute model/);
  delete process.env.XAI_MODEL;
  setXaiTransportForTests(async () => new Response("", { status: 401 }));
  await assert.rejects(() => generateRegisterAnswer(presentation()), /HTTP 401/);
  setXaiTransportForTests();
  setRegisterAiPresentationFetchForTests();
  delete process.env.AI_INTEGRATIONS_OPENAI_BASE_URL;
  delete process.env.AI_INTEGRATIONS_OPENAI_API_KEY;
  delete process.env.REGISTER_AI_PROVIDER;
}

async function run() {
  await coordinatorTests();
  await providerTests();
  console.log("Register AI coordinator and provider tests passed (all transports mocked).");
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});