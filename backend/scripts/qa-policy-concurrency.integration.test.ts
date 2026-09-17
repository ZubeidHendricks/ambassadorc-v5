import assert from "node:assert/strict";
import crypto from "node:crypto";
import { Prisma, SaleStatus, QualityCheckStatus } from "@prisma/client";
import prisma from "../src/lib/prisma";
import { SaleLifecycleError } from "../src/services/sale-lifecycle-lock";
import {
  createNativeQaCheck,
  createPolicyForSale,
  reviewNativeQaCheck,
} from "../src/services/sale-qa-policy";
import { transitionLinkedPolicyStatus } from "../src/services/policy-activation";

// Real PostgreSQL transactions, not mocked locks. Never run against production.
// NODE_ENV=development npm run test:qa-policy-concurrency
if (process.env.NODE_ENV !== "development" || !process.env.DATABASE_URL || process.env.REPLIT_DEPLOYMENT === "1") {
  throw new Error("This isolated fixture test requires the development database and NODE_ENV=development.");
}

type Tx = Prisma.TransactionClient;
const runId = crypto.randomBytes(6).toString("hex");
const source = `qa-policy-regression-${runId}`;
const saleIds: number[] = [];
let actorId: number | undefined;
let clientId: number | undefined;
let productId: number | undefined;
let policySequence = 0;
let passed = 0;
const options = { maxWait: 5_000, timeout: 10_000 };
const transaction = <T>(work: (tx: Tx) => Promise<T>) => prisma.$transaction(work, options);

