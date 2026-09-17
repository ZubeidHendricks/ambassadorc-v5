import assert from "node:assert/strict";
import crypto from "node:crypto";
import express from "express";
import type { Server } from "node:http";
import { UnsupportedArchiveAmbiguity } from "../src/services/register-ai/contracts";

type Admin = { id: number; role: string; isActive: boolean };

/**
 * Prisma-shaped process-local fixture. It is installed before dynamic imports,
 * so neither this test nor the mounted route can instantiate a real client.
 */
class SyntheticRegisterAiDatabase {
  admin: Admin = { id: 1, role: "ADMIN", isActive: true };
  audits: Array<Record<string, any>> = [];
  phase: "normal" | "analysis-revoke" | "model-revoke" | "audit-revoke" | "analysis-error" | "error-revoke" = "normal";
  freshChecks = 0;

  ambassador = {
    findUnique: async ({ where, select }: { where: { id: number }; select?: Record<string, boolean> }) => {
      this.freshChecks++;
      const record = where.id === this.admin.id
        ? { ...this.admin }
        : where.id === 2 ? { id: 2, role: "ADMIN", isActive: true } : null;
      if (!record) return null;
      return select ? Object.fromEntries(Object.keys(select).filter((key) => select[key]).map((key) => [key, (record as any)[key]])) : record;
    },
  };

  auditLog = {
    create: async ({ data }: { data: Record<string, any> }) => {
      this.audits.push(structuredClone(data));
      if (this.phase === "audit-revoke") this.admin.role = "AMBASSADOR";
      return data;
    },
  };
}

const database = new SyntheticRegisterAiDatabase();
(globalThis as any).prisma = database;
process.env.JWT_SECRET = crypto.randomBytes(32).toString("base64url");
process.env.REGISTER_AI_PROVIDER = "replit";
process.env.AI_INTEGRATIONS_OPENAI_BASE_URL = "https://register-ai-route-test.invalid/v1";
process.env.AI_INTEGRATIONS_OPENAI_API_KEY = "synthetic-route-test-only";

