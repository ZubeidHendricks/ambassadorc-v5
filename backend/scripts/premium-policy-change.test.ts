import assert from "node:assert/strict";
import { test } from "node:test";
import { Prisma } from "@prisma/client";
import { requestPolicyPremiumChange, decidePolicyPremiumChange, dispatchPremiumNotice, PremiumPolicyError } from "../src/services/premium-policy-change";
import { sendPremiumNoticeDocument } from "../src/services/premium-notice-transport";

function fixture() {
  const policy = { id: 4, status: "ACTIVE", premiumAmount: new Prisma.Decimal("100.00"), product: { name: "LifeSaver Legal" } };
  const changes: any[] = [];
  let nextId = 1;
  const tx: any = {
    $queryRaw: async () => [{ id: 4 }],
    policy: {
      findUnique: async () => policy,
      update: async ({ data }: any) => { policy.premiumAmount = data.premiumAmount; return policy; },
    },
    premiumChange: {
      findFirst: async () => changes.find(c => c.status === "PENDING") ?? null,
      findUnique: async ({ where }: any) => changes.find(c => c.id === where.id) ?? null,
      findUniqueOrThrow: async ({ where }: any) => changes.find(c => c.id === where.id)!,
      create: async ({ data }: any) => {
        const change = { ...data, id: nextId++, status: "PENDING", noticeStatus: "NOT_SENT" };
        changes.push(change);
        return change;
      },
      updateMany: async ({ where, data }: any) => {
        const change = changes.find(c => c.id === where.id
          && (!where.status || c.status === where.status)
          && (!where.noticeStatus || (typeof where.noticeStatus === "string"
            ? c.noticeStatus === where.noticeStatus : where.noticeStatus.in.includes(c.noticeStatus))));
        if (!change) return { count: 0 };
        Object.assign(change, data);
        return { count: 1 };
      },
    },
    auditLog: { create: async () => ({}) },
  };
  const db: any = { ...tx, $transaction: async (callback: any) => callback(tx) };
  return { db, changes, policy };
}

const request = { policyId: 4, expectedAmount: 100, newAmount: 120, reason: "Annual review",
  effectiveDate: "2025-01-01", actorId: 1, ipAddress: null };

test("stale old amount and duplicate pending request fail without changing the policy", async () => {
  const { db, policy } = fixture();
  await assert.rejects(requestPolicyPremiumChange(db, { ...request, expectedAmount: 99 }), (err: any) => err.statusCode === 409);
  await requestPolicyPremiumChange(db, request);
  await assert.rejects(requestPolicyPremiumChange(db, request), (err: any) => err.statusCode === 409);
  assert.equal(policy.premiumAmount.toString(), "100");
});

test("future requests remain pending; due approval updates once; stale approvals roll back", async () => {
  const { db, changes, policy } = fixture();
  await requestPolicyPremiumChange(db, { ...request, effectiveDate: "2099-01-01" });
  await assert.rejects(decidePolicyPremiumChange(db, { id: 1, status: "APPROVED", confirmed: true, actorId: 1, ipAddress: null,
    now: new Date("2025-01-01") }), (err: any) => err.statusCode === 409);
  assert.equal(changes[0].status, "PENDING");
  assert.equal(policy.premiumAmount.toString(), "100");
  await assert.rejects(decidePolicyPremiumChange(db, { id: 1, status: "APPROVED", confirmed: false, actorId: 1, ipAddress: null,
    now: new Date("2099-01-01") }), (err: any) => err.statusCode === 400);
  policy.premiumAmount = new Prisma.Decimal("105");
  await assert.rejects(decidePolicyPremiumChange(db, { id: 1, status: "APPROVED", confirmed: true, actorId: 1, ipAddress: null,
    now: new Date("2099-01-01") }), (err: any) => err.statusCode === 409);
  assert.equal(changes[0].status, "PENDING");
  policy.premiumAmount = new Prisma.Decimal("100");
  await decidePolicyPremiumChange(db, { id: 1, status: "APPROVED", confirmed: true, actorId: 1, ipAddress: null,
    now: new Date("2099-01-01") });
  assert.equal(policy.premiumAmount.toString(), "120");
  await assert.rejects(decidePolicyPremiumChange(db, { id: 1, status: "APPROVED", confirmed: true, actorId: 1, ipAddress: null,
    now: new Date("2099-01-01") }), (err: any) => err.statusCode === 409);
});

