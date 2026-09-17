import assert from "node:assert/strict";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";

/*
 * This is an opt-in, development-database regression test.  It deliberately
 * refuses to run anywhere except NODE_ENV=development and creates a fresh
 * JWT/encryption key in this process.  It never reads a deployed secret.
 *
 * Run from backend with:
 *   NODE_ENV=development npx tsx scripts/export-feedback.integration.test.ts
 */

type JsonRecord = Record<string, any>;
type HttpResult = { status: number; headers: Headers; body: any };

const runId = crypto.randomBytes(8).toString("hex");
const sourcePrefix = `feedback-regression-${runId}`;
const TEST_ACCOUNT_NUMBER = "123456789012";
const TEST_BRANCH_CODE = "250655";

function requireDevelopmentEnvironment() {
  if (process.env.NODE_ENV !== "development") {
    throw new Error("Refusing to run: set NODE_ENV=development for the isolated integration test.");
  }
  if (!process.env.DATABASE_URL) {
    throw new Error("Refusing to run: DATABASE_URL is required for the development integration test.");
  }
}

function testMobile(seed: number): string {
  return `07${String(seed).padStart(8, "0").slice(-8)}`;
}

function csvRow(values: Array<string | number>): string {
  return values.map((value) => {
    const text = String(value);
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  }).join(",");
}

function feedbackCsv(
  saleId: number,
  status: "SUCCESS" | "FAILURE",
  feedbackDate: string,
  sequence: number,
  reason = "",
  externalReference = "",
): string {
  return [
    "saleId,policyNumber,status,externalReference,reason,feedbackDate,sequence",
    csvRow([saleId, "", status, externalReference, reason, feedbackDate, sequence]),
  ].join("\n");
}

function dateAfter(value: Date | string, seconds = 60): string {
  const timestamp = value instanceof Date ? value.getTime() : new Date(value).getTime();
  assert.ok(Number.isFinite(timestamp), "expected a valid export marker timestamp");
  return new Date(timestamp + seconds * 1000).toISOString();
}

async function listen(app: any): Promise<{ server: import("node:http").Server; baseUrl: string }> {
  const server = await new Promise<import("node:http").Server>((resolve, reject) => {
    const candidate = app.listen(0, "127.0.0.1", () => resolve(candidate));
    candidate.once("error", reject);
  });
  const address = server.address() as AddressInfo;
  assert.ok(address && typeof address.port === "number");
  return { server, baseUrl: `http://127.0.0.1:${address.port}` };
}

async function close(server: import("node:http").Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
}

async function request(
  baseUrl: string,
  method: string,
  path: string,
  token: string,
  body?: JsonRecord,
): Promise<HttpResult> {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  let parsed: any = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // CSV downloads intentionally remain text.
  }
  return { status: response.status, headers: response.headers, body: parsed };
}

function expectJson(result: HttpResult, status: number): JsonRecord {
  assert.equal(result.status, status, `expected HTTP ${status}, got ${result.status}`);
  assert.equal(typeof result.body, "object");
  assert.ok(result.body !== null);
  return result.body as JsonRecord;
}

function expectSuccess(result: HttpResult, status: number): JsonRecord {
  const body = expectJson(result, status);
  assert.equal(body.success, true);
  return body;
}

function jwtFor(
  jwt: any,
  secret: string,
  ambassador: { id: number; mobileNo: string; role: string },
): string {
  return jwt.sign(
    { id: ambassador.id, mobileNo: ambassador.mobileNo, role: ambassador.role },
    secret,
    { expiresIn: "1h" },
  );
}

/**
 * buildMidnightExport normally selects every eligible QA-approved sale.  The
 * route has no production-facing sale filter, so the test wraps only Prisma's
 * interactive transaction during the two export requests and adds a
 * parameterised test-sale predicate to that candidate SELECT.  All writes
 * still go through the real transaction and real export engine; non-test rows
 * cannot be selected or changed.
 */
async function withIsolatedExport<T>(
  prisma: any,
  saleIds: number[],
  action: () => Promise<T>,
): Promise<T> {
  const originalTransaction = prisma.$transaction;
  const boundTransaction = originalTransaction.bind(prisma);
  let candidateSelects = 0;

  prisma.$transaction = async (...args: any[]) => {
    const callback = args[0];
    if (typeof callback !== "function") {
      return boundTransaction(...args);
    }
    const wrappedArgs = [...args];
    wrappedArgs[0] = async (tx: any) => {
      const rawQuery = tx.$queryRawUnsafe.bind(tx);
      const isolatedTx = new Proxy(tx, {
        get(target, property, receiver) {
          if (property === "$queryRawUnsafe") {
            return async (query: unknown, ...values: any[]) => {
              if (
                typeof query === "string"
                && query.includes('SELECT s."id"::integer AS "id"')
                && query.includes("FOR UPDATE OF s SKIP LOCKED")
              ) {
                candidateSelects += 1;
                const isolatedQuery = query.replace(
                  'ORDER BY s."id"',
                  'AND s."id" = ANY($1::int[]) ORDER BY s."id"',
                );
                return rawQuery(isolatedQuery, saleIds, ...values);
              }
              return rawQuery(query, ...values);
            };
          }
          return Reflect.get(target, property, receiver);
        },
      });
      return callback(isolatedTx);
    };
    return boundTransaction(...wrappedArgs);
  };

  try {
    const result = await action();
    assert.equal(candidateSelects, 1, "export candidate selection was not isolated exactly once");
    return result;
  } finally {
    prisma.$transaction = originalTransaction;
  }
}