function deferred() {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function conflict(error: unknown): boolean {
  assert.ok(error instanceof SaleLifecycleError, "expected a domain conflict, not a raw database error");
  assert.equal(error.statusCode, 409);
  return true;
}

/**
 * Hold a real winning transaction after its service operation has written.
 * Invoke the competitor on another connection before releasing the winner.
 * This proves genuine overlap deterministically, without timing sleeps or
 * intercepting the lock query. It exercises both orderings of the same race.
 */
async function competing<T>(winner: (tx: Tx) => Promise<T>, loser: (tx: Tx) => Promise<unknown>): Promise<T> {
  const ready = deferred();
  const release = deferred();
  const first = transaction(async tx => {
    try {
      const result = await winner(tx);
      ready.resolve();
      await release.promise;
      return result;
    } catch (error) {
      ready.reject(error);
      throw error;
    }
  });
  // Handle an early rejection while the readiness barrier is being awaited.
  void first.catch(() => {});
  try {
    await ready.promise;
    await assert.rejects(transaction(loser), conflict);
  } finally {
    release.resolve();
    await first;
  }
  return first;
}

async function fixture(status: SaleStatus = "QA_APPROVED", qaStatus?: QualityCheckStatus) {
  const sale = await prisma.sale.create({
    data: {
      clientId: clientId!, productId: productId!, agentId: actorId!,
      status, source,
      // Prevent the application's export scheduler from selecting test rows.
      foxStatus: "t1",
      ...(qaStatus ? { qualityChecks: { create: { checkerId: actorId!, status: qaStatus } } } : {}),
    },
  });
  saleIds.push(sale.id);
  return sale;
}

function qa(tx: Tx, saleId: number) {
  return createNativeQaCheck(tx, { saleId, checkerId: actorId! });
}

function policy(tx: Tx, saleId?: number) {
  return createPolicyForSale(tx, {
    clientId: clientId!, productId: productId!, saleId, premiumAmount: 25,
    policyNumber: `QA-RACE-${runId}-${++policySequence}`, actorId: actorId!,
  });
}

function verdict(tx: Tx, id: number, status: QualityCheckStatus) {
  return reviewNativeQaCheck(tx, { id, status, notes: `Regression ${status}`, reviewerId: actorId! });
}

async function state(saleId: number) {
  const row = await prisma.sale.findUniqueOrThrow({
    where: { id: saleId }, include: { policy: true, qualityChecks: { orderBy: { id: "asc" } } },
  });
  const auditCount = await prisma.auditLog.count({
    where: { userId: String(actorId), details: { path: ["saleId"], equals: saleId } },
  });
  return { ...row, auditCount };
}

async function check(name: string, test: () => Promise<void>) {
  await test();
  passed++;
  console.log(`PASS ${name}`);
}

async function main() {
  // All identifying data is synthetic and unique to this run. Setup is atomic.
  const setup = await transaction(async tx => {
    const actor = await tx.ambassador.create({ data: {
      firstName: "QA Race", lastName: "Regression", mobileNo: `T${runId}`,
      passwordHash: "not-a-login-password", role: "ADMIN", isActive: false,
      department: "Regression", province: "GAUTENG", acceptTerms: false,
    } });
    const client = await tx.client.create({ data: {
      firstName: "Synthetic", lastName: "QA Race", idNumber: `TEST${runId}`, cellphone: `T${runId}`,
    } });
    const product = await tx.product.create({ data: {
      name: source, code: source, type: "LIFE_COVER", premiumAmount: 25, isActive: false,
    } });
    return { actor, client, product };
  });
  actorId = setup.actor.id;
  clientId = setup.client.id;
  productId = setup.product.id;

  await check("policy wins: concurrent QA creation rejected; no partial check/status/audit", async () => {
    const sale = await fixture("QA_APPROVED", "PASSED");
    await competing(tx => policy(tx, sale.id), tx => qa(tx, sale.id));
    const saved = await state(sale.id);
    assert.equal(saved.status, "QA_APPROVED");
    assert.equal(saved.policy?.status, "PENDING");
    assert.deepEqual(saved.qualityChecks.map(q => q.status), ["PASSED"]);
    assert.equal(saved.auditCount, 1);
    await assert.rejects(transaction(tx => qa(tx, sale.id)), conflict);
  });

  await check("QA wins: concurrent policy rejected; no partial policy/status/audit", async () => {
    const sale = await fixture("QA_APPROVED", "PASSED");
    await competing(tx => qa(tx, sale.id), tx => policy(tx, sale.id));
    const saved = await state(sale.id);
    assert.equal(saved.status, "QA_PENDING");
    assert.equal(saved.policy, null);
    assert.deepEqual(saved.qualityChecks.map(q => q.status), ["PASSED", "PENDING"]);
    assert.equal(saved.auditCount, 1);
    await assert.rejects(transaction(tx => policy(tx, sale.id)), conflict);
  });

  await check("two QA creations leave exactly one pending check", async () => {
    const sale = await fixture("QA_REJECTED");
    await competing(tx => qa(tx, sale.id), tx => qa(tx, sale.id));
    const saved = await state(sale.id);
    assert.equal(saved.qualityChecks.length, 1);
    assert.equal(saved.qualityChecks[0].status, "PENDING");
    assert.equal(saved.status, "QA_PENDING");
    assert.equal(saved.auditCount, 1);
    await assert.rejects(transaction(tx => qa(tx, sale.id)), conflict);
  });

  await check("two policy creations leave exactly one policy", async () => {
    const sale = await fixture("QA_APPROVED", "PASSED");
    await competing(tx => policy(tx, sale.id), tx => policy(tx, sale.id));
    assert.equal(await prisma.policy.count({ where: { saleId: sale.id } }), 1);
    assert.equal((await state(sale.id)).auditCount, 1);
    await assert.rejects(transaction(tx => policy(tx, sale.id)), conflict);
  });

  for (const status of ["PASSED", "FAILED", "ESCALATED"] as const) {
    await check(`${status} verdict overlaps policy setup: one commit, coherent state`, async () => {
      const sale = await fixture("QA_PENDING", "PENDING");
      const initial = await state(sale.id);
      const qaId = initial.qualityChecks[0].id;
      await competing(tx => verdict(tx, qaId, status), tx => policy(tx, sale.id));
      const saved = await state(sale.id);
      assert.equal(saved.policy, null);
      assert.equal(saved.qualityChecks[0].status, status);
      assert.equal(saved.qualityChecks[0].notes, `Regression ${status}`);
      assert.ok(saved.qualityChecks[0].checkedAt);
      assert.equal(saved.status, status === "PASSED" ? "QA_APPROVED" : status === "FAILED" ? "QA_REJECTED" : "QA_PENDING");
      assert.equal(saved.auditCount, 1);
      // Normal, non-overlapping QA pass -> policy setup remains valid.
      if (status === "PASSED") {
        await transaction(tx => policy(tx, sale.id));
        assert.equal((await state(sale.id)).policy?.status, "PENDING");
      } else {
        await assert.rejects(transaction(tx => policy(tx, sale.id)), conflict);
      }
    });
  }

  await check("conflicting verdicts cannot overwrite the committed decision", async () => {
    const sale = await fixture("QA_PENDING", "PENDING");
    const qaId = (await state(sale.id)).qualityChecks[0].id;
    await competing(tx => verdict(tx, qaId, "PASSED"), tx => verdict(tx, qaId, "FAILED"));
    const saved = await state(sale.id);
    assert.equal(saved.status, "QA_APPROVED");
    assert.equal(saved.qualityChecks[0].status, "PASSED");
    assert.equal(saved.auditCount, 1);
    await assert.rejects(transaction(tx => verdict(tx, qaId, "FAILED")), /already been processed/i);
  });

  await check("inconsistent approved sale with pending QA cannot acquire a policy", async () => {
    const sale = await fixture("QA_APPROVED", "PENDING");
    await assert.rejects(transaction(tx => policy(tx, sale.id)), conflict);
    const saved = await state(sale.id);
    assert.equal(saved.policy, null);
    assert.equal(saved.status, "QA_APPROVED");
    assert.equal(saved.qualityChecks[0].status, "PENDING");
    assert.equal(saved.auditCount, 0);
  });

  await check("transaction failure rolls back QA, sale changes and audit together", async () => {
    const sale = await fixture("QA_REJECTED");
    await assert.rejects(transaction(async tx => {
      await qa(tx, sale.id);
      throw new Error("Deliberate regression rollback");
    }), /Deliberate regression rollback/);
    const saved = await state(sale.id);
    assert.equal(saved.status, "QA_REJECTED");
    assert.equal(saved.qualityChecks.length, 0);
    assert.equal(saved.policy, null);
    assert.equal(saved.auditCount, 0);
    // A rolled-back transaction releases its lock.
    await transaction(tx => qa(tx, sale.id));
  });

  await check("transaction failure rolls back policy and audit together", async () => {
    const sale = await fixture("QA_APPROVED", "PASSED");
    await assert.rejects(transaction(async tx => {
      await policy(tx, sale.id);
      throw new Error("Deliberate policy rollback");
    }), /Deliberate policy rollback/);
    const saved = await state(sale.id);
    assert.equal(saved.policy, null);
    assert.equal(saved.status, "QA_APPROVED");
    assert.equal(saved.auditCount, 0);
    await transaction(tx => policy(tx, sale.id));
  });

  await check("unrelated sales remain independently writable", async () => {
    const one = await fixture("QA_REJECTED");
    const two = await fixture("QA_REJECTED");
    await transaction(async tx => {
      await qa(tx, one.id);
      await transaction(other => qa(other, two.id));
    });
    assert.equal((await state(one.id)).qualityChecks.length, 1);
    assert.equal((await state(two.id)).qualityChecks.length, 1);
  });

  await check("policy activation owns the linked sale during a competing QA request", async () => {
    const sale = await fixture("QA_APPROVED", "PASSED");
    const linked = await transaction(tx => policy(tx, sale.id));
    await competing(tx => transitionLinkedPolicyStatus(tx, linked.id, "ACTIVE"), tx => qa(tx, sale.id));
    const saved = await state(sale.id);
    assert.equal(saved.policy?.status, "ACTIVE");
    assert.equal(saved.status, "ACTIVE");
    assert.deepEqual(saved.qualityChecks.map(q => q.status), ["PASSED"]);
    await assert.rejects(transaction(tx => qa(tx, sale.id)), conflict);
  });

  assert.equal(await prisma.activationEarning.count({ where: { saleId: { in: saleIds } } }), 0,
    "unattributed synthetic sales must not create activation earnings");
  console.log(`${passed} real-database QA/policy concurrency regressions passed.`);
}

async function cleanup() {
  if (!actorId) return;
  // Only fixture-owned records are deleted; never truncate shared tables.
  await transaction(async tx => {
    await tx.auditLog.deleteMany({ where: { userId: String(actorId) } });
    await tx.qualityCheck.deleteMany({ where: { saleId: { in: saleIds } } });
    await tx.policy.deleteMany({ where: { clientId: clientId!, productId: productId! } });
    await tx.sale.deleteMany({ where: { id: { in: saleIds }, source } });
    await tx.client.delete({ where: { id: clientId! } });
    await tx.product.delete({ where: { id: productId! } });
    await tx.ambassador.delete({ where: { id: actorId } });
  });
  assert.equal(await prisma.sale.count({ where: { source } }), 0, "fixture cleanup must remove all test sales");
}

main()
  .catch(error => { console.error(error); process.exitCode = 1; })
  .finally(async () => {
    try { await cleanup(); }
    finally { await prisma.$disconnect(); }
  });