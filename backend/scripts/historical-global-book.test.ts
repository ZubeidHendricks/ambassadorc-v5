import assert from "node:assert/strict";
import fs from "node:fs";
import ExcelJS from "exceljs";
import {
  buildHistoricalGlobalBook,
  historicalPremiumMinorUnits,
  setHistoricalGlobalBookDependenciesForTests,
} from "../src/services/historical-global-book";
import { requireFreshAdmin, setFreshAdminAccountLookupForTests } from "../src/services/require-fresh-admin";
import { historicalGlobalBookWorkbook } from "../src/routes/reports";

const dateHeader = (month: number) => ({ kind: "datetime", iso: `2026-${String(month).padStart(2, "0")}-26T00:00:00` });
function payload(options: {
  months?: Record<number, unknown>;
  premium?: unknown;
  grPremium?: unknown;
  product?: string;
  collection?: string;
  formulaWithoutCache?: number;
  headerValues?: Record<number, unknown>;
}) {
  const headers: any[] = [
    { column: 1, value: "PRODUCT TYPE" },
    { column: 2, value: "DEDUCTION TYPE" },
    { column: 3, value: "PREMIUM" },
    { column: 4, value: "GR PREMIUM" },
  ];
  const cells: any[] = [
    { column: 1, value: options.product ?? "Life 24", cachedValue: options.product ?? "Life 24", dataType: "s" },
    { column: 2, value: options.collection ?? "Persal", cachedValue: options.collection ?? "Persal", dataType: "s" },
    { column: 3, value: options.premium, cachedValue: options.premium, dataType: "n" },
    { column: 4, value: options.grPremium, cachedValue: options.grPremium, dataType: "n" },
  ];
  for (const [monthText, status] of Object.entries(options.months ?? {})) {
    const month = Number(monthText), column = 10 + month;
    headers.push({ column, value: options.headerValues?.[month] ?? dateHeader(month) });
    cells.push({
      column,
      value: options.formulaWithoutCache === month ? { kind: "formula", text: "=A1" } : status,
      cachedValue: options.formulaWithoutCache === month ? null : status,
      dataType: options.formulaWithoutCache === month ? "f" : "s",
    });
  }
  return JSON.stringify({ headers, cells });
}

