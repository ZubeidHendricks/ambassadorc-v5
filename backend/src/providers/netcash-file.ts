export interface DebitRecord {
  reference: string; name: string; accountName: string; accountType: string;
  branchCode: string; accountNumber: string; amountCents: number;
}
const cell = (s: string) => {
  if (!s || /[\t\r\n]/.test(s) || s.length > 100) throw new Error("Invalid Netcash file field");
  return s;
};
export function buildNetcashFile(records: DebitRecord[], batch: string, date: string,
  key: string, vendor = "24ade73c-98cf-47b3-99be-cc7b867b3080") {
  if (!records.length || records.length > 1000) throw new Error("Batch must contain 1–1000 transactions");
  if (!/^\d{8}$/.test(date)) throw new Error("Action date must be CCYYMMDD");
  const seen = new Set<string>();
  let total = 0;
  const rows = records.map(r => {
    if (seen.has(r.reference)) throw new Error("Duplicate account reference");
    seen.add(r.reference);
    if (!Number.isSafeInteger(r.amountCents) || r.amountCents <= 0 ||
        !/^[12]$/.test(r.accountType) || !/^\d{6}$/.test(r.branchCode) || !/^\d{4,11}$/.test(r.accountNumber))
      throw new Error("Invalid banking fields or amount");
    total += r.amountCents;
    if (!Number.isSafeInteger(total)) throw new Error("Batch total exceeds safe range");
    return ["T", cell(r.reference), cell(r.name), "1", cell(r.accountName), r.accountType,
      r.branchCode, "0", r.accountNumber, String(r.amountCents)].join("\t");
  });
  return [
    ["H", cell(key), "1", "TwoDay", cell(batch), date, cell(vendor)].join("\t"),
    "K\t101\t102\t131\t132\t133\t134\t135\t136\t162", ...rows,
    `F\t${records.length}\t${total}\t9999`,
  ].join("\r\n") + "\r\n";
}
export function parseUploadToken(value: string) {
  if (["100", "101", "102", "200"].includes(value)) return { status: "rejected", errorCode: value, fileToken: null };
  if (!/^\d+\.\d+\.\d+\.\d+\.\d+$/.test(value)) throw new Error("Unrecognised Netcash upload response");
  return { status: "submitted", errorCode: null, fileToken: value };
}
export function parseLoadReport(report: string) {
  if (report === "FILE NOT READY") return { status: "submitted", errors: [] };
  const lines = report.trim().split(/\r?\n/).filter(l => l.trim() !== "").map(l => l.split("\t"));
  if (lines[0][0] !== "###BEGIN" || lines.at(-1)?.[0] !== "###END") throw new Error("Incomplete Netcash load report");
  const result = lines[0][2];
  if (!["SUCCESSFUL", "UNSUCCESSFUL", "SUCCESSFUL WITH ERRORS"].includes(result)) throw new Error("Unknown Netcash load result");
  return { status: result === "SUCCESSFUL" && lines.length === 2 ? "accepted" : "rejected",
    errors: lines.slice(1, -1).map(l => l.join(" | ")) };
}
export function parseBankValidation(code: string) {
  const reasons: Record<string, string> = { "0": "Bank-format check passed; ownership not verified", "1": "Invalid branch code",
    "2": "Account check digit failed", "3": "Invalid account type", "4": "Invalid input",
    "100": "Authentication failed", "200": "Provider service error" };
  if (!(code in reasons)) throw new Error("Unknown bank validation response");
  return { valid: code === "0", ownershipVerified: false, code, reason: reasons[code] };
}
