import assert from "node:assert/strict";
import {
  applyConfirmedCorrections,
  correctionStatus,
  setRegisterCorrectionDbForTests,
} from "../src/services/register-corrections";

const corrections: any[] = [];
const sales = [
  {
    id: 99, source: "HISTORICAL_REGISTER:2559", status: "NEW",
    leadId: null, referralId: null, attributedAmbassadorId: null,
    policy: { id: 77, status: "PENDING" },
  },
];
const policies = [{ id: 77, saleId: 99, status: "PENDING", endDate: null }];
const audits: any[] = [];
let archiveWrites = 0;
let financeWrites = 0;
const advisoryKeys: string[] = [];

const expectedRows = [
  [2558, "LIFESAVER_24", 2558, "PERSAL", "same-id"],
  [2559, "LIFESAVER_24", 2559, "NETCASH", "same-id"],
  [4863, "LEGAL", 183, "NETCASH", "agent-id"],
  [5966, "LEGAL", 1286, "NETCASH", "agent-id"],
  [10069, "LEGAL", 5389, "PERSAL", "agent-id"],
  [5709, "LEGAL", 1029, "NETCASH", "P12345678"],
].map(([id, registerType, sourceRowNumber, deductionType, idNumber]) => ({
  id, registerType, sourceSheet: "Active", sourceRowNumber, rowKind: "DATA",
  salesAgent: null, deductionType, idNumber,
}));

const fakeDb: any = {
  ambassador: { findUnique: async () => ({ role: "ADMIN", isActive: true }) },
  $transaction: async (callback: any) => callback(fakeDb),
  $executeRawUnsafe: async (sql: string, ...values: any[]) => {
    if (sql.includes("pg_advisory_xact_lock")) advisoryKeys.push(String(values[0]));
    if (/UPDATE|DELETE/.test(sql) && sql.includes("historical_register_rows")) archiveWrites++;
    if (/payment|earning|commission/i.test(sql)) financeWrites++;
    if (sql.includes(`INSERT INTO "historical_register_corrections"`)) {
      const [sourceRowId, salesAgent, identityType, confirmedStatus, note, verifiedBy] = values;
      if (!corrections.some((item) => item.sourceRowId === sourceRowId)) {
        corrections.push({ sourceRowId, salesAgent, identityType, confirmedStatus, note, verifiedBy });
      }
    }
    return 1;
  },
  $queryRawUnsafe: async (sql: string) => {
    if (sql.includes(`FROM "historical_register_rows"`)) return expectedRows;
    if (sql.includes(`FROM "historical_register_corrections"`)) return corrections;
    throw new Error(`Unexpected query: ${sql}`);
  },
  $queryRaw: async () => [{ id: 99 }],
  sale: {
    findFirst: async ({ where }: any) => sales.find((item) => item.source === where.source) ?? null,
    updateMany: async () => ({ count: 0 }),
    findUnique: async ({ where }: any) => sales.find((item) => item.id === where.id) ?? null,
    update: async ({ where, data }: any) => {
      const sale = sales.find((item) => item.id === where.id)!;
      Object.assign(sale, data);
      return sale;
    },
  },
  policy: {
    findUnique: async ({ where }: any) => policies.find((item) => item.id === where.id) ?? null,
    update: async ({ where, data }: any) => {
      const policy = policies.find((item) => item.id === where.id)!;
      Object.assign(policy, data);
      sales[0].policy.status = policy.status;
      return policy;
    },
  },
  auditLog: { create: async ({ data }: any) => { audits.push(data); return data; } },
};

async function main() {
  setRegisterCorrectionDbForTests(fakeDb);
  const first = await applyConfirmedCorrections(7);
  assert.equal(first.appliedCount, 6);
  assert.equal(first.pendingCount, 0);
  assert.equal(corrections.length, 6);
  assert.equal(sales[0].status, "CANCELLED");
  assert.equal(policies[0].status, "CANCELLED");
  assert.equal(archiveWrites, 0, "the immutable archive must not be updated");
  assert.equal(financeWrites, 0, "corrections must not write finance/remuneration data");
  assert.deepEqual(audits[0].details, {
    correctionCount: 6, agentCorrections: 3, identityClassifications: 1, statusConfirmations: 2,
  });
  const retry = await applyConfirmedCorrections(7);
  assert.equal(retry.appliedCount, 6);
  assert.equal(corrections.length, 6, "retry must not duplicate overlays");
  assert.equal((await correctionStatus()).pendingCount, 0);
  assert(advisoryKeys.every((key) => key === "historical-register-operational-promotion-v1"));
  sales[0].status = "QA_APPROVED";
  const policyBefore = policies[0].status;
  await assert.rejects(
    applyConfirmedCorrections(7),
    /unexpected workflow state/,
    "a concurrent or unexpected workflow state must be rejected",
  );
  assert.equal(sales[0].status, "QA_APPROVED", "the guard must not overwrite the newer sale state");
  assert.equal(policies[0].status, policyBefore, "the guard must not overwrite the policy state");
  setRegisterCorrectionDbForTests();
  console.log("register correction guard, lifecycle, and idempotency tests passed");
}

main().catch((error) => {
  setRegisterCorrectionDbForTests();
  console.error(error);
  process.exitCode = 1;
});