async function main() {
  requireDevelopmentEnvironment();

  // These values exist only in this process.  Do not replace them with
  // JWT_SECRET/BANK_DETAILS_ENCRYPTION_KEY from a deployed environment.
  const testJwtSecret = crypto.randomBytes(32).toString("hex");
  const testBankKey = crypto.randomBytes(32).toString("hex");
  process.env.JWT_SECRET = testJwtSecret;
  process.env.BANK_DETAILS_ENCRYPTION_KEY = testBankKey;

  let server: import("node:http").Server | undefined;
  const ambassadorIds: number[] = [];
  const clientIds: number[] = [];
  const saleIds: number[] = [];
  const policyIds: number[] = [];
  const qualityCheckIds: number[] = [];
  const importIds: number[] = [];
  const fileExportIds: number[] = [];

  try {
    // Dynamic imports are intentional: auth/jwt reads JWT_SECRET at module
    // evaluation time, after the test-only secret has been installed.
    const [
      { default: express },
      jwtModule,
      { default: prisma },
      { default: exportFeedbackRouter },
      { default: salesRouter },
      { nativeSaleExportEligibilityWhere },
    ] = await Promise.all([
      import("express"),
      import("jsonwebtoken"),
      import("../src/lib/prisma"),
      import("../src/routes/export-feedback"),
      import("../src/routes/sales"),
      import("../src/exports/eligibility"),
    ]);
    const jwt = jwtModule.default;

    // Match the JSON serialisation setup in the real application without
    // importing src/index.ts (which would start schedulers and a second HTTP
    // listener).
    (BigInt.prototype as any).toJSON = function toJSON() {
      const value = this as bigint;
      return value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER)
        ? Number(value)
        : value.toString();
    };

    const app = express();
    app.use(express.json({ limit: "10kb" }));
    app.use("/api/export-feedback", exportFeedbackRouter);
    app.use("/api/sales", salesRouter);
    const listened = await listen(app);
    server = listened.server;
    const baseUrl = listened.baseUrl;

    const admin = await prisma.ambassador.create({
      data: {
        firstName: `FeedbackAdmin${runId}`,
        lastName: "Integration",
        mobileNo: testMobile(10000000 + Number.parseInt(runId.slice(0, 6), 16) % 8_000_000),
        passwordHash: "test-only-password-hash",
        email: `feedback-admin-${runId}@invalid.test`,
        province: "GAUTENG",
        department: "Regression",
        acceptTerms: true,
        isActive: true,
        role: "ADMIN",
        tier: "Bronze",
      },
    });
    ambassadorIds.push(admin.id);
    const agentOne = await prisma.ambassador.create({
      data: {
        firstName: `FeedbackAgentOne${runId}`,
        lastName: "Integration",
        mobileNo: testMobile(20000000 + Number.parseInt(runId.slice(2, 8), 16) % 7_000_000),
        passwordHash: "test-only-password-hash",
        email: `feedback-agent-one-${runId}@invalid.test`,
        province: "GAUTENG",
        department: "Regression",
        acceptTerms: true,
        isActive: true,
        role: "AGENT",
        tier: "Bronze",
      },
    });
    ambassadorIds.push(agentOne.id);
    const agentTwo = await prisma.ambassador.create({
      data: {
        firstName: `FeedbackAgentTwo${runId}`,
        lastName: "Integration",
        mobileNo: testMobile(30000000 + Number.parseInt(runId.slice(4, 10), 16) % 6_000_000),
        passwordHash: "test-only-password-hash",
        email: `feedback-agent-two-${runId}@invalid.test`,
        province: "GAUTENG",
        department: "Regression",
        acceptTerms: true,
        isActive: true,
        role: "AGENT",
        tier: "Bronze",
      },
    });
    ambassadorIds.push(agentTwo.id);

    const product = await prisma.product.create({
      data: {
        name: `Feedback Regression Product ${runId}`,
        code: `FB-REG-${runId}`,
        type: "LIFE_COVER",
        premiumAmount: 25,
        isActive: true,
      },
    });

    const saleDefinitions = [
      { label: "atomic", saleStatus: "QA_PENDING" as const, collectionMethod: "PERSAL", foxStatus: "t" },
      { label: "concurrency", saleStatus: "QA_PENDING" as const, collectionMethod: "DEBIT_ORDER", foxStatus: "t" },
      { label: "export", saleStatus: "QA_APPROVED" as const, collectionMethod: "DEBIT_ORDER", foxStatus: null },
    ];
    const sales: Array<{ id: number; label: string; policyId: number }> = [];
    for (const [index, definition] of saleDefinitions.entries()) {
      const client = await prisma.client.create({
        data: {
          firstName: `FeedbackClient${index + 1}`,
          lastName: runId,
          idNumber: `FB${runId}${index + 1}`,
          cellphone: `08${String(40000000 + index * 100 + Number.parseInt(runId.slice(index, index + 4), 16) % 9_000_000).padStart(8, "0").slice(-8)}`,
          email: `feedback-client-${index + 1}-${runId}@invalid.test`,
          province: "GAUTENG",
        },
      });
      clientIds.push(client.id);
      const sale = await prisma.sale.create({
        data: {
          clientId: client.id,
          productId: product.id,
          agentId: agentOne.id,
          status: definition.saleStatus,
          source: sourcePrefix,
          capturedBy: `feedback-regression-${runId}`,
          foxStatus: definition.foxStatus,
          premiumAmount: 25,
          collectionMethod: definition.collectionMethod,
          firstDebitDate: new Date("2026-07-01T00:00:00.000Z"),
        },
      });
      saleIds.push(sale.id);
      const policy = await prisma.policy.create({
        data: {
          clientId: client.id,
          productId: product.id,
          saleId: sale.id,
          policyNumber: `FBPOL-${runId}-${index + 1}`,
          status: "PENDING",
          premiumAmount: 25,
          startDate: new Date("2026-07-01T00:00:00.000Z"),
        },
      });
      policyIds.push(policy.id);
      sales.push({ id: sale.id, label: definition.label, policyId: policy.id });
    }
    const atomicSale = sales[0];
    const concurrencySale = sales[1];
    const exportSale = sales[2];

    // These two sales are import-only fixtures. Feedback is now accepted only
    // after a completed provider export, so seed a controlled marker rather
    // than pretending their provider files were generated by this run.
    const fixtureExportedAt = new Date(Date.now() - 120_000);
    await prisma.saleExportMaster.create({
      data: { saleId: atomicSale.id, provider: "NETCASH", lastExportedAt: fixtureExportedAt },
    });
    await prisma.saleExportMaster.create({
      data: { saleId: concurrencySale.id, provider: "NETCASH", lastExportedAt: fixtureExportedAt },
    });

    const qualityCheck = await prisma.qualityCheck.create({
      data: {
        saleId: exportSale.id,
        checkerId: admin.id,
        status: "PASSED",
        notes: `Feedback regression ${runId}`,
        checkedAt: new Date(),
      },
    });
    qualityCheckIds.push(qualityCheck.id);

    const adminToken = jwtFor(jwt, testJwtSecret, { id: admin.id, mobileNo: admin.mobileNo, role: "ADMIN" });
    const ownAgentToken = jwtFor(jwt, testJwtSecret, { id: agentOne.id, mobileNo: agentOne.mobileNo, role: "AGENT" });
    const otherAgentToken = jwtFor(jwt, testJwtSecret, { id: agentTwo.id, mobileNo: agentTwo.mobileNo, role: "AGENT" });

    // Pipeline is a read-only, full-native-dataset summary. Compare its stage
    // counts to independent SQL over the same isolated development database,
    // then verify its GET did not create an audit or operational record.
    const auditCountBeforePipelineRead = await prisma.auditLog.count();
    const initialPipeline = expectSuccess(
      await request(baseUrl, "GET", "/api/export-feedback/pipeline", adminToken),
      200,
    );
    const expectedPipelineStages = (await prisma.$queryRawUnsafe<any[]>(`
      WITH eligible AS (
        SELECT s."id" FROM "sales" s
         WHERE ${nativeSaleExportEligibilityWhere("s")}
      ),
      exported_masters AS (
        SELECT m."saleId",m."outcome"
          FROM "sale_export_masters" m
          JOIN "sales" s ON s."id"=m."saleId"
         WHERE m."lastExportedAt" IS NOT NULL
           AND m."provider" IN ('NETCASH','QLINK')
      )
      SELECT
        (SELECT COUNT(*)::int FROM "sales") AS "captured",
        (SELECT COUNT(*)::int FROM "sales" WHERE "status"='QA_PENDING') AS "qaPending",
        (SELECT COUNT(*)::int FROM "sales" s WHERE s."status"='QA_APPROVED'
           AND EXISTS (SELECT 1 FROM "quality_checks" q WHERE q."saleId"=s."id" AND q."status"='PASSED')) AS "qaApproved",
        (SELECT COUNT(*)::int FROM eligible) AS "readyForExport",
        (SELECT COUNT(*)::int FROM "file_exports" WHERE "direction"='OUTBOUND' AND "importType" IN ('NETCASH','QLINK') AND "status"='COMPLETED') AS "filesGenerated",
        (SELECT COUNT(DISTINCT "saleId")::int FROM exported_masters WHERE "outcome" IS NULL) AS "awaitingFeedback",
        (SELECT COUNT(DISTINCT "saleId")::int FROM exported_masters WHERE "outcome"='SUCCESS') AS "providerSuccess",
        (SELECT COUNT(DISTINCT "saleId")::int FROM exported_masters WHERE "outcome"='FAILURE') AS "providerFailure",
        (SELECT COUNT(DISTINCT "saleId")::int FROM exported_masters) AS "masterRecords"
    `))[0];
    assert.equal(initialPipeline.data.scope, "native operational sales");
    assert.ok(Number.isFinite(new Date(initialPipeline.data.generatedAt).getTime()));
    assert.deepEqual(initialPipeline.data.stages, expectedPipelineStages);
    assert.deepEqual(
      initialPipeline.data.providers.map((provider: JsonRecord) => [provider.provider, provider.label]),
      [["NETCASH", "Netcash"], ["QLINK", "Guardrisk (Q-Link feedback)"]],
    );
    assert.ok(initialPipeline.data.notices.some((notice: string) => /not a conversion funnel/i.test(notice)));
    assert.equal(initialPipeline.data.stages.qaPending >= 2, true);
    // Both fixtures have raw T, but neither can enter readyForExport while
    // QA_PENDING; only the independently QA-passed fixture is eligible.
    const rawTPendingEligible = await prisma.$queryRawUnsafe<Array<{ count: number }>>(
      `SELECT COUNT(*)::int AS "count"
         FROM "sales" s
        WHERE s."id"=ANY($1::int[]) AND ${nativeSaleExportEligibilityWhere("s")}`,
      [atomicSale.id, concurrencySale.id],
    );
    assert.equal(rawTPendingEligible[0]?.count, 0);
    assert.equal(initialPipeline.data.stages.readyForExport, expectedPipelineStages.readyForExport);
    assert.equal(await prisma.auditLog.count(), auditCountBeforePipelineRead);
    const invalidRepairFilter = expectJson(
      await request(baseUrl, "GET", "/api/export-feedback/master?repair=NOT_A_REPAIR_STATUS", adminToken),
      400,
    );
    assert.match(String(invalidRepairFilter.error), /repair must be/i);

    const previewCsv = feedbackCsv(atomicSale.id, "FAILURE", dateAfter(fixtureExportedAt, 60), 1, "Initial provider rejection", "preview-ref");
    const previewBody = expectSuccess(
      await request(baseUrl, "POST", "/api/export-feedback/preview", adminToken, {
        provider: "NETCASH",
        content: previewCsv,
      }),
      200,
    );
    assert.equal(previewBody.data.valid, true);
    assert.equal(previewBody.data.rows.length, 1);
    assert.equal(previewBody.data.rows[0].saleId, atomicSale.id);
    assert.equal(previewBody.data.rows[0].agentId, undefined);
    assert.ok(typeof previewBody.data.contentHash === "string");

    const wrongProviderCsv = feedbackCsv(atomicSale.id, "SUCCESS", dateAfter(fixtureExportedAt, 120), 1, "", "wrong-provider-ref");
    const wrongProvider = expectJson(
      await request(baseUrl, "POST", "/api/export-feedback/commit", adminToken, {
        provider: "QLINK",
        content: wrongProviderCsv,
        confirmed: true,
        sourceName: `${sourcePrefix}-wrong-provider`,
      }),
      400,
    );
    assert.match(String(wrongProvider.error), /rejected/i);
    assert.ok((wrongProvider.details as string[]).some((detail) => /provider does not match/i.test(detail)));
    assert.equal(await prisma.feedbackImport.count({ where: { sourceName: `${sourcePrefix}-wrong-provider` } }), 0);

    // This QA-approved sale is intentionally not exported yet. The helper
    // must reject it before the real isolated export run below.
    const unexportedCsv = feedbackCsv(exportSale.id, "SUCCESS", new Date(Date.now() + 60_000).toISOString(), 1, "", "unexported-ref");
    const unexported = expectJson(
      await request(baseUrl, "POST", "/api/export-feedback/commit", adminToken, {
        provider: "NETCASH",
        content: unexportedCsv,
        confirmed: true,
        sourceName: `${sourcePrefix}-unexported`,
      }),
      400,
    );
    assert.ok((unexported.details as string[]).some((detail) => /no completed provider export/i.test(detail)));
    assert.equal(await prisma.feedbackImport.count({ where: { sourceName: `${sourcePrefix}-unexported` } }), 0);

    // The JWT still says ADMIN, but the database role is revoked. The
    // feedback router must authorize against the fresh database role.
    await prisma.ambassador.update({ where: { id: admin.id }, data: { role: "AGENT" } });
    try {
      const stalePipelineRole = expectJson(
        await request(baseUrl, "GET", "/api/export-feedback/pipeline", adminToken),
        403,
      );
      assert.match(String(stalePipelineRole.error), /admin or QA/i);
      const staleRole = expectJson(
        await request(baseUrl, "POST", "/api/export-feedback/commit", adminToken, {
          provider: "NETCASH",
          content: previewCsv,
          confirmed: true,
          sourceName: `${sourcePrefix}-revoked-role`,
        }),
        403,
      );
      assert.match(String(staleRole.error), /admin or QA/i);
      assert.equal(await prisma.feedbackImport.count({ where: { sourceName: `${sourcePrefix}-revoked-role` } }), 0);
    } finally {
      await prisma.ambassador.update({ where: { id: admin.id }, data: { role: "ADMIN" } });
    }

    const invalidCsv = [
      "saleId,status,feedbackDate,sequence",
      csvRow([atomicSale.id, "FAILURE", dateAfter(fixtureExportedAt, 180), 1]),
      csvRow([999999999, "SUCCESS", dateAfter(fixtureExportedAt, 180), 1]),
    ].join("\n");
    const invalidCommit = expectJson(
      await request(baseUrl, "POST", "/api/export-feedback/commit", adminToken, {
        provider: "NETCASH",
        content: invalidCsv,
        confirmed: true,
        sourceName: `${sourcePrefix}-invalid`,
      }),
      400,
    );
    assert.match(String(invalidCommit.error), /rejected/i);
    assert.equal(await prisma.feedbackImport.count({ where: { sourceName: `${sourcePrefix}-invalid` } }), 0);
    const atomicMasterAfterInvalid = await prisma.saleExportMaster.findUniqueOrThrow({ where: { saleId: atomicSale.id } });
    assert.equal(atomicMasterAfterInvalid.provider, "NETCASH");
    assert.equal(atomicMasterAfterInvalid.outcome, null);
    assert.equal(atomicMasterAfterInvalid.lastFeedbackAt, null);
    assert.equal(await prisma.bankDetailRepair.count({ where: { saleId: atomicSale.id } }), 0);

    // Preview captured agentOne, then the sale is reassigned before commit.
    // Commit must use the owner read under its sale row lock.
    await prisma.sale.update({ where: { id: atomicSale.id }, data: { agentId: agentTwo.id } });
    const failureCommit = expectSuccess(
      await request(baseUrl, "POST", "/api/export-feedback/commit", adminToken, {
        provider: "NETCASH",
        content: previewCsv,
        confirmed: true,
        sourceName: `${sourcePrefix}-failure`,
      }),
      201,
    );
    assert.equal(failureCommit.data.duplicate, false);
    assert.equal(failureCommit.data.rowCount, 1);
    importIds.push(Number(failureCommit.data.id));
    let atomicRepair = await prisma.bankDetailRepair.findFirstOrThrow({ where: { saleId: atomicSale.id, status: "OPEN" } });
    assert.equal(atomicRepair.assignedToId, agentTwo.id);

    // A later provider failure must move the existing repair to the current
    // owner as well, rather than retaining the first import's assignee.
    await prisma.sale.update({ where: { id: atomicSale.id }, data: { agentId: agentOne.id } });
    const reassignedFailureCsv = feedbackCsv(atomicSale.id, "FAILURE", dateAfter(fixtureExportedAt, 120), 2, "Reassigned owner rejection", "reassigned-ref");
    const reassignedFailure = expectSuccess(
      await request(baseUrl, "POST", "/api/export-feedback/commit", adminToken, {
        provider: "NETCASH",
        content: reassignedFailureCsv,
        confirmed: true,
        sourceName: `${sourcePrefix}-reassigned-failure`,
      }),
      201,
    );
    importIds.push(Number(reassignedFailure.data.id));
    atomicRepair = await prisma.bankDetailRepair.findFirstOrThrow({ where: { saleId: atomicSale.id, status: "OPEN" } });
    assert.equal(atomicRepair.assignedToId, agentOne.id);

    const ownMaster = expectSuccess(
      await request(baseUrl, "GET", `/api/export-feedback/master/${atomicSale.id}`, ownAgentToken),
      200,
    );
    assert.equal(ownMaster.data.feedback.length, 2);
    expectJson(
      await request(baseUrl, "GET", `/api/export-feedback/master/${atomicSale.id}`, otherAgentToken),
      403,
    );
    const ownRepairs = expectSuccess(await request(baseUrl, "GET", "/api/export-feedback/repairs", ownAgentToken), 200);
    assert.ok(ownRepairs.data.repairs.some((repair: JsonRecord) => repair.id === atomicRepair.id));
    const otherRepairs = expectSuccess(await request(baseUrl, "GET", "/api/export-feedback/repairs", otherAgentToken), 200);
    assert.equal(otherRepairs.data.repairs.some((repair: JsonRecord) => repair.id === atomicRepair.id), false);

    const callback = expectSuccess(
      await request(baseUrl, "POST", `/api/export-feedback/repairs/${atomicRepair.id}/call-outcome`, ownAgentToken, {
        outcome: "CALL_BACK",
        notes: "Customer asked for a callback",
        nextCallAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      }),
      200,
    );
    assert.equal(callback.data.callOutcome, "CALL_BACK");
    const declined = expectSuccess(
      await request(baseUrl, "POST", `/api/export-feedback/repairs/${atomicRepair.id}/call-outcome`, ownAgentToken, {
        outcome: "DECLINED",
        notes: "Customer declined the debit-order mandate",
      }),
      200,
    );
    assert.equal(declined.data.customerAuthorized, false);
    const otherSave = expectJson(
      await request(baseUrl, "PUT", `/api/export-feedback/repairs/${atomicRepair.id}/bank-details`, otherAgentToken, {
        bankName: "Regression Bank",
        accountNumber: TEST_ACCOUNT_NUMBER,
        branchCode: TEST_BRANCH_CODE,
        accountType: "CHEQUE",
        customerAuthorized: true,
        authorizationReference: "test-recording-declined",
      }),
      403,
    );
    assert.match(String(otherSave.error), /assigned/i);
    await expectSuccess(
      await request(baseUrl, "POST", `/api/export-feedback/repairs/${atomicRepair.id}/call-outcome`, ownAgentToken, {
        outcome: "CONTACTED",
        notes: "Customer confirmed corrected debit-order details",
      }),
      200,
    );
    const missingAuthorization = expectJson(
      await request(baseUrl, "PUT", `/api/export-feedback/repairs/${atomicRepair.id}/bank-details`, ownAgentToken, {
        bankName: "Regression Bank",
        accountNumber: TEST_ACCOUNT_NUMBER,
        branchCode: TEST_BRANCH_CODE,
        accountType: "CHEQUE",
      }),
      400,
    );
    assert.match(String(missingAuthorization.error), /authorization/i);
    const savedBank = expectSuccess(
      await request(baseUrl, "PUT", `/api/export-feedback/repairs/${atomicRepair.id}/bank-details`, ownAgentToken, {
        bankName: "Regression Bank",
        accountNumber: TEST_ACCOUNT_NUMBER,
        branchCode: TEST_BRANCH_CODE,
        accountType: "CHEQUE",
        customerAuthorized: true,
        authorizationReference: "test-recording-atomic-1",
      }),
      200,
    );
    assert.equal(savedBank.data.bankDetails.accountLastFour, "••••9012");
    assert.equal(JSON.stringify(savedBank).includes(TEST_ACCOUNT_NUMBER), false);
    const storedBank = await prisma.secureBankDetail.findUniqueOrThrow({ where: { repairId: atomicRepair.id } });
    assert.equal(storedBank.accountLastFour, "9012");
    assert.equal(storedBank.accountCiphertext.includes(TEST_ACCOUNT_NUMBER), false);
    assert.equal(storedBank.branchCodeCiphertext.includes(TEST_BRANCH_CODE), false);

    const ready = expectSuccess(
      await request(baseUrl, "POST", `/api/export-feedback/repairs/${atomicRepair.id}/resolve`, ownAgentToken, {
        reason: "Corrected details verified for regression test",
      }),
      200,
    );
    assert.equal(ready.data.status, "QA_PENDING");
    assert.equal((await prisma.sale.findUniqueOrThrow({ where: { id: atomicSale.id } })).collectionMethod, "PERSAL");
    assert.equal((await prisma.saleExportMaster.findUniqueOrThrow({ where: { saleId: atomicSale.id } })).readyForReexport, false);
    const qaPendingMasters = expectSuccess(
      await request(baseUrl, "GET", `/api/export-feedback/master?repair=QA_PENDING&search=${atomicSale.id}`, adminToken),
      200,
    );
    assert.ok(qaPendingMasters.data.records.some((record: JsonRecord) => record.saleId === atomicSale.id));
    assert.ok(qaPendingMasters.data.records.every((record: JsonRecord) => record.repairStatus === "QA_PENDING"));
    const agentQaForbidden = expectJson(
      await request(baseUrl, "POST", `/api/export-feedback/repairs/${atomicRepair.id}/qa`, ownAgentToken, {
        decision: "APPROVE",
        reason: "Agent must not approve",
      }),
      403,
    );
    assert.match(String(agentQaForbidden.error), /admin or QA/i);
    const returned = expectSuccess(
      await request(baseUrl, "POST", `/api/export-feedback/repairs/${atomicRepair.id}/qa`, adminToken, {
        decision: "RETURN",
        reason: "QA requires clearer authorization evidence",
      }),
      200,
    );
    assert.equal(returned.data.status, "OPEN");
    assert.equal((await prisma.saleExportMaster.findUniqueOrThrow({ where: { saleId: atomicSale.id } })).readyForReexport, false);
    const resubmitted = expectSuccess(
      await request(baseUrl, "POST", `/api/export-feedback/repairs/${atomicRepair.id}/resolve`, ownAgentToken, {
        reason: "Authorization evidence reviewed and resubmitted",
      }),
      200,
    );
    assert.equal(resubmitted.data.status, "QA_PENDING");
    const approved = expectSuccess(
      await request(baseUrl, "POST", `/api/export-feedback/repairs/${atomicRepair.id}/qa`, adminToken, {
        decision: "APPROVE",
        reason: "QA approved corrected details",
      }),
      200,
    );
    assert.equal(approved.data.status, "READY_FOR_REEXPORT");
    assert.equal((await prisma.sale.findUniqueOrThrow({ where: { id: atomicSale.id } })).collectionMethod, "DEBIT_ORDER");
    const readyMasters = expectSuccess(
      await request(baseUrl, "GET", `/api/export-feedback/master?repair=READY&search=${atomicSale.id}`, adminToken),
      200,
    );
    assert.ok(readyMasters.data.records.some((record: JsonRecord) => record.saleId === atomicSale.id));
    assert.ok(readyMasters.data.records.every((record: JsonRecord) => record.repairStatus === "READY_FOR_REEXPORT"));
    const eventDetail = expectSuccess(
      await request(baseUrl, "GET", `/api/export-feedback/master/${atomicSale.id}`, adminToken),
      200,
    );
    const authorizationEvents = (eventDetail.data.events as JsonRecord[]).filter((event) =>
      ["BANK_DETAILS_SAVED", "SUBMITTED_FOR_QA", "QA_APPROVED"].includes(String(event.event)),
    );
    assert.ok(authorizationEvents.length >= 3);
    for (const event of authorizationEvents) assert.equal(event.authorizationReference, "test-recording-atomic-1");

    // Provider failure clears mutable repair authorization/contact fields, but
    // immutable event snapshots must preserve the evidence provenance.
    const failureAfterQaCsv = feedbackCsv(atomicSale.id, "FAILURE", dateAfter(fixtureExportedAt, 300), 3, "Post-QA provider rejection", "post-qa-failure-ref");
    const failureAfterQa = expectSuccess(
      await request(baseUrl, "POST", "/api/export-feedback/commit", adminToken, {
        provider: "NETCASH",
        content: failureAfterQaCsv,
        confirmed: true,
        sourceName: `${sourcePrefix}-post-qa-failure`,
      }),
      201,
    );
    importIds.push(Number(failureAfterQa.data.id));
    const reopenedAfterQaFailure = (await prisma.$queryRawUnsafe<Array<{ status: string; callOutcome: string | null; customerAuthorized: boolean; authorizationReference: string | null }>>(
      `SELECT "status","callOutcome","customerAuthorized","authorizationReference" FROM "bank_detail_repairs" WHERE "id"=$1`,
      atomicRepair.id,
    ))[0];
    assert.ok(reopenedAfterQaFailure);
    assert.equal(reopenedAfterQaFailure.status, "OPEN");
    assert.equal(reopenedAfterQaFailure.callOutcome, null);
    assert.equal(reopenedAfterQaFailure.customerAuthorized, false);
    assert.equal(reopenedAfterQaFailure.authorizationReference, null);
    const preservedEvents = await prisma.$queryRawUnsafe<Array<{ event: string; authorizationReference: string | null }>>(
      `SELECT "event","authorizationReference" FROM "bank_detail_repair_events" WHERE "repairId"=$1 ORDER BY "createdAt"`,
      atomicRepair.id,
    );
    for (const eventName of ["BANK_DETAILS_SAVED", "SUBMITTED_FOR_QA", "QA_APPROVED"]) {
      assert.equal(preservedEvents.find((event) => event.event === eventName)?.authorizationReference, "test-recording-atomic-1");
    }

    const successCsv = feedbackCsv(atomicSale.id, "SUCCESS", dateAfter(fixtureExportedAt, 360), 4, "", "success-ref");
    const successCommit = expectSuccess(
      await request(baseUrl, "POST", "/api/export-feedback/commit", adminToken, {
        provider: "NETCASH",
        content: successCsv,
        confirmed: true,
        sourceName: `${sourcePrefix}-success`,
      }),
      201,
    );
    importIds.push(Number(successCommit.data.id));
    const closedRepair = await prisma.bankDetailRepair.findUniqueOrThrow({ where: { id: atomicRepair.id } });
    assert.equal(closedRepair.status, "CLOSED");
    assert.equal((await prisma.saleExportMaster.findUniqueOrThrow({ where: { saleId: atomicSale.id } })).outcome, "SUCCESS");
    const closedMasters = expectSuccess(
      await request(baseUrl, "GET", `/api/export-feedback/master?repair=CLOSED&search=${atomicSale.id}`, adminToken),
      200,
    );
    assert.ok(closedMasters.data.records.some((record: JsonRecord) => record.saleId === atomicSale.id));
    assert.ok(closedMasters.data.records.every((record: JsonRecord) => record.repairStatus === "CLOSED"));
    const pipelineAfterSuccess = expectSuccess(
      await request(baseUrl, "GET", "/api/export-feedback/pipeline", adminToken),
      200,
    );
    const netcashPipeline = (pipelineAfterSuccess.data.providers as JsonRecord[]).find((provider) => provider.provider === "NETCASH");
    assert.ok(netcashPipeline);
    assert.equal(netcashPipeline.success >= 1, true);
    assert.equal(
      pipelineAfterSuccess.data.stages.providerSuccess,
      (pipelineAfterSuccess.data.providers as JsonRecord[]).reduce((total, provider) => total + provider.success, 0),
    );

    const concurrentCsv = feedbackCsv(concurrencySale.id, "SUCCESS", dateAfter(fixtureExportedAt, 60), 1, "", "concurrent-ref");
    const concurrentResults = await Promise.all([
      request(baseUrl, "POST", "/api/export-feedback/commit", adminToken, {
        provider: "NETCASH",
        content: concurrentCsv,
        confirmed: true,
        sourceName: `${sourcePrefix}-concurrent`,
      }),
      request(baseUrl, "POST", "/api/export-feedback/commit", adminToken, {
        provider: "NETCASH",
        content: concurrentCsv,
        confirmed: true,
        sourceName: `${sourcePrefix}-concurrent`,
      }),
    ]);
    assert.deepEqual(concurrentResults.map((result) => result.status).sort((a, b) => a - b), [200, 201]);
    const concurrentBodies = concurrentResults.map((result) => expectSuccess(result, result.status));
    assert.equal(concurrentBodies.filter((body) => body.data.duplicate === false).length, 1);
    assert.equal(concurrentBodies.filter((body) => body.data.duplicate === true).length, 1);
    for (const body of concurrentBodies) importIds.push(Number(body.data.id));
    const concurrentHash = crypto.createHash("sha256").update(concurrentCsv, "utf8").digest("hex");
    assert.equal(await prisma.feedbackImport.count({ where: { provider: "NETCASH", contentHash: concurrentHash } }), 1);

    const newerCsv = feedbackCsv(concurrencySale.id, "FAILURE", dateAfter(fixtureExportedAt, 240), 1, "Newer controlled result", "newer-ref");
    const newerCommit = expectSuccess(
      await request(baseUrl, "POST", "/api/export-feedback/commit", adminToken, {
        provider: "NETCASH",
        content: newerCsv,
        confirmed: true,
        sourceName: `${sourcePrefix}-newer`,
      }),
      201,
    );
    importIds.push(Number(newerCommit.data.id));
    const staleCsv = feedbackCsv(concurrencySale.id, "SUCCESS", dateAfter(fixtureExportedAt, 180), 99, "", "stale-ref");
    const staleCommit = expectJson(
      await request(baseUrl, "POST", "/api/export-feedback/commit", adminToken, {
        provider: "NETCASH",
        content: staleCsv,
        confirmed: true,
        sourceName: `${sourcePrefix}-stale`,
      }),
      409,
    );
    assert.match(String(staleCommit.error), /newer feedback/i);
    assert.equal(await prisma.feedbackImport.count({ where: { sourceName: `${sourcePrefix}-stale` } }), 0);
    const currentMaster = await prisma.saleExportMaster.findUniqueOrThrow({ where: { saleId: concurrencySale.id } });
    assert.equal(currentMaster.outcome, "FAILURE");
    assert.equal(currentMaster.externalReference, "newer-ref");

    const firstExport = await withIsolatedExport(prisma, [exportSale.id], async () => expectSuccess(
      await request(baseUrl, "POST", "/api/sales/export/run", adminToken),
      200,
    ));
    assert.equal(firstExport.data.totalExported, 1);
    assert.equal(firstExport.data.groups.length, 1);
    assert.equal(firstExport.data.groups[0].channel, "NETCASH");
    assert.equal(firstExport.data.groups[0].collectionMethod, "DEBIT_ORDER");
    assert.equal(firstExport.data.groups[0].count, 1);
    fileExportIds.push(Number(firstExport.data.groups[0].fileExportId));
    const firstRetained = await prisma.exportFileContent.findUniqueOrThrow({ where: { fileExportId: Number(firstExport.data.groups[0].fileExportId) } });
    assert.match(firstRetained.content, /^aes256gcm:v1:/);
    const firstExportSale = await prisma.sale.findUniqueOrThrow({ where: { id: exportSale.id } });
    assert.equal(firstExportSale.status, "QA_APPROVED");
    assert.equal(firstExportSale.foxStatus, "t1");
    const firstExportMaster = await prisma.saleExportMaster.findUniqueOrThrow({ where: { saleId: exportSale.id } });
    assert.equal(firstExportMaster.outcome, null);
    assert.equal(firstExportMaster.provider, "NETCASH");
    assert.ok(firstExportMaster.lastExportedAt instanceof Date);

    const exportFailureCsv = feedbackCsv(exportSale.id, "FAILURE", dateAfter(firstExportMaster.lastExportedAt!, 60), 1, "Correct bank details required", "export-failure-ref");
    const exportFailure = expectSuccess(
      await request(baseUrl, "POST", "/api/export-feedback/commit", adminToken, {
        provider: "NETCASH",
        content: exportFailureCsv,
        confirmed: true,
        sourceName: `${sourcePrefix}-export-failure`,
      }),
      201,
    );
    importIds.push(Number(exportFailure.data.id));
    const exportRepair = await prisma.bankDetailRepair.findFirstOrThrow({ where: { saleId: exportSale.id, status: "OPEN" } });
    await expectSuccess(
      await request(baseUrl, "POST", `/api/export-feedback/repairs/${exportRepair.id}/call-outcome`, ownAgentToken, {
        outcome: "CONTACTED",
        notes: "Customer authorized corrected debit-order mandate",
      }),
      200,
    );
    await expectSuccess(
      await request(baseUrl, "PUT", `/api/export-feedback/repairs/${exportRepair.id}/bank-details`, ownAgentToken, {
        bankName: "Regression Bank",
        accountNumber: TEST_ACCOUNT_NUMBER,
        branchCode: TEST_BRANCH_CODE,
        accountType: "CHEQUE",
        customerAuthorized: true,
        authorizationReference: "test-recording-export-1",
      }),
      200,
    );
    const exportRepairSubmission = await expectSuccess(
      await request(baseUrl, "POST", `/api/export-feedback/repairs/${exportRepair.id}/resolve`, ownAgentToken, {
        reason: "Corrected details ready for isolated re-export",
      }),
      200,
    );
    assert.equal(exportRepairSubmission.data.status, "QA_PENDING");
    // A stale FoxPro marker must not let a QA-pending repair take the
    // ordinary/first-export branch. Only a QA-approved READY repair may
    // unlock corrected export.
    await prisma.sale.update({ where: { id: exportSale.id }, data: { foxStatus: "t" } });
    const blockedWhileQaPending = await withIsolatedExport(prisma, [exportSale.id], async () => expectSuccess(
      await request(baseUrl, "POST", "/api/sales/export/run", adminToken),
      200,
    ));
    assert.equal(blockedWhileQaPending.data.totalExported, 0);
    await expectSuccess(
      await request(baseUrl, "POST", `/api/export-feedback/repairs/${exportRepair.id}/qa`, adminToken, {
        decision: "APPROVE",
        reason: "QA approved corrected details for export",
      }),
      200,
    );

    const correctedExport = await withIsolatedExport(prisma, [exportSale.id], async () => expectSuccess(
      await request(baseUrl, "POST", "/api/sales/export/run", adminToken),
      200,
    ));
    assert.equal(correctedExport.data.totalExported, 1);
    assert.equal(correctedExport.data.groups[0].channel, "NETCASH");
    const correctedFileId = Number(correctedExport.data.groups[0].fileExportId);
    fileExportIds.push(correctedFileId);
    const retained = await prisma.exportFileContent.findUniqueOrThrow({ where: { fileExportId: correctedFileId } });
    assert.match(retained.content, /^aes256gcm:v1:/);
    assert.equal(retained.content.includes(TEST_ACCOUNT_NUMBER), false);
    assert.equal(retained.content.includes(TEST_BRANCH_CODE), false);
    const download = await request(baseUrl, "GET", `/api/sales/export/files/${correctedFileId}/download`, adminToken);
    assert.equal(download.status, 200);
    assert.match(download.headers.get("content-type") ?? "", /text\/csv/);
    assert.match(String(download.body), /BankName,AccountNumber,BranchCode,AccountType/);
    assert.match(String(download.body), new RegExp(TEST_ACCOUNT_NUMBER));
    assert.match(String(download.body), new RegExp(TEST_BRANCH_CODE));
    const correctedMaster = await prisma.saleExportMaster.findUniqueOrThrow({ where: { saleId: exportSale.id } });
    assert.equal(correctedMaster.provider, "NETCASH");
    assert.ok(correctedMaster.lastExportedAt instanceof Date);
    const reexportedRepair = await prisma.bankDetailRepair.findUniqueOrThrow({ where: { id: exportRepair.id } });
    assert.equal(reexportedRepair.status, "REEXPORTED");
    const reexportedMasters = expectSuccess(
      await request(baseUrl, "GET", `/api/export-feedback/master?repair=REEXPORTED&search=${exportSale.id}`, adminToken),
      200,
    );
    assert.ok(reexportedMasters.data.records.some((record: JsonRecord) => record.saleId === exportSale.id));
    assert.ok(reexportedMasters.data.records.every((record: JsonRecord) => record.repairStatus === "REEXPORTED"));

    const successAfterReexportCsv = feedbackCsv(
      exportSale.id,
      "SUCCESS",
      dateAfter(correctedMaster.lastExportedAt!, 60),
      2,
      "",
      "success-after-reexport-ref",
    );
    const successAfterReexport = expectSuccess(
      await request(baseUrl, "POST", "/api/export-feedback/commit", adminToken, {
        provider: "NETCASH",
        content: successAfterReexportCsv,
        confirmed: true,
        sourceName: `${sourcePrefix}-success-after-reexport`,
      }),
      201,
    );
    importIds.push(Number(successAfterReexport.data.id));
    const closedReexportRepair = await prisma.bankDetailRepair.findUniqueOrThrow({ where: { id: exportRepair.id } });
    assert.equal(closedReexportRepair.status, "CLOSED");
    assert.equal((await prisma.saleExportMaster.findUniqueOrThrow({ where: { saleId: exportSale.id } })).outcome, "SUCCESS");

    const finalSales = await prisma.sale.findMany({
      where: { id: { in: saleIds } },
      select: { id: true, status: true, foxStatus: true },
    });
    assert.deepEqual(
      finalSales.sort((a, b) => a.id - b.id).map((sale) => [sale.id, sale.status]),
      saleIds.slice().sort((a, b) => a - b).map((id) => [id, id === exportSale.id ? "QA_APPROVED" : "QA_PENDING"]),
    );
    assert.equal(await prisma.policy.count({ where: { id: { in: policyIds }, status: "PENDING" } }), policyIds.length);
    assert.equal(await prisma.activationEarning.count({ where: { saleId: { in: saleIds } } }), 0);
    assert.equal(await prisma.commission.count({ where: { saleId: { in: saleIds } } }), 0);

    console.log("export-feedback development integration regression passed");
    console.log("Coverage: pipeline contract/full-native counts/read-only behavior, raw-T QA-pending exclusion, Guardrisk QLINK label, fresh-role denial, feedback success reflection; HTTP preview, wrong-provider/unexported rejection, atomic rejection, failure/repair, agent ownership, bank encryption, authorized resolve, concurrent idempotency, stale conflict, isolated exports, all-file encryption, retained corrected CSV/download, success after REEXPORTED, and no activation/earnings.");
    console.log("Limitation: export candidate selection is parameter-isolated to these seeded sale IDs; the test does not run against or mutate unrelated eligible development sales.");
  } finally {
    if (server) {
      try {
        await close(server);
      } catch {
        // Cleanup below remains best effort even if the local listener is
        // already closed.
      }
    }
    const [{ default: prisma }] = await Promise.all([import("../src/lib/prisma")]);
    try {
      // Discover only this run's imports in case an assertion happened after a
      // response was committed but before its ID was recorded locally.
      const discoveredImports = await prisma.feedbackImport.findMany({
        where: { sourceName: { startsWith: sourcePrefix } },
        select: { id: true },
      });
      const allImportIds = [...new Set([...importIds, ...discoveredImports.map((row) => row.id)])];
      if (allImportIds.length) {
        await prisma.feedbackImportRow.deleteMany({ where: { feedbackImportId: { in: allImportIds } } });
        await prisma.saleExportMaster.deleteMany({ where: { feedbackImportId: { in: allImportIds } } });
        await prisma.feedbackImport.deleteMany({ where: { id: { in: allImportIds } } });
      }
      if (saleIds.length) {
        await prisma.bankDetailRepairEvent.deleteMany({ where: { repairId: { in: (await prisma.bankDetailRepair.findMany({ where: { saleId: { in: saleIds } }, select: { id: true } })).map((row) => row.id) } } });
        const repairIds = (await prisma.bankDetailRepair.findMany({ where: { saleId: { in: saleIds } }, select: { id: true } })).map((row) => row.id);
        if (repairIds.length) {
          await prisma.secureBankDetail.deleteMany({ where: { repairId: { in: repairIds } } });
          await prisma.bankDetailRepair.deleteMany({ where: { id: { in: repairIds } } });
        }
        await prisma.saleExportMaster.deleteMany({ where: { saleId: { in: saleIds } } });
        await prisma.qualityCheck.deleteMany({ where: { saleId: { in: saleIds } } });
        await prisma.activationEarning.deleteMany({ where: { saleId: { in: saleIds } } });
        await prisma.commission.deleteMany({ where: { saleId: { in: saleIds } } });
      }
      if (fileExportIds.length) {
        await prisma.fileExport.deleteMany({ where: { id: { in: [...new Set(fileExportIds)] } } });
      }
      if (ambassadorIds.length) {
        await prisma.auditLog.deleteMany({ where: { userId: { in: ambassadorIds.map(String) }, action: { in: ["FEEDBACK_IMPORT", "EXPORT_RUN"] } } });
      }
      if (policyIds.length) await prisma.policy.deleteMany({ where: { id: { in: policyIds } } });
      if (saleIds.length) await prisma.sale.deleteMany({ where: { id: { in: saleIds } } });
      if (clientIds.length) await prisma.client.deleteMany({ where: { id: { in: clientIds } } });
      if (ambassadorIds.length) await prisma.ambassador.deleteMany({ where: { id: { in: ambassadorIds } } });
      // The product has no dependent rows after the seeded sales are removed.
      await prisma.product.deleteMany({ where: { code: `FB-REG-${runId}` } });
    } finally {
      await prisma.$disconnect();
      // Do not inspect or restore any caller-provided secret.  This test is a
      // standalone process and its ephemeral values end with this run.
      delete process.env.JWT_SECRET;
      delete process.env.BANK_DETAILS_ENCRYPTION_KEY;
    }
  }
}

void main().catch((error: unknown) => {
  // Keep failure output generic enough that a provider payload or database
  // connection string can never be echoed as part of this test's diagnostics.
  console.error("export-feedback development integration regression failed:", error instanceof Error ? error.message : "unknown error");
  process.exitCode = 1;
});