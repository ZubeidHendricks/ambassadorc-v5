import test from "node:test";
import assert from "node:assert/strict";
import { parseMaintenanceCsv, validateLine, trx5Data, randsToCents, qlinkText } from "../src/providers/qlink-maintenance";
const clock = new Date("2026-11-30T10:00:00Z");
const csv = `Employee Number,Reference,Surname,Initials,ID Number,Change,Current Premium,New Premium,Inflation
84050039,LHF0000046,Test,T,8911110000000,increase,R249.00,R259.00,Y
82833826,LHF0000025,O'Neil-Smith,TJ,7603190000000,cancel,249,,
1234,LHF-1,,,,stop,abc,,`;
test("CSV import maps friendly headers, change words and rand amounts", () => {
  const [a, b, c] = parseMaintenanceCsv(csv);
  assert.equal(a.tranType, "QUPD"); assert.equal(a.newCents, 25900); assert.equal(a.currentCents, 24900); assert.equal(a.inflationUpdate, true);
  assert.equal(b.tranType, "QDEL"); assert.equal(b.surname, "O NEIL SMITH"); assert.equal(b.deductType, "0201");
  assert.equal(c.reference, "LHF-1"); assert.ok(c.errors.some(e => /Current premium/.test(e)));
});
test("rand parsing and Q-Link text normalisation", () => {
  assert.equal(randsToCents("R 1 259,50"), 125950); assert.equal(randsToCents(""), null); assert.ok(Number.isNaN(randsToCents("12.345")!));
  assert.equal(qlinkText("Mötsi-bá"), "MOTSI BA");
});
test("valid lines pass SEPDI rules; bad lines list every problem", () => {
  const [a, b, c] = parseMaintenanceCsv(csv);
  assert.deepEqual(validateLine(a, "202701", clock), []);
  assert.deepEqual(validateLine(b, "202701", clock), []);
  const errs = validateLine(c, "202701", clock);
  for (const re of [/8 digits/, /Surname/, /Initials/, /13 digits/]) assert.ok(errs.some(e => re.test(e)), String(re));
  assert.ok(validateLine(a, "202610", clock).some(e => /past/.test(e)));
});
test("TRX 5 data matches the QA-accepted messages of 30 Nov 2026", () => {
  const [a, b] = parseMaintenanceCsv(csv);
  assert.deepEqual(trx5Data(a, "202701"), { TRANTYPE: "QUPD", EMPL_NO: "84050039", SURNAME: "TEST", INITIALS: "T", IDNO: "8911110000000",
    REFERENCE_NO: "LHF0000046", AMOUNT: "25900", START_DATE: "20270101", DEDUCT_TYPE: "0201", INFL_UPD: "Y" });
  assert.deepEqual(trx5Data(b, "202701"), { TRANTYPE: "QDEL", EMPL_NO: "82833826", SURNAME: "O NEIL SMITH", INITIALS: "TJ", IDNO: "7603190000000",
    REFERENCE_NO: "LHF0000025", AMOUNT: "24900", BALANCE: "0", START_DATE: "00000000", END_DATE: "20261231", DEDUCT_TYPE: "0201" });
  assert.throws(() => trx5Data({ ...a, newCents: 24900 }, "202701"), /equals/);
  assert.throws(() => trx5Data({ ...b, currentCents: null }, "202701"), /current premium/);
});
test("header without a change column is refused", () => {
  assert.throws(() => parseMaintenanceCsv("Employee Number,Reference\n84050039,LHF1"), /change/);
});

