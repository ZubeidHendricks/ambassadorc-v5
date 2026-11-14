import assert from "node:assert/strict";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { mergeFields, templates, runDocumentRenderer, deliverDocument, loadDocument, applicablePremiumChange, TEMPLATE_VERSION, validId } from "../src/services/personalised-documents";
import prisma from "../src/lib/prisma";

const out = path.resolve(__dirname, "../../generated-artifacts/personalised-documents");
const fixture = (kind: string) => ({
  id: 1, policyNumber: "TEST-LS-001", premiumAmount: kind.includes("24") ? 259 : 159,
  startDate: new Date("2026-10-01T00:00:00Z"), product: { name: kind.includes("24") ? "LifeSaver24 Basic" : "LifeSaver Legal PSA" },
  client: { title: "Ms", firstName: "Test", lastName: "Example", idNumber: "9001015009086",
    cellphone: "0820000000", email: "test.client@example.invalid", address1: "1 Example Street",
    address2: "Test Suburb", address3: "Cape Town", addressCode: "8001" },
  sale: { collectionMethod: "PERSAL", persalNumber: "12345678", tierName: kind.includes("24") ? "Basic" : "PSA" },
});
const change = { id: 7, policyId: 1, status: "APPROVED", oldAmount: 149, newAmount: 159, effectiveDate: new Date("2026-12-01T00:00:00Z") };

