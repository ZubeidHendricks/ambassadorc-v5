// Netcash eMandate request file (instruction "Mandates") and RetrieveBatchStatus parser.
// Source: https://api.netcash.co.za/inbound-payments/emandate and
// https://api.netcash.co.za/value-added-services/retrieve-batch-status/
// Building a file sends nothing. Uploading is gated by assertLiveAllowed in the client.

export const DEFAULT_VENDOR_KEY = "24ade73c-98cf-47b3-99be-cc7b867b3080";

export interface MandateRecord {
  reference: string;        // 101 AN22, unique
  accountName: string;      // 102 AN50, client name on Netcash
  surname: string;          // 113 AN50
  firstName: string;        // 114 AN50
  bankAccountName: string;  // 132 AN30
  accountType: "1" | "2";   // 133 1=Current 2=Savings
  branchCode: string;       // 134 N6
  accountNumber: string;    // 136
  amountCents: number;      // 161 N, cents
  mobile: string;           // 202 N10, e.g. 0821234567
  frequency: "1" | "2" | "3" | "4" | "5" | "6" | "7"; // 530
  commencementMonth: string; // 531 01-12
  debitDay: string;          // 532 01-31 or LDOM
  decemberDebitDay: string;  // 533
  agreementDate: string;     // 534 CCYYMMDD
  agreementReference: string; // 535 AN50
  email?: string;            // 201
  idNumber?: string;         // 126
  sendMandate?: boolean;     // 540 (default false: do not send for signature)
}

// Field order for the K record. Ascending, as Netcash recommends.
export const MANDATE_KEYS = [
  "101", "102", "110", "113", "114", "121", "122", "123", "126", "131", "132", "133",
  "134", "135", "136", "161", "201", "202", "530", "531", "532", "533", "534", "535", "540",
] as const;

const cell = (value: string, max: number, label: string) => {
  if (/[\t\r\n]/.test(value)) throw new Error(`Invalid Netcash mandate field: ${label}`);
  if (value.length > max) throw new Error(`Netcash mandate field too long: ${label}`);
  return value;
};