test("Q-Link layout workbook: one list per sheet, cents amounts, leading zeros restored, payroll from sheet name", async () => {
  const ExcelJS = (await import("exceljs")).default;
  const { readMaintenanceWorkbook, parseMaintenanceRows, sheetPayroll } = await import("../src/providers/qlink-maintenance");
  const wb = new ExcelJS.Workbook();
  const head = ["Type", "Empl.no.", "Surname", "Initials", "ID no.", "Ref.no.", "Amount", "Balance", "Loan Amnt", "Start Date", "End Date", "Ded.Type"];
  const a = wb.addWorksheet("PERSAL_0001"); a.addRow(head);
  a.addRow(["QUPD", "04134567", "Test", "M", 112165004089, "VIT1", 16900, 0, null, 20270101, "00000000", "0201"]);
  a.addRow(["QUPD", 4134568, "Test", "M", 6612165004082, "VIT2", 16900, 0, null, 20270201, "00000000", 201]);
  const b = wb.addWorksheet("PERSAL_BMA_94"); b.addRow(head);
  b.addRow(["QUPD", 21874361, "Test", "PB", 7810010357080, "VIT3", 12900, 0, null, 20270101, "00000000", "0201"]);
  wb.addWorksheet("Empty");
  const sheets = await readMaintenanceWorkbook(Buffer.from(await wb.xlsx.writeBuffer()));
  assert.deepEqual(sheets.map(s => [s.sheet, s.payroll]), [["PERSAL_0001", "1"], ["PERSAL_BMA_94", "94"]]);
  const [x, y] = parseMaintenanceRows(sheets[0].rows, "202701");
  assert.equal(x.tranType, "QUPD"); assert.equal(x.newCents, 16900); assert.equal(x.currentCents, null);
  assert.equal(x.idNo, "0112165004089"); assert.equal(y.emplNo, "04134568"); assert.equal(y.deductType, "0201");
  assert.deepEqual(validateLine(x, "202701", clock), []);
  assert.ok(validateLine(y, "202701", clock).some(e => /Start date 20270201/.test(e)));
  assert.equal(sheetPayroll("Sheet"), "1");
  await assert.rejects(readMaintenanceWorkbook(Buffer.from("not excel")), /could not be read/);
});

test("Q-Link rules: names, IDs, references, deduction types, inflation limit, payrolls and cut-off", async () => {
  const m = await import("../src/providers/qlink-maintenance");
  const base = parseMaintenanceCsv(`employee_number,reference,surname,initials,id_number,change,current_premium,new_premium,inflation
84050039,LHF0000046,Van Eeden,M,8911110000000,increase,159,169,Y`)[0];
  assert.deepEqual(validateLine(base, "202701", clock), []);
  const errs = (patch: Partial<typeof base>) => validateLine({ ...base, ...patch, errors: [] }, "202701", clock).join(" | ");
  assert.match(errs({ surname: "SMITH2" }), /Surname may only contain letters/);
  assert.match(errs({ initials: "ABCDEFGHI" }), /Initials/);
  assert.match(errs({ idNo: "8911119999999" }), /check digit/);
  assert.match(errs({ idNo: "8913320000000" }), /check digit/);          // birth date 32nd of the 13th month
  assert.equal(m.validPersalId("8911110000000"), true);                     // DOB + 7 zeros allowed when ID unknown
  assert.match(errs({ reference: "LHF 46" }), /exactly as on Q-Link/);
  assert.match(errs({ reference: "A".repeat(21) }), /exactly as on Q-Link/);
  assert.match(errs({ deductType: "0028" }), /not an insurance type/);
  assert.match(errs({ currentCents: 15900, newCents: 18900 }), /above Q-Link's limit/);   // R30 > max(R23.85, R10)
  assert.deepEqual(validateLine({ ...base, currentCents: 5000, newCents: 6000, errors: [] }, "202701", clock), []); // R10 floor
  assert.match(errs({ currentCents: 16900, newCents: 15900 }), /only applies to an increase/);
  assert.match(m.lineWarnings({ ...base, inflationUpdate: false }).join(), /product change/);
  assert.match(m.lineWarnings({ ...base, currentCents: null }).join(), /could not be checked/);
  assert.equal(m.QLINK_PAYROLLS["94"], "BMA");
  assert.equal(m.cutoffPassed("202701", new Date("2026-12-10T10:59:00Z")), false);
  assert.equal(m.cutoffPassed("202701", new Date("2026-12-10T11:00:00Z")), true);
});

test("inflation option applies only when the file has no inflation column, and only to premium changes", async () => {
  const { parseMaintenanceRows } = await import("../src/providers/qlink-maintenance");
  const head = ["Type", "Empl.no.", "Ref.no.", "Amount"];
  const [a, b] = parseMaintenanceRows([head, ["QUPD", "84050039", "X1", "16900"], ["QDEL", "84050040", "X2", "15900"]], "202701", true);
  assert.equal(a.inflationUpdate, true); assert.equal(b.inflationUpdate, false);
  const [c] = parseMaintenanceRows([[...head, "inflation"], ["QUPD", "84050039", "X1", "16900", "N"]], "202701", true);
  assert.equal(c.inflationUpdate, false);
});
