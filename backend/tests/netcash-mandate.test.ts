import test from "node:test";
import assert from "node:assert/strict";
import { buildNetcashMandateFile, parseBatchStatus, MandateRecord, MANDATE_KEYS } from "../src/providers/netcash-mandate";

const KEY = "00000000-0000-0000-0000-000000000000";
const base: MandateRecord = {
  reference: "LS-TEST-0001", accountName: "Test Member", surname: "Member", firstName: "Test",
  bankAccountName: "T MEMBER", accountType: "1", branchCode: "250655", accountNumber: "62000000000",
  amountCents: 25900, mobile: "0820000000", frequency: "1", commencementMonth: "01",
  debitDay: "25", decemberDebitDay: "20", agreementDate: "20261125", agreementReference: "AGR-0001",
};

test("eMandate file has H, K, T and F records in the documented layout", () => {
  const file = buildNetcashMandateFile([base, { ...base, reference: "LS-TEST-0002", amountCents: 100 }], "Test mandates", "20261125", KEY);
  const lines = file.split("\r\n");
  assert.equal(lines.length, 5);
  assert.deepEqual(lines[0].split("\t"), ["H", KEY, "1", "Mandates", "Test mandates", "20261125", "24ade73c-98cf-47b3-99be-cc7b867b3080"]);
  assert.deepEqual(lines[1].split("\t"), ["K", ...MANDATE_KEYS]);
  const t = lines[2].split("\t");
  assert.equal(t.length, MANDATE_KEYS.length + 1);
  const field = (k: string) => t[MANDATE_KEYS.indexOf(k as never) + 1];
  assert.equal(field("101"), "LS-TEST-0001");
  assert.equal(field("161"), "25900");
  assert.equal(field("540"), "0", "mandates are not sent for signature unless asked");
  assert.deepEqual(lines[4].split("\t"), ["F", "2", "26000", "9999"]);
});

test("every mandatory field from the Netcash spec is in the key", () => {
  for (const k of ["101", "102", "110", "113", "114", "121", "122", "123", "131", "161", "202", "530", "531", "532", "534", "535"])
    assert.ok((MANDATE_KEYS as readonly string[]).includes(k), k);
  for (const k of ["131", "132", "133", "134", "135", "136"])
    assert.ok((MANDATE_KEYS as readonly string[]).includes(k), `conditional group ${k}`);
});

test("eMandate builder rejects bad input instead of sending it", () => {
  const bad: Array<Partial<MandateRecord>> = [
    { branchCode: "25065" }, { accountNumber: "12" }, { mobile: "27820000000" }, { amountCents: 0 },
    { amountCents: 12.5 }, { commencementMonth: "13" }, { debitDay: "32" }, { agreementDate: "20260231" },
    { idNumber: "123" }, { email: "nope" }, { surname: "a\tb" }, { reference: "X".repeat(23) },
  ];
  for (const b of bad) assert.throws(() => buildNetcashMandateFile([{ ...base, ...b }], "B", "20261125", KEY), JSON.stringify(b));
  assert.throws(() => buildNetcashMandateFile([base, base], "B", "20261125", KEY), /Duplicate/);
  assert.throws(() => buildNetcashMandateFile([], "B", "20261125", KEY));
  assert.throws(() => buildNetcashMandateFile([base], "B", "2026-11-25", KEY));
  assert.doesNotThrow(() => buildNetcashMandateFile([{ ...base, debitDay: "05/15/LDOM" }], "B", "20261125", KEY));
});

test("RetrieveBatchStatus rows parse with documented status codes and never-authorised dates", () => {
  const rows = parseBatchStatus([
    [KEY, "1001", "Debit batch for 2026-12-01", "1", "2", "26000", "2026-11-25 08:40:34.517", "1900-01-01 00:00:00.000", "1900-01-01 00:00:00.000"].join("\t"),
    [KEY, "1000", "Debit batch for 2026-11-25", "4", "3", "777.50", "2026-11-20 08:40:34.517", "2026-11-20 09:00:00.000", "1900-01-01 00:00:00.000"].join("\t"),
  ].join("\r\n"));
  assert.equal(rows.length, 2);
  assert.equal(rows[0].status, "UNAUTHORISED");
  assert.equal(rows[0].authorisedOn, null);
  assert.equal(rows[0].valueCents, 26000);
  assert.equal(rows[1].status, "PROCESSED");
  assert.equal(rows[1].authorisedOn, "2026-11-20 09:00:00.000");
  assert.equal(rows[1].valueCents, 77750);
});

test("RetrieveBatchStatus error codes throw and unknown values are not guessed", () => {
  for (const code of ["100", "200", "311"]) assert.throws(() => parseBatchStatus(code), new RegExp(code));
  assert.deepEqual(parseBatchStatus(""), []);
  const [row] = parseBatchStatus([KEY, "9", "x", "9", "1", "R1,000", "a", "", ""].join("\t"));
  assert.equal(row.status, "UNKNOWN");
  assert.equal(row.valueCents, null);
  assert.throws(() => parseBatchStatus("garbage"));
});
