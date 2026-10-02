import { test } from "node:test";
import assert from "node:assert/strict";
import { assessProviderSale, providerPreflightInput } from "../src/services/provider-preflight";

const sale = { id: 1, status: "QA_APPROVED", collectionMethod: "PERSAL",
  department: "TEST", persalNumber: "TEST", qualityChecks: [{ status: "PASSED" }] };
test("preflight rejects malformed or duplicate identifiers", () => {
  for (const value of [{ netcashSaleId: 1, qlinkSaleId: 1 }, { netcashSaleId: -1, qlinkSaleId: 2 },
    { netcashSaleId: "1", qlinkSaleId: 2 }, { netcashSaleId: 1.5, qlinkSaleId: 2 }])
    assert.equal(providerPreflightInput.safeParse(value).success, false);
  assert.equal(providerPreflightInput.safeParse({ netcashSaleId: 1, qlinkSaleId: 2 }).success, true);
});
test("valid QA sale and active config never imply a working submission adapter", () => {
  const result = assessProviderSale("QLINK", 1, sale, "ACTIVE");
  assert.equal(result.initialSaleChecksPassed, true);
  assert.equal(result.submissionReady, false);
  assert.ok(result.submissionBlockers.length);
  assert.ok(!JSON.stringify(result).includes('persalNumber'));
});
test("missing records, wrong method, pending QA and missing PERSAL fields block initial checks", () => {
  assert.equal(assessProviderSale("NETCASH", 1, null, null).initialSaleChecksPassed, false);
  assert.equal(assessProviderSale("NETCASH", 1, sale, "INACTIVE").initialSaleChecksPassed, false);
  assert.equal(assessProviderSale("QLINK", 1, { ...sale, qualityChecks: [] }, "ACTIVE").initialSaleChecksPassed, false);
  assert.equal(assessProviderSale("QLINK", 1, { ...sale, department: "" }, "ACTIVE").initialSaleChecksPassed, false);
  assert.equal(assessProviderSale("NETCASH", 1, { ...sale, collectionMethod: "DEBIT_ORDER" }, "ACTIVE").initialSaleChecksPassed, true);
});