async function main() {
  await mkdir(out, { recursive: true });
  assert(validId(fixture("welcome-24").client.idNumber));
  const samples: Buffer[] = [];
  for (const t of templates.filter(t => t.available)) {
    const p = fixture(t.id);
    const fields = mergeFields(p, t.id, change, new Date("2026-11-14T10:00:00Z"));
    const pdf = await runDocumentRenderer({ templateId: t.id, version: TEMPLATE_VERSION, fields, sample: true });
    await writeFile(path.join(out, `${t.id}-sample.pdf`), pdf);
    samples.push(pdf);
    const invalid = structuredClone(p);
    invalid.client.firstName = "";
    invalid.client.idNumber = "invalid";
    assert.throws(() => mergeFields(invalid, t.id, change), /First name.*South African ID/);
    assert.throws(() => mergeFields({ ...p, sale: null }, t.id, change), /Collection/);
  }
  assert.throws(() => mergeFields(fixture("welcome-psa"), "welcome-legal"), /pending/);
  assert.throws(() => mergeFields(fixture("welcome-psa"), "welcome-24"), /does not match/);
  assert.throws(() => mergeFields(fixture("increase-legal"), "increase-legal", { ...change, status: "PENDING" }), /Approved premium/);
  assert.throws(() => mergeFields({ ...fixture("increase-legal"), premiumAmount: 179 }, "increase-legal", change), /no longer matches/);
  assert.throws(() => mergeFields({ ...fixture("schedule-24"), premiumAmount: 999 }, "schedule-24"), /differs/);
  const fields = mergeFields(fixture("welcome-24"), "welcome-24");
  const protectedPdf = await runDocumentRenderer({ templateId: "welcome-24", version: TEMPLATE_VERSION, fields,
    password: "Sample-Only-Password-2026" });
  await writeFile(path.join(out, "encrypted-test.pdf"), protectedPdf);
  await writeFile(path.join(out, "bulk-sample.pdf"), await runDocumentRenderer({ merge: samples.map(b => b.toString("base64")) }));
  const python = path.resolve(__dirname, "../../.venv/bin/python");
  const verifier = path.resolve(__dirname, "verify-client-document-tests.py");
  const verified = existsSync(python) ? spawnSync(python, [verifier]) :
    spawnSync("uv", ["run", "--no-sync", "python", verifier], { cwd: path.resolve(__dirname, "../..") });
  assert.equal(verified.status, 0, "PDF text, encryption and combined-content checks must pass");

  // Real database archive and concurrency semantics, rolled back; no provider requests.
  const rollback = new Error("ROLLBACK_DOCUMENT_TEST");
  let calls = 0;
  try {
    await prisma.$transaction(async tx => {
      const suffix = randomUUID();
      const client = await tx.client.create({ data: { ...fixture("welcome-psa").client,
        idNumber: `TEST-${suffix.slice(0, 10)}` } });
      const product = await tx.product.create({ data: { name: "Document Test", code: `DOC-${suffix}`, type: "LEGAL", premiumAmount: 159 } });
      const policy = await tx.policy.create({ data: { clientId: client.id, productId: product.id, policyNumber: `TEST-${suffix}`,
        status: "ACTIVE", premiumAmount: 159, startDate: new Date() } });
      const adapter = {
        $queryRaw: tx.$queryRaw.bind(tx), $executeRaw: tx.$executeRaw.bind(tx),
        policy: { findUnique: async () => ({ ...fixture("welcome-psa"), id: policy.id }) },
        premiumChange: tx.premiumChange,
      } as any;
      const request = { policyId: policy.id, templateId: "welcome-psa", password: "Sample-Only-Password-2026",
        confirm: true, passwordSharedSeparately: true, idempotencyKey: randomUUID() };
      const transport = async (_phone: string, _name: string, pdf: Buffer) => {
        calls++;
        const rows: any[] = await tx.$queryRaw`SELECT pdf,sha256,status FROM client_document_archives WHERE "requestKey"=${request.idempotencyKey}`;
        assert.equal(rows[0].status, "SENDING");
        assert.deepEqual(Buffer.from(rows[0].pdf), pdf, "archived bytes must exactly match transport bytes");
        assert.equal(rows[0].sha256, createHash("sha256").update(pdf).digest("hex"));
        return { sent: true, configured: true, providerId: "mock-accepted", uncertain: false };
      };
      const result = await deliverDocument(request, "MOCK_TEST", adapter, transport);
      assert.equal(result.status, "ACCEPTED");
      await deliverDocument(request, "MOCK_TEST", adapter, transport);
      assert.equal(calls, 1, "idempotent replay must not resend");
      await assert.rejects(deliverDocument({ ...request, idempotencyKey: randomUUID() }, "MOCK_TEST", adapter, transport), /already exists/);
      await assert.rejects(deliverDocument({ ...request, changeId: 999999999, idempotencyKey: randomUUID() },
        "MOCK_TEST", adapter, transport), /only permitted/);
      assert.equal(calls, 1, "arbitrary change ID cannot bypass an accepted welcome send");
      await tx.$executeRaw`UPDATE client_document_archives SET status='UNKNOWN' WHERE "requestKey"=${request.idempotencyKey}`;
      await assert.rejects(deliverDocument({ ...request, changeId: 999999998, idempotencyKey: randomUUID() },
        "MOCK_TEST", adapter, transport), /only permitted/);
      assert.equal(calls, 1, "arbitrary change ID cannot bypass an uncertain welcome send");
      await assert.rejects(deliverDocument({ ...request, password: "" }, "MOCK_TEST", adapter, transport), /password/);
      // Historical approved changes are not selectable or renderable after a later approval.
      const oldChange = await tx.premiumChange.create({ data: { policyId: policy.id, oldAmount: 149,
        newAmount: 159, effectiveDate: new Date("2026-10-01"), status: "APPROVED", createdAt: new Date("2026-10-01") } });
      const currentChange = await tx.premiumChange.create({ data: { policyId: policy.id, oldAmount: 159,
        newAmount: 179, effectiveDate: new Date("2026-11-01"), status: "APPROVED", createdAt: new Date("2026-11-01") } });
      const currentPolicy = { ...fixture("increase-legal"), id: policy.id, premiumAmount: 179 };
      adapter.policy.findUnique = async () => currentPolicy;
      assert.equal((await applicablePremiumChange(currentPolicy, adapter))?.id, currentChange.id);
      await assert.rejects(loadDocument({ policyId: policy.id, templateId: "increase-legal", changeId: oldChange.id }, adapter), /latest approved/);
      const current = await loadDocument({ policyId: policy.id, templateId: "increase-legal", changeId: currentChange.id }, adapter);
      assert.equal(current.fields.newPremium, current.fields.premium);
      // Even equal historic premiums cannot select an older approval.
      await tx.premiumChange.update({ where: { id: oldChange.id }, data: { newAmount: 179 } });
      await assert.rejects(loadDocument({ policyId: policy.id, templateId: "increase-legal", changeId: oldChange.id }, adapter), /latest approved/);
      currentPolicy.premiumAmount = 199;
      assert.equal(await applicablePremiumChange(currentPolicy, adapter), null);
      // Mock-mode bulk sends: distinct supported templates, no provider network.
      adapter.policy.findUnique = async () => ({ ...fixture("welcome-24"), id: policy.id });
      for (const templateId of ["welcome-24", "schedule-24"]) {
        const r = await deliverDocument({ ...request, templateId, idempotencyKey: randomUUID() },
          "MOCK_TEST", adapter, async (_p, _f, pdf) => {
            assert(pdf.subarray(0, 5).toString() === "%PDF-");
            calls++; return { sent: true, configured: true, providerId: "mock-bulk", uncertain: false };
          });
        assert.equal(r.status, "ACCEPTED");
      }
      assert.equal(calls, 3);
      throw rollback;
    }, { timeout: 120000 });
  } catch (e) { if (e !== rollback) throw e; }
  console.log("PASS: all available templates, missing fields, product matching, encrypted output, exact archive bytes, idempotency and mock bulk sends. Database fixtures rolled back.");
}
main().catch(e => {
  // Assertions contain only fictional test data, but still avoid printing any document payload.
  console.error(e instanceof Error ? e.message : "Document tests failed");
  process.exitCode = 1;
}).finally(() => prisma.$disconnect());
