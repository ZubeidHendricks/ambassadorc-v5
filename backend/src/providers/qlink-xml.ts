import { tags, xmlLeaves } from "./xml";
export const QLINK_QA_URL = "https://govtest.qlink.co.za/cgi-bin/XmlProc";
// Live server: TRX 6 with the live login accepted here on 30 Nov 2026.
export const QLINK_LIVE_URL = "https://gov.qlink.co.za/cgi-bin/XmlProc";
// Q LINK confirmed (27 Nov 2026): always send institution 3396 to Q LINK; 290 is the PERSAL code.
export const QLINK_INSTITUTION = "3396";
export const WHITELISTED_IPS = ["54.195.3.54", "54.217.142.99"];
export function salaryMonth(value: string, now = new Date()) {
  const current = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Johannesburg", year: "numeric", month: "2-digit" }).formatToParts(now);
  const min = current.find(x => x.type === "year")!.value + current.find(x => x.type === "month")!.value;
  if (!/^\d{4}(0[1-9]|1[0-2])$/.test(value) || value < min) throw new Error("SALMON must be CCYYMM and never in the past");
  return value;
}
// SEPDI V17.1.1 section 7 fields used for PERSAL insurance stop orders, tagged per XML manual Annexure A.
const TRX5_FIELDS = ["TRANTYPE", "EMPL_NO", "SURNAME", "INITIALS", "IDNO", "REFERENCE_NO", "AMOUNT", "BALANCE",
  "START_DATE", "END_DATE", "DEDUCT_TYPE", "INFL_UPD", "INTERMEDIARY_ID", "COMMENTS"];
function lastDayBefore(month: string) {
  const d = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(4, 6)) - 1, 0));
  return d.toISOString().slice(0, 10).replace(/-/g, "");
}
// Rules from SEPDI V17.1.1: amounts in cents without a point; PERSAL needs an ID number, an 8-digit
// employee number and a reference of up to 20 characters identical to Q LINK's record.
// QUPD: new amount, start date = 1st of the effective salary month. QDEL: current premium, balance 0,
// start date 00000000, end date = last day of the month before the effective salary month.
function validateTrx5(data: Record<string, string>, month: string) {
  const identity = !!data.SURNAME && !!data.INITIALS && /^\d{13}$/.test(data.IDNO || "") &&
    /^[A-Z0-9]{1,20}$/.test(data.REFERENCE_NO || "") && /^\d{4}$/.test(data.DEDUCT_TYPE || "") &&
    /^[1-9]\d{0,9}$/.test(data.AMOUNT || "");
  if (!identity) throw new Error("Q-Link TRX 5 needs surname, initials, 13-digit ID, reference, 4-digit deduction type and amount in cents");
  // Alphabetic fields: letters and embedded blanks only (SEPDI 2.x / procedure manual 5.2.2); field widths from section 7.
  if (!/^[A-Z ]{1,25}$/.test(data.SURNAME) || !/^[A-Z ]{1,8}$/.test(data.INITIALS)) throw new Error("Surname (max 25) and initials (max 8) may only contain letters");
  if (data.INFL_UPD !== undefined && !["Y", "N"].includes(data.INFL_UPD)) throw new Error("INFL_UPD must be Y or N");
  if (data.INFL_UPD !== undefined && data.TRANTYPE !== "QUPD") throw new Error("INFL_UPD is only valid on QUPD");
  switch (data.TRANTYPE) {
    case "QADD":
    case "QUPD":
      if (data.START_DATE !== month + "01") throw new Error(`${data.TRANTYPE} start date must be the 1st of salary month ${month}`);
      if (data.END_DATE || data.BALANCE) throw new Error(`${data.TRANTYPE} must not carry an end date or balance here`);
      return;
    case "QDEL":
      if (data.START_DATE !== "00000000" || data.BALANCE !== "0" || data.END_DATE !== lastDayBefore(month))
        throw new Error(`QDEL needs start 00000000, balance 0 and end date ${lastDayBefore(month)}`);
      return;
    default:
      throw new Error("Only QADD, QUPD and QDEL are supported");
  }
}
export function buildQlink(input: {
  trx: 1 | 5 | 6; user: string; password: string; key: string; month: string; pay?: string;
  data?: Record<string, string>;
}, now = new Date()) {
  if (!/^[A-Z0-9]{1,64}$/.test(input.key)) throw new Error("KEY must be uppercase alphanumeric");
  const pay = input.pay ?? "1";
  if (!/^[1-9]\d{0,3}$/.test(pay)) throw new Error("Payroll identifier must be a number");
  const header = tags({ TRX: String(input.trx), INST: QLINK_INSTITUTION, PAY: pay, USER: input.user,
    PSWD: input.password, KEY: input.key, SALMON: salaryMonth(input.month, now) });
  if (input.trx === 6 && input.data && Object.keys(input.data).length) throw new Error("TRX 6 cannot contain member data");
  const data = input.data || {};
  const allowed = input.trx === 1 ? ["EMPL_NO", "IDNO", "REFERENCE_NO"] : TRX5_FIELDS;
  for (const [k, v] of Object.entries(data)) {
    if (!allowed.includes(k) || !/^[A-Z0-9 ]*$/.test(v)) throw new Error(`Invalid Q-Link field: ${k}`);
  }
  if (input.trx !== 6 && !/^\d{8}$/.test(data.EMPL_NO || "")) throw new Error("Employee number must be 8 digits");
  if (input.trx === 5) validateTrx5(data, input.month);
  return `<QLINK><HDR>${header}</HDR>${input.trx === 6 ? "" : `<DATA>${tags(data)}</DATA>`}</QLINK>`;
}
export function parseQlink(xml: string, expectedKey?: string) {
  const f = xmlLeaves(xml);
  // The manual shows SRC_IP/MSG at the root; the QA server returns them inside HDR.
  const ip = f["QLINK.SRC_IP"] ?? f["QLINK.HDR.SRC_IP"];
  if (ip) {
    if (!f["QLINK.MSG"] && !f["QLINK.HDR.MSG"]) throw new Error("Incomplete communication reply");
    return { status: WHITELISTED_IPS.includes(ip) ? "accepted" : "rejected", sourceIp: ip,
      errorCode: WHITELISTED_IPS.includes(ip) ? null : "IP_NOT_WHITELISTED" };
  }
  const key = f["QLINK.HDR.KEY"];
  if (expectedKey && key !== expectedKey) throw new Error("Q-Link response KEY mismatch");
  const error = f["QLINK.DATA.ERR_CODE"];
  const app = f["QLINK.DATA.APP_CODE"];
  if (error === undefined && app === undefined) throw new Error("Q-Link response has no outcome");
  const rejected = !!error && !/^0+$/.test(error);
  const accepted = !rejected && (error === "0" || error === "00" || app === "01");
  return { status: rejected ? "rejected" : accepted ? "accepted" : "unknown", key,
    errorCode: rejected ? error : null, employeeStatus: f["QLINK.DATA.EMP_STATUS"] ?? null };
}