async function main() {
  assert.equal(historicalPremiumMinorUnits("1,234.56"), 123456n);
  assert.equal(historicalPremiumMinorUnits("0.10"), 10n);
  assert.equal(historicalPremiumMinorUnits(1.001), null);

  const rows = [
    {
      id: 1, importId: 7, sourceSheet: "Active", sourceRowNumber: 2, registerType: "LIFESAVER_24",
      productType: "normalized must not replace raw", deductionType: "normalized must not replace raw",
      rawPayloadCiphertext: payload({ months: { 1: "ACTIVE", 2: "" }, premium: "0.10", grPremium: "1.20", product: "Life 24 ", collection: "Persal" }),
    },
    {
      // Same customer/source values are intentionally another source row. The
      // report has no identity-deduplication path.
      id: 2, importId: 7, sourceSheet: "Active", sourceRowNumber: 3, registerType: "LIFESAVER_24",
      productType: "Life 24", deductionType: "Persal",
      rawPayloadCiphertext: payload({ months: { 1: "ACTIVE" }, premium: "0.20", grPremium: null, product: "Life 24 ", collection: "Persal" }),
    },
    {
      id: 3, importId: 8, sourceSheet: "Inactive", sourceRowNumber: 9, registerType: "LEGAL",
      productType: "Legal", deductionType: "Netcash",
      rawPayloadCiphertext: payload({
        months: { 1: "QREC", 3: "ISO DATE STATUS", 4: "NAMED STATUS", 12: "DECEMBER RAW" },
        headerValues: { 3: "2026-03-26", 4: "April 2026" },
        premium: "2.00", grPremium: "3.00", product: "Legal", collection: "Netcash",
      }),
    },
    {
      id: 4, importId: 8, sourceSheet: "Inactive", sourceRowNumber: 10, registerType: "LEGAL",
      productType: "No Premium Product", deductionType: "Netcash",
      rawPayloadCiphertext: payload({ months: { 12: "MISSING PREMIUM" }, premium: null, grPremium: null, product: "No Premium Product", collection: "Netcash" }),
    },
  ];
  setHistoricalGlobalBookDependenciesForTests({
    key: () => Buffer.from("test"),
    decrypt: (value) => value,
    now: () => new Date("2026-04-05T06:07:08.000Z"),
    query: async (sql, ...values) => {
      if (sql.includes('FROM "historical_register_imports"')) return [
        { id: 7, registerType: "LIFESAVER_24", sourceName: "life.xlsx", dataRows: 2, sheetSummary: [] },
        { id: 8, registerType: "LEGAL", sourceName: "legal.xlsx", dataRows: 2, sheetSummary: [] },
      ];
      const cursor = Number(values[1] ?? 0);
      return rows.filter((row) => row.id > cursor);
    },
  });

  const january = await buildHistoricalGlobalBook(2026, 1);
  assert.deepEqual(january.months, [{ key: "2026-01", label: "January" }]);
  assert.equal(january.dataRows, 4, "duplicate source/customer values are retained as source rows");
  assert.deepEqual(january.monthly, [{ month: "2026-01", recordedRows: 3, blankRows: 0, missingColumnRows: 1 }]);
  assert.deepEqual(january.statusRows.map((row) => [row.status, row.counts["2026-01"]]), [["QREC", 1], ["ACTIVE", 2]]);
  assert(!january.statusRows.some((row) => /paying|successful/i.test(row.status)), "statuses are never inferred");
  const life = january.productRows.find((row) => row.registerType === "LIFESAVER_24")!;
  assert.equal(life.product, "Life 24 ", "raw product provenance is preserved");
  assert.equal(life.counts["2026-01"], 2);
  assert.equal(life.premiumTotals["2026-01"], "0.30", "decimal totals are exact");
  assert.equal(life.grPremiumTotals["2026-01"], "1.20", "GR PREMIUM remains separate");
  assert.equal(january.generatedAt, "2026-04-05T06:07:08.000Z");
  assert.deepEqual(january.imports.map((item) => item.id), [7, 8]);

  const annual = await buildHistoricalGlobalBook(2026, null);
  assert.equal(annual.months.length, 12);
  assert.equal(annual.months[0].key, "2026-01");
  assert.equal(annual.months[11].key, "2026-12");
  assert.deepEqual(annual.monthly.find((item) => item.month === "2026-02"), {
    month: "2026-02", recordedRows: 0, blankRows: 1, missingColumnRows: 3,
  }, "blank cells and missing columns remain distinct");
  assert.equal(annual.monthly.find((item) => item.month === "2026-12")?.recordedRows, 2,
    "a December value under the real typed timestamp header is extracted");
  assert.equal(annual.statusRows.find((item) => item.status === "DECEMBER RAW")?.counts["2026-12"], 1);
  assert.equal(annual.statusRows.find((item) => item.status === "ISO DATE STATUS")?.counts["2026-03"], 1,
    "an explicit-year ISO date string is accepted");
  assert.equal(annual.statusRows.find((item) => item.status === "NAMED STATUS")?.counts["2026-04"], 1,
    "a named month with an explicit four-digit year is accepted");
  assert(annual.statusRows.every((item) => annual.months.every(({ key }) => item.counts[key] !== undefined)),
    "status count records are dense across selected months");
  assert(annual.productRows.every((item) => annual.months.every(({ key }) => item.counts[key] !== undefined)),
    "product count records are dense across selected months");
  assert(annual.warnings.some((warning) => warning.includes("partial known-value subtotals") && warning.includes("PREMIUM")),
    "missing premium coverage explicitly qualifies known-value subtotals");

  const workbook = historicalGlobalBookWorkbook(annual);
  const serialized = await workbook.xlsx.writeBuffer();
  const loaded = new ExcelJS.Workbook();
  await loaded.xlsx.load(serialized as any);
  const statuses = loaded.getWorksheet("Monthly Statuses")!;
  const decemberColumn = statuses.getRow(1).values instanceof Array
    ? (statuses.getRow(1).values as unknown[]).findIndex((value) => value === "2026-12") : -1;
  const decemberRow = statuses.getRows(2, statuses.rowCount - 1)?.find((row) => row.getCell(2).value === "DECEMBER RAW");
  assert(decemberColumn > 0 && decemberRow);
  assert.equal(decemberRow.getCell(decemberColumn).value, annual.statusRows.find((item) => item.status === "DECEMBER RAW")!.counts["2026-12"],
    "serialized Excel status counts agree with the DTO");
  const products = loaded.getWorksheet("Products and Premiums")!;
  const productHeaders = products.getRow(1).values as unknown[];
  const legalRow = products.getRows(2, products.rowCount - 1)?.find((row) => row.getCell(1).value === "LEGAL");
  assert(legalRow);
  assert.equal(legalRow.getCell(productHeaders.findIndex((value) => value === "2026-12 source rows")).value, 1);
  assert.equal(legalRow.getCell(productHeaders.findIndex((value) => value === "2026-12 PREMIUM source total")).value, "2.00",
    "serialized Excel preserves the DTO's exact premium decimal");

  const reportsSource = fs.readFileSync(new URL("../src/routes/reports.ts", import.meta.url), "utf8");
  assert.match(reportsSource, /global-book\/preview[\s\S]*requireFreshAdmin/);
  assert.equal((reportsSource.match(/buildHistoricalGlobalBook\(period\.year, period\.month\)/g) ?? []).length, 2,
    "JSON preview and workbook download use the same aggregate and filters");

  const response = () => {
    const state = { status: 200, body: undefined as unknown, headers: {} as Record<string, string> };
    return {
      state,
      value: {
        status(code: number) { state.status = code; return this; },
        json(body: unknown) { state.body = body; return this; },
        setHeader(name: string, value: string) { state.headers[name] = value; return this; },
      },
    };
  };
  setFreshAdminAccountLookupForTests(async () => ({ id: 4, role: "AGENT", isActive: true }));
  const denied = response();
  assert.equal(await requireFreshAdmin({ ambassador: { id: 4 } } as any, denied.value as any), null);
  assert.equal(denied.state.status, 403, "a stale token role cannot bypass the fresh database ADMIN guard");
  assert.equal(denied.state.headers["Cache-Control"], "no-store");
  setFreshAdminAccountLookupForTests(async () => ({ id: 4, role: "ADMIN", isActive: true }));
  const allowed = response();
  assert.equal(await requireFreshAdmin({ ambassador: { id: 4 } } as any, allowed.value as any), 4);

  setHistoricalGlobalBookDependenciesForTests();
  setFreshAdminAccountLookupForTests();
  console.log("historical Global Book tests passed");
}

main().catch((error) => {
  setHistoricalGlobalBookDependenciesForTests();
  setFreshAdminAccountLookupForTests();
  console.error(error);
  process.exitCode = 1;
});