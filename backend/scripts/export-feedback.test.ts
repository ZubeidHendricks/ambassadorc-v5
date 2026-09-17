import assert from "node:assert/strict";

// These are deliberately test-only values.  Do not read or reuse a deployed
// JWT or bank-encryption secret when running this focused regression suite.
process.env.JWT_SECRET = "export-feedback-regression-test-jwt-secret";
process.env.BANK_DETAILS_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("hex");

async function main() {
  const {
    canAccessRepair,
    isFeedbackNewer,
    isOperations,
    parseCsv,
    parseFeedbackDate,
    PIPELINE_NOTICES,
    PIPELINE_PROVIDER_LABELS,
    validate,
  } = await import("../src/routes/export-feedback");
  const { nativeSaleExportEligibilityWhere } = await import("../src/exports/eligibility");
  const sales = new Map([
    [101, { id: 101, agentId: 7 }],
    [202, { id: 202, agentId: 8 }],
    [303, { id: 303, agentId: 9 }],
  ]);
  const policies = new Map([
    ["POL-101", { saleId: 101 }],
    ["POL-202", { saleId: 202 }],
    ["UNLINKED", { saleId: null }],
  ]);
  const exportMasters = new Map([
    [101, { provider: "NETCASH", lastExportedAt: new Date("2026-06-10T12:00:00Z") }],
    [202, { provider: "QLINK", lastExportedAt: new Date("2026-06-10T12:00:00Z") }],
  ]);

  const lookups = {
    saleById: async (id: number) => sales.get(id) ?? null,
    policyByNumber: async (policyNumber: string) => policies.get(policyNumber) ?? null,
    exportBySaleId: async (saleId: number) => exportMasters.get(saleId) ?? null,
  };

  const validCsv = [
    "\uFEFFsaleId,policyNumber,status,externalReference,reason,feedbackDate,sequence",
    '101,POL-101,FAILURE,"ref,1","account ""name"" is invalid",2026-06-14T12:00:00Z,2',
  ].join("\r\n");

  const parsed = await parseCsv(validCsv);
  assert.equal(parsed[1][3], "ref,1");
  assert.equal(parsed[1][4], 'account "name" is invalid');
  await assert.rejects(() => parseCsv('saleId,status,feedbackDate\n101,"unterminated,2026-06-14T12:00:00Z'));

  const valid = await validate("NETCASH", validCsv, lookups);
  assert.equal(valid.errors.length, 0);
  assert.equal(valid.rows[0].saleId, 101);
  assert.equal(valid.rows[0].agentId, 7);
  assert.equal(valid.rows[0].feedbackAt.toISOString(), "2026-06-14T12:00:00.000Z");

  const wrongProvider = await validate(
    "QLINK",
    "saleId,status,feedbackDate\n101,SUCCESS,2026-06-14T12:00:00Z\n",
    lookups,
  );
  assert.ok(wrongProvider.errors.some((error) => error.includes("does not match the sale's export provider")));

  const beforeExport = await validate(
    "NETCASH",
    "saleId,status,feedbackDate\n101,SUCCESS,2026-06-10T11:59:59Z\n",
    lookups,
  );
  assert.ok(beforeExport.errors.some((error) => error.includes("earlier than the sale's export time")));

  const notExported = await validate(
    "NETCASH",
    "saleId,status,feedbackDate\n303,SUCCESS,2026-06-14T12:00:00Z\n",
    lookups,
  );
  assert.ok(notExported.errors.some((error) => error.includes("no completed provider export")));

  const missingDate = await validate(
    "NETCASH",
    "saleId,status\n101,SUCCESS\n",
    lookups,
  );
  assert.ok(missingDate.errors.some((error) => error.includes("Header requires feedbackDate")));

  const invalidDate = await validate(
    "NETCASH",
    "saleId,status,feedbackDate\n101,SUCCESS,2026-02-31T12:00:00Z\n",
    lookups,
  );
  assert.ok(invalidDate.errors.some((error) => error.includes("feedbackDate is invalid")));
  assert.equal(invalidDate.rows.length, 0);
  assert.equal(parseFeedbackDate("not-a-date"), null);
  assert.equal(parseFeedbackDate("2026-02-29"), null);

  const mismatch = await validate(
    "NETCASH",
    "saleId,policyNumber,status,feedbackDate\n101,POL-202,SUCCESS,2026-06-14T12:00:00Z\n",
    lookups,
  );
  assert.ok(mismatch.errors.some((error) => error.includes("identify different sales")));

  const unknownIdWithPolicy = await validate(
    "NETCASH",
    "saleId,policyNumber,status,feedbackDate\n999,POL-101,SUCCESS,2026-06-14T12:00:00Z\n",
    lookups,
  );
  assert.ok(unknownIdWithPolicy.errors.some((error) => error.includes("saleId 999 is unknown")));
  assert.equal(unknownIdWithPolicy.rows.length, 0);

  const policyOnly = await validate(
    "QLINK",
    "policyNumber,status,feedbackDate\nPOL-202,SUCCESS,2026-06-14T12:00:00Z\n",
    lookups,
  );
  assert.equal(policyOnly.errors.length, 0);
  assert.equal(policyOnly.rows[0].saleId, 202);

  const current = new Date("2026-06-14T12:00:00Z");
  assert.equal(isFeedbackNewer(new Date("2026-06-14T11:59:59Z"), 9, current, 1), false);
  assert.equal(isFeedbackNewer(current, 1, current, 1), false);
  assert.equal(isFeedbackNewer(current, 2, current, 1), true);
  assert.equal(isFeedbackNewer(new Date("2026-06-14T12:00:01Z"), 0, current, 99), true);

  assert.equal(canAccessRepair({ assignedToId: 7, agentId: 7 }, 7, "AGENT"), true);
  assert.equal(canAccessRepair({ assignedToId: 8, agentId: 7 }, 7, "AGENT"), false);
  assert.equal(canAccessRepair({ assignedToId: null, agentId: 7 }, 7, "AGENT"), false);
  assert.equal(canAccessRepair({ assignedToId: 8, agentId: 7 }, 99, "ADMIN"), true);

  // The pipeline has only two export branches. Guardrisk is a QLINK feedback
  // label, never a third provider branch.
  assert.deepEqual(PIPELINE_PROVIDER_LABELS, {
    NETCASH: "Netcash",
    QLINK: "Guardrisk (Q-Link feedback)",
  });
  assert.ok(PIPELINE_NOTICES.some((notice: string) => notice.includes("not a conversion funnel")));
  assert.ok(PIPELINE_NOTICES.some((notice: string) => notice.includes("FoxPro status T alone is not export-ready")));
  assert.equal(isOperations("ADMIN"), true);
  assert.equal(isOperations("QA_OFFICER"), true);
  assert.equal(isOperations("AGENT"), false);

  // This predicate is shared by the daily exporter and the read-only pipeline
  // count. It must retain both export branches and never make raw T sufficient.
  const eligibility = nativeSaleExportEligibilityWhere("native_sale");
  assert.match(eligibility, /native_sale\."status"='QA_APPROVED'/);
  assert.match(eligibility, /q\."status"='PASSED'/);
  assert.match(eligibility, /NOT IN \('u','t1'\)/);
  assert.match(eligibility, /"readyForReexport"=true/);
  assert.match(eligibility, /"status"='READY_FOR_REEXPORT'/);

  console.log("export-feedback regression tests passed");
}

void main();