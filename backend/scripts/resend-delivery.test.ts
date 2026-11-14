import assert from "node:assert/strict";
import { createHmac, randomUUID, createHash } from "node:crypto";
import { Resend } from "resend";
import prisma from "../src/lib/prisma";
import { withTestRecords, productionRecordWhere, filterNestedTestRecords } from "../src/lib/test-records";
import { sendDocumentEmail, emailConfiguration, verifyResendEvent } from "../src/services/resend-delivery";
import { deliverWelcomePack } from "../src/services/document-email-pack";
import { recordEmailEvent } from "../src/routes/resend-webhook";
import { nativeSaleExportEligibilityWhere } from "../src/exports/eligibility";
import { campaignEligibility } from "../src/services/premium-campaign-rules";
import { runInternalWelcomeTest, internalWelcomeRecipients } from "../src/services/internal-welcome-test";

async function main() {
  // All credentials below are synthetic and scoped to this isolated process.
  // Never read or echo configured secret values.
  delete process.env.RESEND_API_KEY;
  delete process.env.RESEND_FROM_EMAIL;
  assert.equal(emailConfiguration().configured, false);
  assert.equal(internalWelcomeRecipients.length, 4);
  assert.equal(new Set(internalWelcomeRecipients.map(r => r.email)).size, 4);
  await assert.rejects(runInternalWelcomeTest(1, {
    password: "Synthetic-Test-Password", confirm: true, passwordSharedSeparately: true,
  }), /not configured; no records created/);
  let calls = 0;
  const captured: any[] = [];
  const fake = {
    domains: { list: async () => ({ data: { data: [{ id: "mock-domain", name: "example.invalid" }], has_more: false } }),
      get: async () => ({ data: { status: "verified", records: [] } }) },
    emails: { send: async (body: any, options: any) => {
      calls++; captured.push({ body, options }); return { data: { id: "mock-message" } };
    } },
  } as unknown as Resend;
  const input = { to: "fixture@example.invalid", subject: "[TEST] Fixture", text: "No action needed",
    attachments: [{ filename: "fixture.pdf", content: Buffer.from("%PDF-mock") }], key: randomUUID() };
  await assert.rejects(sendDocumentEmail(input, fake), /not configured/);
  assert.equal(calls, 0);
  process.env.RESEND_API_KEY = "synthetic-test-only";
  process.env.RESEND_FROM_EMAIL = "Fixture <fixture@example.invalid>";
  delete process.env.RESEND_REPLY_TO;
  assert.equal((await sendDocumentEmail(input, fake)).sent, true);
  assert.deepEqual(captured[0].body.to, [input.to]);
  assert.equal(captured[0].body.cc, undefined);
  assert.equal(captured[0].body.bcc, undefined);
  assert.equal(captured[0].options.idempotencyKey, input.key);
  assert.deepEqual(captured[0].body.attachments[0].content, input.attachments[0].content);
  await assert.rejects(sendDocumentEmail({ ...input, to: "a@example.invalid,b@example.invalid" }, fake), /single valid/);
  const unverified = { ...fake, domains: { ...fake.domains, get: async () => ({ data: { status: "pending" } }) } } as any;
  await assert.rejects(sendDocumentEmail(input, unverified), /verification/);
  assert.equal(calls, 1);
  const secretBytes = Buffer.from("synthetic-webhook-fixture-only-32b");
  process.env.RESEND_WEBHOOK_SECRET = `whsec_${secretBytes.toString("base64")}`;
  const id = "evt_mock", timestamp = String(Math.floor(Date.now() / 1000));
  const payload = JSON.stringify({ type: "email.delivered", created_at: new Date().toISOString(), data: { email_id: "mock-message" } });
  const signature = "v1," + createHmac("sha256", secretBytes).update(`${id}.${timestamp}.${payload}`).digest("base64");
  assert.equal(verifyResendEvent(payload, { id, timestamp, signature }).type, "email.delivered");
  assert.throws(() => verifyResendEvent(payload + " ", { id, timestamp, signature }));
  assert.throws(() => verifyResendEvent(payload, { id, timestamp: "1", signature }));
  assert.throws(() => verifyResendEvent(payload, { id, timestamp, signature: "v1,invalid" }));

  assert.deepEqual(productionRecordWhere("Policy"), { client: { isTest: false } });
  const nested: any = { include: { _count: { select: { policies: true } }, policies: true } };
  filterNestedTestRecords("Product", nested);
  assert.deepEqual(nested.include.policies.where.AND[1], { client: { isTest: false } });
  assert(nativeSaleExportEligibilityWhere().includes("c.is_test=false"));
  assert.equal(campaignEligibility({ isTest: true } as any, {} as any), "Test records are excluded");

  // Real database transaction, all fixtures and archives rolled back.
  const rollback = new Error("fixture rollback");
  try {
    await prisma.$transaction(async tx => {
      const suffix = randomUUID();
      const client = await tx.client.create({ data: { isTest: true, title: "Ms", firstName: "Test",
        lastName: "Example", idNumber: `T-${suffix.slice(0, 12)}`, cellphone: "0000000000", email: "fixture@example.invalid" } });
      const product = await tx.product.create({ data: { name: "LifeSaver24 Basic", code: `TEST-${suffix}`, type: "LIFE_COVER", premiumAmount: 259 } });
      const policy = await tx.policy.create({ data: { clientId: client.id, productId: product.id,
        policyNumber: `TEST-${suffix.slice(0, 8)}`, premiumAmount: 259, startDate: new Date(), status: "ACTIVE" } });
      assert.equal(await tx.client.findUnique({ where: { id: client.id } }), null);
      assert.equal(await tx.policy.count({ where: { id: policy.id } }), 0);
      assert.equal((await tx.policy.aggregate({ where: { id: policy.id }, _count: true }))._count, 0);
      assert.equal((await tx.product.findUnique({ where: { id: product.id }, include: { policies: true, _count: { select: { policies: true } } } }))?._count.policies, 0);
      await withTestRecords(async () => {
        assert.equal((await tx.client.findUnique({ where: { id: client.id } }))?.isTest, true);
      });
      const mergedPolicy = { ...policy, product, client: { ...client, idNumber: "9001015009086",
        cellphone: "0820000000", address1: "Test address", addressCode: "0000" },
        sale: { tierName: "Basic", collectionMethod: "PERSAL", persalNumber: "00000000" } };
      const adapter: any = {
        $queryRaw: tx.$queryRaw.bind(tx), $executeRaw: tx.$executeRaw.bind(tx),
        $transaction: async (fn: any) => fn(tx),
        policy: { findUnique: async () => mergedPolicy },
      };
      const request = { policyId: policy.id, templateId: "welcome-pack-24", password: "Synthetic-Test-Password",
        idempotencyKey: randomUUID() };
      let packCalls = 0;
      await assert.rejects(deliverWelcomePack(request, "MOCK", adapter, async () => { throw new Error("must not send"); }, async () => false), /not configured/);
      const email = async (pack: any) => {
        packCalls++;
        assert.equal(pack.attachments.length, 4);
        assert(pack.subject.startsWith("[TEST]"));
        assert(pack.text.includes("No action is needed"));
        for (const attachment of pack.attachments) {
          const rows: any[] = await tx.$queryRaw`SELECT pdf,sha256,status FROM client_document_archives WHERE "policyId"=${policy.id} AND filename=${attachment.filename}`;
          assert.equal(rows[0].status, "SENDING");
          assert.deepEqual(Buffer.from(rows[0].pdf), attachment.content);
          assert.equal(rows[0].sha256, createHash("sha256").update(attachment.content).digest("hex"));
        }
        return sendDocumentEmail(pack, fake);
      };
      const result = await deliverWelcomePack(request, "MOCK", adapter, email, async () => true);
      assert.equal(result.status, "ACCEPTED");
      await deliverWelcomePack(request, "MOCK", adapter, email, async () => true);
      assert.equal(packCalls, 1, "retry must not call Resend again even beyond its idempotency window");
      await tx.$executeRaw`UPDATE document_email_packs SET status='UNKNOWN' WHERE "requestKey"=${request.idempotencyKey}`;
      assert.equal((await deliverWelcomePack(request, "MOCK", adapter, email, async () => true)).status, "UNKNOWN");
      assert.equal(packCalls, 1, "uncertain attempts must never be automatically resent");
      await tx.$executeRawUnsafe("SAVEPOINT duplicate_test");
      await assert.rejects(deliverWelcomePack({ ...request, idempotencyKey: randomUUID() }, "MOCK", adapter, email, async () => true), /already has an attempt/);
      await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT duplicate_test");
      const event = { type: "email.bounced", created_at: new Date().toISOString(), data: { email_id: "mock-message" } };
      await recordEmailEvent("mock-bounce", event, adapter);
      await recordEmailEvent("mock-bounce", event, adapter);
      await recordEmailEvent("mock-delivered", { ...event, type: "email.delivered" }, adapter);
      const rows: any[] = await tx.$queryRaw`SELECT "deliveryStatus" FROM client_document_archives WHERE "policyId"=${policy.id}`;
      assert.equal(rows.length, 4);
      assert(rows.every(r => r.deliveryStatus === "BOUNCED"));
      throw rollback;
    }, { timeout: 120000 });
  } catch (e) { if (e !== rollback) throw e; }
  console.log("PASS: mocked Resend, config/domain gates, signatures, exact pack archives, idempotency, webhook replay, test exclusions.");
}
main().catch(e => { console.error("Synthetic fixture test failed:", e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