test("legacy automatic dispatch stays unsent and directs staff to personalised delivery", async () => {
  const { db, changes } = fixture();
  await requestPolicyPremiumChange(db, request);
  changes[0].status = "APPROVED";
  changes[0].policy = { policyNumber: "POL-4", client: { cellphone: "0710000000", firstName: "Test" }, product: {} };
  let sends = 0;
  const unconfigured: any = async () => { sends++; return { sent: false, configured: false }; };
  const first = await dispatchPremiumNotice(db, 1, unconfigured);
  assert.equal(first.noticeStatus, "NOT_SENT");
  assert.match(first.noticeError, /Personalised Documents/);
  // No live transport: mocked provider acceptance only.
  const accepted: any = async () => { sends++; return { sent: true, configured: true }; };
  const second = await dispatchPremiumNotice(db, 1, accepted);
  assert.equal(second.noticeStatus, "NOT_SENT");
  await dispatchPremiumNotice(db, 1, accepted);
  assert.equal(sends, 0);
});

test("approval cannot change a product without a supported protected notice", async () => {
  const { db, changes, policy } = fixture();
  await requestPolicyPremiumChange(db, request);
  policy.product.name = "LifeSaver24 Basic";
  await assert.rejects(decidePolicyPremiumChange(db, { id: 1, status: "APPROVED",
    confirmed: true, actorId: 1, ipAddress: null }), /notice template/);
  assert.equal(policy.premiumAmount.toString(), "100");
  assert.equal(changes[0].status, "PENDING");
  policy.product.name = "LifeSaver Legal";
  changes[0].newAmount = new Prisma.Decimal("90");
  await assert.rejects(decidePolicyPremiumChange(db, { id: 1, status: "APPROVED",
    confirmed: true, actorId: 1, ipAddress: null }), /increases only/);
  assert.equal(policy.premiumAmount.toString(), "100");
});

test("document path cannot dispatch a pending native notice or resend an accepted notice", async () => {
  const { db, changes } = fixture();
  await requestPolicyPremiumChange(db, request);
  let sends = 0;
  const transport: any = async () => { sends++; return { sent: true, configured: true, providerId: "provider-1" }; };
  await dispatchPremiumNotice(db, 1, transport);
  assert.equal(sends, 0);
  changes[0].status = "APPROVED";
  changes[0].policy = { policyNumber: "POL-4", client: { cellphone: "0710000000", firstName: "Test" }, product: {} };
  const accepted = await dispatchPremiumNotice(db, 1, transport);
  assert.equal(accepted.noticeProviderId, undefined);
  changes[0].noticeStatus = "ACCEPTED";
  await dispatchPremiumNotice(db, 1, transport);
  assert.equal(changes[0].noticeStatus, "ACCEPTED");
  assert.equal(sends, 0);
});

test("transport captures provider request ID and never treats timeout as safe retry", async () => {
  const previousFetch = global.fetch;
  const previousId = process.env.ULTRAMSG_INSTANCE_ID;
  const previousToken = process.env.ULTRAMSG_TOKEN;
  try {
    process.env.ULTRAMSG_INSTANCE_ID = "test-instance";
    process.env.ULTRAMSG_TOKEN = "test-token";
    global.fetch = (async () => ({ ok: true, json: async () => ({ sent: "true", id: "msg-42" }) })) as any;
    const accepted = await sendPremiumNoticeDocument("0710000000", "notice.pdf", Buffer.from("pdf"), "notice");
    assert.equal(accepted.providerId, "msg-42");
    assert.equal(accepted.sent, true);
    global.fetch = (async () => { throw new Error("timeout"); }) as any;
    const uncertain = await sendPremiumNoticeDocument("0710000000", "notice.pdf", Buffer.from("pdf"), "notice");
    assert.equal(uncertain.sent, false);
    assert.equal(uncertain.uncertain, true);
  } finally {
    global.fetch = previousFetch;
    if (previousId === undefined) delete process.env.ULTRAMSG_INSTANCE_ID;
    else process.env.ULTRAMSG_INSTANCE_ID = previousId;
    if (previousToken === undefined) delete process.env.ULTRAMSG_TOKEN;
    else process.env.ULTRAMSG_TOKEN = previousToken;
  }
});