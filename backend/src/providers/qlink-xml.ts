import { tags, xmlLeaves } from "./xml";
export const QLINK_QA_URL = "https://govtest.qlink.co.za/cgi-bin/XmlProc";
// Q LINK confirmed (27 Nov 2026): always send institution 3396 to Q LINK; 290 is the PERSAL code.
export const QLINK_INSTITUTION = "3396";
export const WHITELISTED_IPS = ["54.195.3.54", "54.217.142.99"];
export function salaryMonth(value: string, now = new Date()) {
  const current = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Johannesburg", year: "numeric", month: "2-digit" }).formatToParts(now);
  const min = current.find(x => x.type === "year")!.value + current.find(x => x.type === "month")!.value;
  if (!/^\d{4}(0[1-9]|1[0-2])$/.test(value) || value < min) throw new Error("SALMON must be CCYYMM and never in the past");
  return value;
}
export function buildQlink(input: {
  trx: 1 | 5 | 6; user: string; password: string; key: string; month: string;
  data?: Record<string, string>;
}, now = new Date()) {
  if (!/^[A-Z0-9]{1,64}$/.test(input.key)) throw new Error("KEY must be uppercase alphanumeric");
  const header = tags({ TRX: String(input.trx), INST: QLINK_INSTITUTION, PAY: "1", USER: input.user,
    PSWD: input.password, KEY: input.key, SALMON: salaryMonth(input.month, now) });
  if (input.trx === 6 && input.data && Object.keys(input.data).length) throw new Error("TRX 6 cannot contain member data");
  const data = input.data || {};
  const allowed = input.trx === 1 ? ["EMPL_NO", "IDNO", "REFERENCE_NO"] :
    ["TRANTYPE", "EMPL_NO", "SURNAME", "INITIALS", "IDNO", "REFERENCE_NO", "AMOUNT", "START_DATE", "DEDUCT_TYPE"];
  for (const [k, v] of Object.entries(data)) {
    if (!allowed.includes(k) || !/^[A-Z0-9 ]*$/.test(v)) throw new Error(`Invalid Q-Link field: ${k}`);
  }
  if (input.trx !== 6 && !/^\d{8}$/.test(data.EMPL_NO || "")) throw new Error("Employee number must be 8 digits");
  if (input.trx === 5) {
    if (data.TRANTYPE !== "QADD" || !/^[1-9]\d*$/.test(data.AMOUNT || "") ||
        data.DEDUCT_TYPE !== "3396" || !/^\d{8}$/.test(data.START_DATE || "") ||
        !data.REFERENCE_NO || !data.SURNAME || !data.INITIALS || !/^\d{13}$/.test(data.IDNO || ""))
      throw new Error("Incomplete QADD; PERSAL deduction code must be 3396");
  }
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