const isDate = (v: string) => {
  if (!/^\d{8}$/.test(v)) return false;
  const d = new Date(`${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10).replace(/-/g, "") === v;
};
const dayList = /^(0[1-9]|[12]\d|3[01]|LDOM)(\/(0[1-9]|[12]\d|3[01]|LDOM))*$/;

export function buildNetcashMandateFile(
  records: MandateRecord[], batch: string, date: string, key: string, vendor = DEFAULT_VENDOR_KEY,
) {
  if (!records.length || records.length > 1000) throw new Error("Mandate batch must contain 1–1000 records");
  if (!isDate(date)) throw new Error("Action date must be CCYYMMDD");
  if (!key.trim()) throw new Error("Debit order service key is required");
  cell(batch, 50, "batch name");
  const seen = new Set<string>();
  let total = 0;
  const rows = records.map((r, i) => {
    const at = `record ${i + 1}`;
    if (!r.reference || seen.has(r.reference)) throw new Error(`Duplicate or empty mandate reference (${at})`);
    seen.add(r.reference);
    if (!Number.isSafeInteger(r.amountCents) || r.amountCents <= 0) throw new Error(`Invalid mandate amount (${at})`);
    if (!/^[12]$/.test(r.accountType)) throw new Error(`Invalid account type (${at})`);
    if (!/^\d{6}$/.test(r.branchCode)) throw new Error(`Branch code must be 6 digits (${at})`);
    if (!/^\d{4,11}$/.test(r.accountNumber)) throw new Error(`Invalid account number (${at})`);
    if (!/^0\d{9}$/.test(r.mobile)) throw new Error(`Mobile must be 10 digits starting with 0 (${at})`);
    if (!/^[1-7]$/.test(r.frequency)) throw new Error(`Invalid debit frequency (${at})`);
    if (!/^(0[1-9]|1[0-2])$/.test(r.commencementMonth)) throw new Error(`Invalid commencement month (${at})`);
    if (!dayList.test(r.debitDay) || !dayList.test(r.decemberDebitDay)) throw new Error(`Invalid debit day (${at})`);
    if (!isDate(r.agreementDate)) throw new Error(`Agreement date must be CCYYMMDD (${at})`);
    if (r.idNumber && !/^\d{13}$/.test(r.idNumber)) throw new Error(`ID number must be 13 digits (${at})`);
    if (r.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.email)) throw new Error(`Invalid email (${at})`);
    total += r.amountCents;
    if (!Number.isSafeInteger(total)) throw new Error("Batch total exceeds safe range");
    const values: Record<(typeof MANDATE_KEYS)[number], string> = {
      "101": cell(r.reference, 22, "reference"),
      "102": cell(r.accountName, 50, "account name"),
      "110": "1", // individual
      "113": cell(r.surname, 50, "surname"),
      "114": cell(r.firstName, 50, "first name"),
      "121": "", "122": "", "123": "", // company fields blank for individuals
      "126": r.idNumber ?? "",
      "131": "1", // bank account
      "132": cell(r.bankAccountName, 30, "bank account name"),
      "133": r.accountType,
      "134": r.branchCode,
      "135": "0",
      "136": r.accountNumber,
      "161": String(r.amountCents),
      "201": cell(r.email ?? "", 50, "email"),
      "202": r.mobile,
      "530": r.frequency,
      "531": r.commencementMonth,
      "532": r.debitDay,
      "533": r.decemberDebitDay,
      "534": r.agreementDate,
      "535": cell(r.agreementReference, 50, "agreement reference"),
      "540": r.sendMandate ? "1" : "0",
    };
    return ["T", ...MANDATE_KEYS.map(k => values[k])].join("\t");
  });
  return [
    ["H", key, "1", "Mandates", batch, date, vendor].join("\t"),
    ["K", ...MANDATE_KEYS].join("\t"),
    ...rows,
    ["F", String(records.length), String(total), "9999"].join("\t"),
  ].join("\r\n");
}

export type BatchStatusCode = "UNAUTHORISED" | "AUTHORISED" | "LOCKED" | "PROCESSED" | "INSUFFICIENT_FUNDS" | "UNKNOWN";
const STATUS: Record<string, BatchStatusCode> = {
  "1": "UNAUTHORISED", "2": "AUTHORISED", "3": "LOCKED", "4": "PROCESSED", "5": "INSUFFICIENT_FUNDS",
};
const ERRORS: Record<string, string> = {
  "100": "Authentication failed",
  "200": "Netcash web service error",
  "311": "Service key not valid for this service",
};
const NEVER = "1900-01-01";

export interface BatchStatusRow {
  batchId: string;
  batchName: string;
  status: BatchStatusCode;
  rawStatus: string;
  volume: number;
  valueCents: number | null; // null when Netcash's value format is not recognised
  createdOn: string;
  authorisedOn: string | null;
  unauthorisedOn: string | null;
}

// Netcash does not document the value format; accept "1234" (cents) or "12.34" (rands)
// and leave anything else as null rather than guessing.
function parseValue(v: string): number | null {
  const t = v.trim();
  if (/^\d+$/.test(t)) return Number(t);
  const m = /^(\d+)\.(\d{1,2})$/.exec(t);
  return m ? Number(m[1]) * 100 + Number(m[2].padEnd(2, "0")) : null;
}

export function parseBatchStatus(response: string): BatchStatusRow[] {
  // Trim line breaks and spaces only: trailing tabs mark empty date fields.
  const text = response.replace(/^[\r\n ]+|[\r\n ]+$/g, "");
  if (ERRORS[text]) throw new Error(`Netcash RetrieveBatchStatus: ${ERRORS[text]} (${text})`);
  if (!text) return [];
  return text.split(/\r?\n/).filter(l => l.trim()).map(line => {
    const f = line.split("\t");
    if (f.length < 9) throw new Error("Unrecognised RetrieveBatchStatus row");
    const when = (v: string) => (!v || v.startsWith(NEVER) ? null : v);
    return {
      batchId: f[1],
      batchName: f[2],
      status: STATUS[f[3]] ?? "UNKNOWN",
      rawStatus: f[3],
      volume: Number.parseInt(f[4], 10) || 0,
      valueCents: parseValue(f[5]),
      createdOn: f[6],
      authorisedOn: when(f[7]),
      unauthorisedOn: when(f[8]),
    };
  });
}