async function run() {
  // These imports must follow the global Prisma fixture. The service's
  // coordinator is then exercised through the router, never through a DB.
  const analysis = await import("../src/services/register-ai/analysis");
  const presentation = await import("../src/services/register-ai/presentation");
  analysis.setRegisterAiAnalysisDependenciesForTests({
    query: async (sql: string) => {
      const terminal = sql.includes("COUNT(*)::int AS total");
      if (terminal && database.phase === "analysis-revoke") database.admin.role = "AMBASSADOR";
      if (terminal && database.phase === "error-revoke") {
        database.admin.isActive = false;
        throw new Error("synthetic analysis failure");
      }
      if (terminal && database.phase === "analysis-error") throw new Error("synthetic analysis failure");
      if (terminal && database.phase === "column-ambiguity") throw new UnsupportedArchiveAmbiguity("Unsupported archive ambiguity: duplicate columns within one source row.");
      if (sql.includes('SELECT "id","contentHash","registerType","committedAt"')) {
        return [{ id: 17, contentHash: "route-synthetic-import", registerType: "LEGAL", committedAt: new Date("2025-01-01T00:00:00Z") }];
      }
      if (terminal) return [{ total: 1 }];
      if (sql.includes('SELECT DISTINCT r."importId" AS id')) return [{ id: 17 }];
      if (sql.includes('SUM(CASE WHEN r."idNumber"')) {
        return [{ missingId: 0, malformedId: 0, duplicateIdFlags: 0, missingSalesAgent: 0 }];
      }
      if (sql.includes('SELECT r."id",r."sourceSheet",r."sourceRowNumber"')) {
        return [{ id: 99, sourceSheet: "Private Source Sheet", sourceRowNumber: 4, registerType: "LEGAL" }];
      }
      throw new Error("unexpected synthetic analysis query");
    },
    key: () => null,
  });
  presentation.setRegisterAiPresentationFetchForTests(async (_url, init) => {
    if (database.phase === "model-revoke") database.admin.role = "AMBASSADOR";
    const payload = String(init?.body);
    assert(!payload.includes("9001015009087") && !payload.includes("Private Source Sheet"), "model input stays opaque");
    const opaqueReferences = JSON.parse(JSON.parse(payload).messages[1].content).opaqueReferences as Record<string, string[]>;
    const inline = (references: string[]) => references.map((reference) => `Here are {{${reference}}}`);
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({
      direct: "Here are {{D_1}}", observations: inline(opaqueReferences.observations),
      caveats: inline(opaqueReferences.caveats), suggestions: inline(opaqueReferences.suggestions),
    }) } }] }));
  });

  const [{ default: registerAiRoutes }, { signToken }] = await Promise.all([
    import("../src/routes/register-ai"),
    import("../src/lib/jwt"),
  ]);
  const app = express();
  app.set("trust proxy", 1);
  app.use(express.json());
  app.use("/register-ai", registerAiRoutes);
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const address = server.address();
  assert(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}/register-ai`;
  const tokenFor = (id: number) => signToken({ id, mobileNo: `07100000${id}`, role: "ADMIN" });

  async function request(path: string, init: RequestInit = {}, token = tokenFor(1)) {
    const response = await fetch(`${base}${path}`, {
      ...init,
      headers: {
        "content-type": "application/json", "x-forwarded-for": "198.51.100.44",
        authorization: `Bearer ${token}`, ...(init.headers || {}),
      },
    });
    assert.match(response.headers.get("cache-control") || "", /no-store/i, "all mounted route responses are private and non-cacheable");
    return { response, body: await response.json() as any };
  }

  try {
    let result = await request("/status");
    assert.equal(result.response.status, 200);
    assert.equal(result.body.success, true);
    assert.equal(result.body.data.provider, "Replit AI");

    result = await request("/status", {}, "");
    assert.equal(result.response.status, 401);
    database.admin.role = "AMBASSADOR";
    result = await request("/status");
    assert.equal(result.response.status, 403);
    assert.equal("data" in result.body, false);
    database.admin.role = "ADMIN";
    database.admin.isActive = false;
    result = await request("/status");
    assert.equal(result.response.status, 401);
    database.admin.isActive = true;

    result = await request("/ask", {
      method: "POST",
      body: JSON.stringify({ question: "Find 9001015009087 at confidential@example.test from Private Source Sheet", mode: "AUTO" }),
    });
    assert.equal(result.response.status, 200);
    assert.equal(result.body.data.result.facts.matchingDataRows, 1);
    assert.equal(result.body.data.status, "complete");
    const conversationId = result.body.data.conversationId;
    assert.match(conversationId, /^[0-9a-f-]{36}$/);
    const audit = JSON.stringify(database.audits.at(-1));
    assert(!audit.includes("9001015009087") && !audit.includes("confidential@example.test") && !audit.includes("Private Source Sheet"));

    result = await request(`/conversations/${conversationId}`, { method: "DELETE" }, tokenFor(2));
    assert.equal(result.response.status, 410, "another administrator cannot clear this context");
    result = await request(`/conversations/${conversationId}`, { method: "DELETE" });
    assert.equal(result.response.status, 200);
    result = await request("/ask", {
      method: "POST",
      body: JSON.stringify({ question: "Find 9001015009087", mode: "AUTO", conversationId }),
    });
    assert.equal(result.response.status, 410, "deleted or expired contexts are never accepted as a new session");

    result = await request("/ask", { method: "POST", body: JSON.stringify({ question: "x", mode: "AUTO" }) });
    assert.equal(result.response.status, 400);
    result = await request("/ask", {
      method: "POST",
      body: JSON.stringify({ question: "Count rows", mode: "AUTO", conversationId: "not-a-uuid", unexpected: true }),
    });
    assert.equal(result.response.status, 400);
    result = await request("/ask", {
      method: "POST",
      body: JSON.stringify({ question: "Count rows", mode: "AUTO", conversationId: crypto.randomUUID() }),
    });
    assert.equal(result.response.status, 410, "unknown/expired UUIDs are rejected");

    const assertNoRelease = (response: { response: Response; body: any }, status: number) => {
      assert.equal(response.response.status, status);
      assert.equal("data" in response.body, false, "facts and charts are never released after revocation");
    };
    const auditCount = database.audits.length;
    database.phase = "analysis-revoke";
    assertNoRelease(await request("/ask", { method: "POST", body: JSON.stringify({ question: "Count rows", mode: "AUTO" }) }), 403);
    assert.equal(database.audits.length, auditCount, "analysis-stage revocation is checked before audit/release");

    database.admin.role = "ADMIN";
    database.phase = "model-revoke";
    assertNoRelease(await request("/ask", { method: "POST", body: JSON.stringify({ question: "Count rows", mode: "AUTO" }) }), 403);

    database.admin.role = "ADMIN";
    database.phase = "audit-revoke";
    const beforeAuditRelease = database.audits.length;
    assertNoRelease(await request("/ask", { method: "POST", body: JSON.stringify({ question: "Count rows", mode: "AUTO" }) }), 403);
    assert.equal(database.audits.length, beforeAuditRelease + 1, "audit occurs before the final fresh-admin release check");

    database.admin.role = "ADMIN";
    database.admin.isActive = true;
    database.phase = "analysis-error";
    const checksBeforeError = database.freshChecks;
    result = await request("/ask", { method: "POST", body: JSON.stringify({ question: "Count rows", mode: "AUTO" }) });
    assert.equal(result.response.status, 422);
    assert.equal("data" in result.body, false);
    assert(database.freshChecks >= checksBeforeError + 2, "errors receive a fresh database-backed authorization check");
    database.phase = "column-ambiguity";
    result = await request("/ask", { method: "POST", body: JSON.stringify({ question: "Count rows", mode: "AUTO" }) });
    assert.equal(result.response.status, 422);
    assert.equal(result.body.retryable, false);
    assert.equal("data" in result.body, false, "terminal ambiguity is not a clarification or a partial answer");

    database.phase = "error-revoke";
    assertNoRelease(await request("/ask", { method: "POST", body: JSON.stringify({ question: "Count rows", mode: "AUTO" }) }), 401);
    console.log("Register AI route tests passed (synthetic Prisma, JWT, analysis, and provider transport).");
  } finally {
    analysis.setRegisterAiAnalysisDependenciesForTests();
    presentation.setRegisterAiPresentationFetchForTests();
    await close(server);
  }
}

function close(server: Server) {
  return new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});