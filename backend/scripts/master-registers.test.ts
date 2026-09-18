import assert from "node:assert/strict";

// This focused regression suite deliberately uses no customer workbook or
// password. It exercises the in-memory representation used after the secure
// child parser has decrypted a workbook. The end-to-end encrypted fixture is
// created outside the repository by the release test harness.
process.env.JWT_SECRET = "master-register-regression-jwt-secret";
process.env.BANK_DETAILS_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("hex");

async function main() {
  const {
    applyValidationFlags,
    buildHistoricalRegisterColumnFilters,
    parseHistoricalRegisterWarnings,
  } = await import("../src/routes/master-registers");
  const raw = {
    headers: [{ column: 1, value: "ID NUMBER" }],
    cells: [
      { column: 1, value: 0, cachedValue: 0, dataType: "n", numberFormat: "0000000000000", hasStyle: true },
      { column: 2, value: "=1+1", cachedValue: 2, dataType: "f", numberFormat: "0", hasStyle: true },
      { column: 3, value: { kind: "datetime", iso: "2026-01-01T00:00:00" }, cachedValue: { kind: "datetime", iso: "2026-01-01T00:00:00" }, dataType: "d", numberFormat: "dd/mm/yyyy", hasStyle: true },
    ],
  };
  const workbook: any = {
    sheets: [{ name: "Active", state: "visible", headerRow: 1, columns: 3, retainedRows: 3, dataRows: 2 }],
    rows: [
      { sourceSheet: "Active", sourceSheetState: "visible", sourceRowNumber: 1, rowKind: "HEADER", normalized: {}, rawPayload: raw, validationFlags: [] },
      { sourceSheet: "Active", sourceSheetState: "visible", sourceRowNumber: 2, rowKind: "DATA", normalized: { idNumber: "0012345678901", salesAgent: "", firstName: "Synthetic" }, rawPayload: raw, validationFlags: [] },
      { sourceSheet: "Active", sourceSheetState: "visible", sourceRowNumber: 3, rowKind: "DATA", normalized: { idNumber: "0012345678901", salesAgent: "Agent" }, rawPayload: raw, validationFlags: [] },
    ],
  };
  const flagged = applyValidationFlags(workbook);
  assert.equal(flagged.rows.length, 3, "header and every data row are retained");
  assert.equal(flagged.rows[1].rawPayload.cells[0].value, 0, "zero values are not dropped");
  assert.equal(flagged.rows[1].rawPayload.cells[0].numberFormat, "0000000000000", "zero-prefixed display format is retained");
  assert.equal(flagged.rows[1].rawPayload.cells[1].value, "=1+1", "original formulas are retained");
  assert.equal(flagged.rows[1].rawPayload.cells[1].cachedValue, 2, "cached formula values are retained");
  assert.ok(flagged.rows[1].validationFlags.includes("MISSING_SALES_AGENT"));
  assert.ok(flagged.rows[1].validationFlags.some((flag: string) => flag.startsWith("DUPLICATE_ID_NUMBER:")));
  assert.ok(flagged.rows[2].validationFlags.some((flag: string) => flag.startsWith("DUPLICATE_ID_NUMBER:")));

  const filters = buildHistoricalRegisterColumnFilters({
    archive: "LifeSaver_24%",
    person: `O'Brien%' OR 1=1 --\\`,
    productAgent: "Funeral_Plan",
    reference: "NC%100",
    warnings: "with",
  }, 2);
  assert.equal(filters.params.length, 4, "each populated column filter uses one shared bound value");
  assert.deepEqual(filters.params, [
    "%LifeSaver\\_24\\%%",
    "%O'Brien\\%' OR 1=1 --\\\\%",
    "%Funeral\\_Plan%",
    "%NC\\%100%",
  ], "new filters bind literal substrings with every LIKE metacharacter escaped");
  assert.ok(filters.conditions.every((condition) => !condition.includes("O'Brien")), "SQL payload never enters SQL text");
  assert.match(filters.conditions[0], /\$3/);
  assert.match(filters.conditions[1], /\$4/);
  assert.match(filters.conditions[2], /r\."salesAgent"/, "agent filter preserves immutable source-agent matching");
  assert.match(filters.conditions[2], /c\."salesAgent"/, "agent filter also matches verified corrections");
  assert.ok(filters.conditions.slice(0, 4).every((condition) => condition.includes(" OR ")), "columns within each filter are ORed");
  assert.equal(filters.conditions.filter((condition) => condition.includes("jsonb_array_length")).length, 1);
  assert.ok(filters.conditions.join(" AND ").includes(") AND ("), "separate column filters combine with AND");
  assert.deepEqual(buildHistoricalRegisterColumnFilters({ warnings: "without" }).params, []);
  assert.match(buildHistoricalRegisterColumnFilters({ warnings: "without" }).conditions[0], /= 0$/);
  assert.deepEqual(buildHistoricalRegisterColumnFilters({ warnings: "" }), { conditions: [], params: [] });
  assert.equal(parseHistoricalRegisterWarnings("with"), "with");
  assert.equal(parseHistoricalRegisterWarnings(" without "), "without");
  assert.equal(parseHistoricalRegisterWarnings(""), "");
  assert.equal(parseHistoricalRegisterWarnings("maybe"), null, "unknown warning modes are invalid");
  assert.equal(parseHistoricalRegisterWarnings(["with"]), null, "non-string warning query values are invalid");
  console.log("master-register in-memory retention regression tests passed");
}

void main();