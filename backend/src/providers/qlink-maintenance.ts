// Q-Link payroll maintenance runs: bulk QUPD (premium change) and QDEL (cancellation) on PERSAL deductions.
// Flow: import list -> per-line SEPDI validation -> admin approves the exact list -> lines sent one at a time.
// A line is claimed (ready -> sending) in the database BEFORE it goes to Q-Link and is never resent
// automatically: an unclear outcome stays "unknown" until an admin checks the Q-Link portal and resolves it.
import { randomUUID } from "node:crypto";
import ExcelJS from "exceljs";
import prisma from "../lib/prisma";
import { requiredSecret } from "./config";
import { buildQlink, parseQlink, QLINK_LIVE_URL, QLINK_QA_URL, salaryMonth } from "./qlink-xml";
import { xmlLeaves } from "./xml";
import { redact } from "./redact";
import { qlinkTransport } from "./qlink-transport";

export type TranType = "QUPD" | "QDEL";
export interface MaintenanceLine {
  lineNo: number; tranType: TranType | string; emplNo: string; reference: string;
  surname: string; initials: string; idNo: string; deductType: string;
  currentCents: number | null; newCents: number | null; inflationUpdate: boolean;
  identitySource: "file" | "register" | "missing"; errors: string[];
}

// Payrolls Cortex may send to. Others (e.g. 94, BMA on Q-Link's non-government platform) are held until Q-Link
// confirms the header values for them.
export const CONFIRMED_PAYROLLS = ["1"];

// Live sending has its own lock, separate from the other providers. It opens only when
// QLINK_LIVE_SENDING_ENABLED is "true" AND the live login secrets exist. Every live run still needs approval.
export function qlinkLiveStatus(env = process.env) {
  return { enabled: env.QLINK_LIVE_SENDING_ENABLED === "true",
    credentials: !!env.QLINK_LIVE_XML_USER?.trim() && !!env.QLINK_LIVE_XML_PASSWORD?.trim() };
}
export function assertQlinkLiveAllowed(env = process.env) {
  const st = qlinkLiveStatus(env);
  if (!st.credentials) throw new Error("Live sending is locked: the live Q-Link login is not saved");
  if (!st.enabled) throw new Error("Live sending is locked: switch it on (QLINK_LIVE_SENDING_ENABLED) when you are ready to send");
}
function targetConfig(target: string) {
  if (target === "LIVE") return { url: QLINK_LIVE_URL, user: requiredSecret("QLINK_LIVE_XML_USER"), password: requiredSecret("QLINK_LIVE_XML_PASSWORD") };
  return { url: QLINK_QA_URL, user: requiredSecret("QLINK_XML_USER"), password: requiredSecret("QLINK_XML_PASSWORD") };
}
// ---- Q-Link rules (SEPDI File Layout V17.1.1, Payroll Client Procedure Manual V2.8) ----
// Annexure D payroll identifiers.
export const QLINK_PAYROLLS: Record<string, string> = { "1": "PERSAL", "2": "DOD", "4": "SARS", "5": "TELKOM", "11": "TSHWANE",
  "15": "ESKOM", "19": "FORD", "20": "MANGAUNG", "41": "SASSA", "42": "ESKOM PENSIONERS", "44": "TRANSNET", "45": "RTMC",
  "74": "NMBM", "87": "SASSA SOCIAL GRANTS", "88": "PRASA", "89": "SAA", "94": "BMA", "95": "PEP", "96": "ECPL" };
// Annexure B deduction types for insurance institutions. Vitallegal's legal cover is 0201.
export const INSURANCE_DEDUCTION_TYPES = ["0010", "0011", "0012", "0055", "0056", "0057", "0058", "0059", "0060", "0061",
  "0070", "0071", "0116", "0201", "0235", "0260", "0263", "1015"];
// Q-Link cut-off per salary month (13:00 SAST on the day Q-Link publishes). Lines are never sent after it:
// late data is moved by Q-Link to the next run, which would not match the start date sent.
export const QLINK_CUTOFFS: Record<string, string> = { "202701": "2026-12-10T13:00:00+02:00" };
export function cutoffPassed(month: string, now = new Date()) {
  const c = QLINK_CUTOFFS[month];
  return c ? now.getTime() >= new Date(c).getTime() : false;
}
function validYymmdd(v: string) {
  const mm = Number(v.slice(2, 4)), dd = Number(v.slice(4, 6));
  return mm >= 1 && mm <= 12 && dd >= 1 && dd <= new Date(Date.UTC(2000 + Number(v.slice(0, 2)), mm, 0)).getUTCDate();
}
// Inflation increases may be at most 15% of the current premium or R10, whichever is higher.
export function inflationLimitCents(currentCents: number) {
  return Math.max(Math.round(currentCents * 0.15), 1000);
}
// PERSAL accepts a real ID number, or (when unknown) the birth date YYMMDD followed by seven zeros.
export function validPersalId(id: string) {
  if (/^\d{6}0{7}$/.test(id)) return validYymmdd(id);
  return validSaId(id);
}
// South African ID check digit (Luhn) plus a real birth date.
export function validSaId(id: string) {
  if (!/^\d{13}$/.test(id) || !validYymmdd(id)) return false;
  let sum = 0;
  for (let i = 0; i < 13; i++) { let d = Number(id[12 - i]); if (i % 2) { d *= 2; if (d > 9) d -= 9; } sum += d; }
  return sum % 10 === 0;
}
const ACTIVE = ["sending", "accepted", "unknown"];

const HEADERS: Record<string, keyof MaintenanceLine | "change" | "current" | "new" | "inflation" | "amount" | "start"> = {
  employee_number: "emplNo", persal: "emplNo", persal_number: "emplNo", empl_no: "emplNo",
  reference: "reference", reference_no: "reference", policy_number: "reference",
  surname: "surname", initials: "initials", id_number: "idNo", idno: "idNo",
  deduction_type: "deductType", deduct_type: "deductType",
  change: "change", change_type: "change", action: "change",
  current_premium: "current", new_premium: "new", inflation: "inflation", inflation_increase: "inflation",
  // Q-Link's own SEPDI column names (e.g. Nicole's QUPD workbook): Type, Empl.no., ID no., Ref.no., Amount (cents), Ded.Type.
  type: "change", ref_no: "reference", id_no: "idNo", ded_type: "deductType", amount: "amount", start_date: "start",
};

function splitCsvLine(line: string) {
  const out: string[] = []; let cur = ""; let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === "," || ch === ";" || ch === "\t") { out.push(cur); cur = ""; }
    else cur += ch;
  }
  out.push(cur);
  return out.map(v => v.trim());
}
// Q-Link only accepts uppercase letters, digits and spaces in member fields.
export function qlinkText(value: string) {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase()
    .replace(/[^A-Z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
}
// Rand amounts ("R 259.00", "259", "1 259,50") to integer cents; null when blank or invalid.
export function randsToCents(value: string): number | null {
  const v = value.replace(/^R/i, "").replace(/\s/g, "").replace(/,(\d{1,2})$/, ".$1").replace(/,/g, "");
  if (!v) return null;
  if (!/^\d+(\.\d{1,2})?$/.test(v)) return NaN;
  return Math.round(Number(v) * 100);
}
function changeType(value: string): string {
  const v = value.trim().toUpperCase();
  if (["QUPD", "UPDATE", "INCREASE", "AMEND", "CHANGE", "PREMIUM CHANGE"].includes(v)) return "QUPD";
  if (["QDEL", "CANCEL", "CANCELLATION", "DELETE", "STOP"].includes(v)) return "QDEL";
  return v;
}

export function parseMaintenanceCsv(content: string): MaintenanceLine[] {
  const rows = content.replace(/^\uFEFF/, "").split(/\r?\n/).filter(l => l.trim()).map(splitCsvLine);
  return parseMaintenanceRows(rows);
}

function parseMaintenanceCsvRows(content: string) {
  return content.replace(/^\uFEFF/, "").split(/\r?\n/).filter(l => l.trim()).map(splitCsvLine);
}

// Rows from a CSV or a worksheet: first row is the header. Q-Link layout files carry AMOUNT in cents
// (the new premium for QUPD, the current premium for QDEL) and a START_DATE that must match the salary month.
// inflationDefault: for files without an inflation column (e.g. Q-Link's own layout), mark every premium change as
// an inflation increase. Only use it when the team confirms these are annual inflation increases.
export function parseMaintenanceRows(rows: string[][], month?: string, inflationDefault = false): MaintenanceLine[] {
  rows = rows.filter(r => r.some(c => c.trim()));
  if (rows.length < 2) throw new Error("The file needs a header row and at least one member line");
  if (rows.length > 5001) throw new Error("A run can hold at most 5,000 lines; split the file");
  const header = rows[0].map(h => HEADERS[h.toLowerCase().replace(/[^a-z]+/g, "_").replace(/^_|_$/g, "")]);
  for (const need of ["emplNo", "reference", "change"]) {
    if (!header.includes(need as any)) throw new Error(`Missing column for ${need === "emplNo" ? "employee number" : need}`);
  }
  return rows.slice(1).map((cells, i) => {
    const get = (name: string) => { const idx = header.indexOf(name as any); return idx < 0 ? "" : (cells[idx] ?? "").trim(); };
    const tranType = changeType(get("change"));
    let current = randsToCents(get("current"));
    let next = randsToCents(get("new"));
    const errors: string[] = [];
    const amount = get("amount").replace(/\s/g, "");
    if (amount) {
      if (!/^\d+$/.test(amount)) errors.push("Amount must be whole cents");
      else if (tranType === "QDEL") current ??= Number(amount);
      else next ??= Number(amount);
    }
    const startDate = get("start").replace(/\s/g, "");
    if (month && tranType === "QUPD" && startDate && startDate !== "00000000" && startDate !== `${month}01`)
      errors.push(`Start date ${startDate} does not match salary month ${month}`);
    const line: MaintenanceLine = {
      lineNo: i + 1, tranType, emplNo: get("emplNo").replace(/\s/g, ""),
      reference: get("reference").toUpperCase().replace(/^\s+|\s+$/g, ""), surname: qlinkText(get("surname")),
      initials: qlinkText(get("initials")).replace(/ /g, ""), idNo: get("idNo").replace(/\s/g, ""),
      deductType: get("deductType").replace(/\s/g, "") || "0201",
      currentCents: Number.isNaN(current) ? null : current, newCents: Number.isNaN(next) ? null : next,
      inflationUpdate: header.includes("inflation") ? /^(y|yes|true|1)$/i.test(get("inflation")) : inflationDefault && tranType === "QUPD",
      identitySource: "file", errors,
    };
    if (Number.isNaN(current)) line.errors.push("Current premium is not a valid rand amount");
    if (Number.isNaN(next)) line.errors.push("New premium is not a valid rand amount");
    return line;
  });
}

// Payroll number from a sheet name such as "PERSAL_0001" or "PERSAL_BMA_94"; PERSAL (1) when none is given.
export function sheetPayroll(name: string) {
  const m = name.match(/(\d{1,4})\s*$/);
  return m ? String(Number(m[1])) : "1";
}

// Each non-empty worksheet becomes its own list. Excel drops leading zeros from numeric cells, so numbers
// in fixed-width columns are padded back (PERSAL no. 8, ID no. 13, deduction type 4).
export async function readMaintenanceWorkbook(data: Buffer) {
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(data as any); } catch { throw new Error("The Excel file could not be read. Save it as .xlsx and try again."); }
  const widths: Record<string, number> = { emplNo: 8, idNo: 13, deductType: 4 };
  const sheets: { sheet: string; payroll: string; rows: string[][] }[] = [];
  for (const ws of wb.worksheets) {
    const rows: string[][] = [];
    let fields: (string | undefined)[] = [];
    ws.eachRow({ includeEmpty: false }, row => {
      const cells: string[] = [];
      for (let c = 1; c <= ws.columnCount; c++) {
        const cell = row.getCell(c); const v = cell.value as any;
        let text = v == null ? "" : typeof v === "object" ? String(v.result ?? v.text ?? v.richText?.map((t: any) => t.text).join("") ?? "") : String(v);
        const width = rows.length ? widths[fields[c - 1] ?? ""] : undefined;
        if (width && typeof (v?.result ?? v) === "number" && /^\d+$/.test(text)) text = text.padStart(width, "0");
        cells.push(text.trim());
      }
      if (!rows.length) fields = cells.map(h => HEADERS[h.toLowerCase().replace(/[^a-z]+/g, "_").replace(/^_|_$/g, "")] as string | undefined);
      rows.push(cells);
    });
    if (rows.length > 1) sheets.push({ sheet: ws.name, payroll: sheetPayroll(ws.name), rows });
  }
  if (!sheets.length) throw new Error("The workbook has no sheets with member lines");
  return sheets;
}

// Build the exact TRX 5 DATA block for a line. Throws with the SEPDI rule that failed.
export function trx5Data(line: Pick<MaintenanceLine, "tranType" | "emplNo" | "surname" | "initials" | "idNo" | "reference" | "deductType" | "currentCents" | "newCents" | "inflationUpdate">, month: string) {
  const base = { TRANTYPE: line.tranType, EMPL_NO: line.emplNo, SURNAME: line.surname, INITIALS: line.initials,
    IDNO: line.idNo, REFERENCE_NO: line.reference };
  if (line.tranType === "QUPD") {
    if (!line.newCents || line.newCents <= 0) throw new Error("Premium change needs a new premium");
    if (line.currentCents && line.currentCents === line.newCents) throw new Error("New premium equals the current premium");
    return { ...base, AMOUNT: String(line.newCents), START_DATE: `${month}01`, DEDUCT_TYPE: line.deductType,
      INFL_UPD: line.inflationUpdate ? "Y" : "N" };
  }
  if (line.tranType === "QDEL") {
    if (!line.currentCents || line.currentCents <= 0) throw new Error("Cancellation needs the current premium");
    const end = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(4, 6)) - 1, 0)).toISOString().slice(0, 10).replace(/-/g, "");
    return { ...base, AMOUNT: String(line.currentCents), BALANCE: "0", START_DATE: "00000000", END_DATE: end, DEDUCT_TYPE: line.deductType };
  }
  throw new Error("Change must be QUPD (premium change) or QDEL (cancellation)");
}

export function validateLine(line: MaintenanceLine, month: string, now = new Date()) {
  const errors = [...line.errors];
  if (!/^\d{8}$/.test(line.emplNo)) errors.push("Employee number must be 8 digits");
  if (!line.surname) errors.push("Surname missing");
  else if (!/^[A-Z ]{1,25}$/.test(line.surname)) errors.push("Surname may only contain letters (max 25)");
  if (!line.initials) errors.push("Initials missing");
  else if (!/^[A-Z]{1,8}$/.test(line.initials)) errors.push("Initials may only contain letters (max 8)");
  if (!/^\d{13}$/.test(line.idNo)) errors.push("ID number must be 13 digits");
  else if (!validPersalId(line.idNo)) errors.push("ID number fails the South African check digit (or birth date + 7 zeros is not a real date)");
  if (!/^[A-Z0-9]{1,20}$/.test(line.reference))
    errors.push("Reference must be 1-20 letters or digits, exactly as on Q-Link (no spaces or symbols)");
  if (!/^\d{4}$/.test(line.deductType)) errors.push("Deduction type must be 4 digits");
  else if (!INSURANCE_DEDUCTION_TYPES.includes(line.deductType)) errors.push(`Deduction type ${line.deductType} is not an insurance type`);
  if (line.tranType === "QUPD" && line.inflationUpdate && line.currentCents && line.newCents) {
    if (line.newCents <= line.currentCents) errors.push("Inflation flag only applies to an increase");
    else if (line.newCents - line.currentCents > inflationLimitCents(line.currentCents))
      errors.push(`Inflation increase above Q-Link's limit (15% or R10, whichever is higher: max R${((line.currentCents + inflationLimitCents(line.currentCents)) / 100).toFixed(2)})`);
  }
  if (!errors.length) {
    try {
      // Dummy credentials: this only runs the SEPDI builder rules, nothing is sent.
      buildQlink({ trx: 5, user: "VALIDATE", password: "VALIDATE", key: "VALIDATE", month, data: trx5Data(line, month) }, now);
    } catch (err: any) { errors.push(err.message); }
  }
  return errors;
}

// Things Q-Link accepts but the team should know before sending.
export function lineWarnings(line: Pick<MaintenanceLine, "tranType" | "inflationUpdate" | "currentCents" | "newCents" | "idNo">) {
  const w: string[] = [];
  if (line.tranType === "QUPD") {
    const increase = line.currentCents == null || (line.newCents ?? 0) > line.currentCents;
    if (!line.inflationUpdate && increase)
      w.push("Not flagged as an inflation increase: Q-Link treats a premium increase without the flag as a product change, which needs a new mandate");
    if (line.inflationUpdate && line.currentCents == null)
      w.push("No current premium, so the 15% / R10 inflation limit could not be checked");
  }
  if (/^\d{6}0{7}$/.test(line.idNo)) w.push("ID number is a birth date + 7 zeros (allowed by Q-Link only when the ID is unknown)");
  return w;
}

type Db = typeof prisma;
type Fetch = typeof fetch;

export class QlinkMaintenanceService {
  private sending = new Set<string>();
  constructor(private db: Db = prisma, private transport: () => Fetch = qlinkTransport) {}

  // Fill blank surname/initials/ID from the imported historical register when the PERSAL number and
  // reference identify exactly one person. Never guesses when the register disagrees with itself.
  async fillFromRegister(lines: MaintenanceLine[]) {
    const need = lines.filter(l => !l.surname || !l.initials || !l.idNo);
    if (!need.length) return;
    const rows = await this.db.historicalRegisterRow.findMany({
      where: { persalNumber: { in: [...new Set(need.map(l => l.emplNo))] } },
      select: { persalNumber: true, persalNetcashRef: true, surname: true, initials: true, idNumber: true },
    });
    for (const line of need) {
      const people = new Map<string, { surname: string; initials: string; idNo: string }>();
      for (const r of rows) {
        if (r.persalNumber?.trim() !== line.emplNo) continue;
        if (r.persalNetcashRef && qlinkText(r.persalNetcashRef).replace(/ /g, "") !== line.reference) continue;
        const p = { surname: qlinkText(r.surname || ""), initials: qlinkText(r.initials || "").replace(/ /g, ""),
          idNo: (r.idNumber || "").replace(/\s/g, "") };
        if (p.surname && p.initials && /^\d{13}$/.test(p.idNo)) people.set(`${p.surname}|${p.initials}|${p.idNo}`, p);
      }
      if (people.size !== 1) { line.identitySource = "missing"; continue; }
      const p = [...people.values()][0];
      line.surname ||= p.surname; line.initials ||= p.initials; line.idNo ||= p.idNo;
      line.identitySource = "register";
    }
  }

  // A CSV becomes one run; a workbook becomes one run per sheet, each keeping its own payroll.
  async createRuns(input: { name: string; salaryMonth: string; content?: string; workbookBase64?: string; inflation?: boolean; createdBy: number }) {
    if (!input.workbookBase64) return [await this.createRun({ ...input, rows: parseMaintenanceCsvRows(input.content || ""), payroll: "1" })];
    const sheets = await readMaintenanceWorkbook(Buffer.from(input.workbookBase64, "base64"));
    const month = salaryMonth(input.salaryMonth);
    for (const s of sheets) {
      if (!QLINK_PAYROLLS[s.payroll]) throw new Error(`Sheet "${s.sheet}" names payroll ${s.payroll}, which is not a Q-Link payroll`);
      parseMaintenanceRows(s.rows, month); // refuse the whole workbook before creating anything
    }
    const out = [];
    for (const s of sheets) {
      const name = sheets.length > 1 ? `${input.name.slice(0, 50)} – ${s.sheet}`.slice(0, 80) : input.name;
      out.push(await this.createRun({ ...input, name, rows: s.rows, payroll: s.payroll }));
    }
    return out;
  }

  async createRun(input: { name: string; salaryMonth: string; rows: string[][]; payroll: string; inflation?: boolean; createdBy: number }) {
    const month = salaryMonth(input.salaryMonth);
    const lines = parseMaintenanceRows(input.rows, month, !!input.inflation);
    await this.fillFromRegister(lines);
    const seen = new Set<string>();
    const runId = randomUUID();
    const items = lines.map(line => {
      const errors = validateLine(line, month);
      const dup = `${line.emplNo}|${line.reference}`;
      if (seen.has(dup)) errors.push("Same deduction appears more than once in this file");
      seen.add(dup);
      return { id: randomUUID(), runId, lineNo: line.lineNo, tranType: line.tranType, emplNo: line.emplNo,
        reference: line.reference, surname: line.surname, initials: line.initials, idNo: line.idNo,
        deductType: line.deductType, salaryMonth: month, currentCents: line.currentCents, newCents: line.newCents,
        inflationUpdate: line.inflationUpdate, key: "CTX" + randomUUID().replace(/-/g, "").slice(0, 20).toUpperCase(),
        status: errors.length ? "invalid" : "ready", errorMessage: errors.join("; ") || null,
        response: { identitySource: line.identitySource, warnings: lineWarnings(line) } as any };
    });
    // Block lines already sent (or queued) to live payroll for the same deduction and month.
    // Test-server runs never block: the same list is normally tried on the test server first.
    const active = await this.db.qlinkMaintenanceItem.findMany({
      where: { salaryMonth: month, status: { in: ["ready", ...ACTIVE] }, run: { target: "LIVE", status: { not: "draft" } },
        OR: items.filter(i => i.status === "ready").map(i => ({ emplNo: i.emplNo, reference: i.reference, tranType: i.tranType })) },
      select: { emplNo: true, reference: true, tranType: true, run: { select: { name: true } } },
    });
    for (const item of items) {
      const hit = active.find(a => a.emplNo === item.emplNo && a.reference === item.reference && a.tranType === item.tranType);
      if (hit && item.status === "ready") { item.status = "invalid"; item.errorMessage = `Already in run "${hit.run.name}" for this month`; }
    }
    await this.db.$transaction([
      this.db.qlinkMaintenanceRun.create({ data: { id: runId, name: input.name, salaryMonth: month, payroll: input.payroll, target: "QA", createdBy: input.createdBy } }),
      this.db.qlinkMaintenanceItem.createMany({ data: items }),
    ]);
    return this.get(runId);
  }

  async list() {
    const runs = await this.db.qlinkMaintenanceRun.findMany({ orderBy: { createdAt: "desc" }, take: 50 });
    const counts = await this.db.qlinkMaintenanceItem.groupBy({ by: ["runId", "status"], _count: true,
      where: { runId: { in: runs.map(r => r.id) } } });
    return runs.map(r => ({ ...r, counts: Object.fromEntries(counts.filter(c => c.runId === r.id).map(c => [c.status, c._count])) }));
  }

  async get(id: string) {
    const run = await this.db.qlinkMaintenanceRun.findUnique({ where: { id } });
    if (!run) throw new Error("Run not found");
    const items = await this.db.qlinkMaintenanceItem.findMany({ where: { runId: id }, orderBy: { lineNo: "asc" } });
    // ID numbers are masked in the list; the full value is only used when building the message.
    return { run, items: items.map(i => ({ ...i, idNo: i.idNo ? `${i.idNo.slice(0, 6)}*******` : "" })) };
  }

  async approve(id: string, actor: number, target: "QA" | "LIVE") {
    if (target === "LIVE") assertQlinkLiveAllowed();
    const run = await this.db.qlinkMaintenanceRun.findUnique({ where: { id } });
    if (!run) throw new Error("Run not found");
    if (!CONFIRMED_PAYROLLS.includes(run.payroll))
      throw new Error(`Payroll ${run.payroll} is on hold until Q-Link confirms how to send to it. The lines are kept as a draft.`);
    if (run.status !== "draft") throw new Error("Only a draft run can be approved");
    if (cutoffPassed(run.salaryMonth)) throw new Error(`Q-Link's cut-off for salary month ${run.salaryMonth} has passed`);
    if (target === "LIVE") await this.liveChecks(id, run.salaryMonth);
    const ready = await this.db.qlinkMaintenanceItem.count({ where: { runId: id, status: "ready" } });
    if (!ready) throw new Error("No valid lines to approve");
    try {
      await this.db.$transaction(async tx => {
        const done = await tx.qlinkMaintenanceRun.updateMany({ where: { id, status: "draft" },
          data: { status: "approved", approvedBy: actor, approvedAt: new Date(), target } });
        if (!done.count) throw new Error("Only a draft run can be approved");
        // The database refuses a second live instruction for the same deduction and month.
        await tx.qlinkMaintenanceItem.updateMany({ where: { runId: id }, data: { target } });
      });
    } catch (err: any) {
      if (err?.code === "P2002") throw new Error("Another live run for this month already holds one of these lines. Nothing was approved.");
      throw err;
    }
    return this.get(id);
  }

  // Before a live approval: placeholder or mistyped IDs and lines already sent live this month are set aside.
  private async liveChecks(id: string, month: string) {
    const ready = await this.db.qlinkMaintenanceItem.findMany({ where: { runId: id, status: "ready" } });
    const sent = ready.length ? await this.db.qlinkMaintenanceItem.findMany({
      where: { salaryMonth: month, runId: { not: id }, run: { target: "LIVE", status: { not: "draft" } },
        OR: [{ status: { in: ACTIVE } }, { status: "ready" }], },
      select: { emplNo: true, reference: true, tranType: true } }) : [];
    const already = new Set(sent.map(s => `${s.emplNo}|${s.reference}|${s.tranType}`));
    for (const item of ready) {
      const problem = !validPersalId(item.idNo) ? "ID number fails the South African check digit; not allowed on live"
        : already.has(`${item.emplNo}|${item.reference}|${item.tranType}`) ? "Already sent or queued to live payroll for this month" : null;
      if (problem) await this.db.qlinkMaintenanceItem.updateMany({ where: { id: item.id, status: "ready" },
        data: { status: "invalid", errorMessage: problem } });
    }
  }

  async remove(id: string) {
    const run = await this.db.qlinkMaintenanceRun.findUnique({ where: { id } });
    if (!run) throw new Error("Run not found");
    if (run.status !== "draft") throw new Error("Only a draft run can be deleted");
    await this.db.$transaction([
      this.db.qlinkMaintenanceItem.deleteMany({ where: { runId: id } }),
      this.db.qlinkMaintenanceRun.delete({ where: { id } }),
    ]);
    return { deleted: true };
  }

  // Starts sending in the background and returns immediately; the page polls the run.
  async start(id: string) {
    const run = await this.db.qlinkMaintenanceRun.findUnique({ where: { id } });
    if (!run) throw new Error("Run not found");
    if (!["approved", "sending"].includes(run.status)) throw new Error("Approve the run before sending");
    if (run.target === "LIVE") { assertQlinkLiveAllowed(); if (!run.approvedBy) throw new Error("Live runs need approval"); }
    if (!CONFIRMED_PAYROLLS.includes(run.payroll)) throw new Error(`Payroll ${run.payroll} is not confirmed with Q-Link`);
    if (cutoffPassed(run.salaryMonth)) throw new Error(`Q-Link's cut-off for salary month ${run.salaryMonth} has passed`);
    targetConfig(run.target);
    if (this.sending.has(id)) return this.get(id);
    await this.db.qlinkMaintenanceRun.update({ where: { id }, data: { status: "sending" } });
    this.sending.add(id);
    void this.sendAll(id).catch(err => console.error("Q-Link run failed:", err?.message))
      .finally(() => this.sending.delete(id));
    return this.get(id);
  }

  async sendAll(id: string) {
    for (;;) {
      if (cutoffPassed((await this.db.qlinkMaintenanceRun.findUniqueOrThrow({ where: { id } })).salaryMonth)) {
        await this.db.qlinkMaintenanceRun.update({ where: { id }, data: { status: "approved" } });
        return; // remaining lines stay ready and unsent
      }
      const next = await this.db.qlinkMaintenanceItem.findFirst({ where: { runId: id, status: "ready" }, orderBy: { lineNo: "asc" } });
      if (!next) break;
      await this.sendOne(next.id);
    }
    const open = await this.db.qlinkMaintenanceItem.count({ where: { runId: id, status: { in: ["ready", "sending"] } } });
    if (!open) await this.db.qlinkMaintenanceRun.update({ where: { id }, data: { status: "completed" } });
  }

  async sendOne(itemId: string) {
    const item = await this.db.qlinkMaintenanceItem.findUniqueOrThrow({ where: { id: itemId }, include: { run: true } });
    if (item.run.target !== "QA") { assertQlinkLiveAllowed(); if (!item.run.approvedBy) throw new Error("Live runs need approval"); }
    if (!CONFIRMED_PAYROLLS.includes(item.run.payroll)) throw new Error(`Payroll ${item.run.payroll} is not confirmed with Q-Link`);
    const cfg = targetConfig(item.run.target);
    let xml: string;
    try {
      xml = buildQlink({ trx: 5, pay: item.run.payroll, user: cfg.user, password: cfg.password,
        key: item.key, month: item.salaryMonth, data: trx5Data(item, item.salaryMonth) });
    } catch (err: any) {
      await this.db.qlinkMaintenanceItem.updateMany({ where: { id: itemId, status: "ready" },
        data: { status: "invalid", errorMessage: err.message } });
      return;
    }
    // Claim committed before the network call; a second caller cannot send the same line.
    const claim = await this.db.qlinkMaintenanceItem.updateMany({ where: { id: itemId, status: "ready" },
      data: { status: "sending", sentAt: new Date() } });
    if (!claim.count) return;
    let text: string;
    try {
      const res = await this.transport()(cfg.url, { method: "POST", headers: { "Content-Type": "text/xml; charset=us-ascii" },
        body: xml, signal: AbortSignal.timeout(30_000), redirect: "error" });
      text = await res.text();
      if (!res.ok) throw new Error(`Q-Link HTTP ${res.status}`);
    } catch (err: any) {
      await this.db.qlinkMaintenanceItem.update({ where: { id: itemId }, data: { status: "unknown", errorCode: "TRANSPORT",
        errorMessage: `${err.message || "Connection failed"}. Outcome unknown: check the Q-Link portal before resending.` } });
      return;
    }
    let status = "unknown", errorCode: string | null = null, logId: string | null = null, leaves: Record<string, string> = {};
    try {
      const parsed = parseQlink(text, item.key);
      leaves = xmlLeaves(text);
      status = parsed.status; errorCode = parsed.errorCode;
      logId = leaves["QLINK.DATA.WEB_FUNCTION_LOG_ID"] || null;
    } catch (err: any) { errorCode = "UNREADABLE"; }
    const reply = Object.fromEntries(Object.entries(leaves).filter(([k]) => k.startsWith("QLINK.DATA."))
      .map(([k, v]) => [k.slice(11), v]).filter(([k]) => !["IDNO"].includes(k)));
    await this.db.qlinkMaintenanceItem.update({ where: { id: itemId }, data: {
      status, errorCode, qlinkLogId: logId,
      errorMessage: status === "rejected" ? `Q-Link error ${errorCode} (look up the code on the Q-Link portal)`
        : status === "unknown" ? "Q-Link reply did not confirm the outcome. Check the portal before resending." : null,
      response: redact({ ...(item.response as any || {}), reply }) as any } });
    if (status === "accepted" && item.run.target === "LIVE" && item.tranType === "QUPD") {
      await this.db.premiumUpdate.create({ data: { memberId: item.emplNo, updateType: "QUPD",
        oldPremium: (item.currentCents ?? 0) / 100, newPremium: (item.newCents ?? 0) / 100, qlinkResult: "0 - Ok", errorCode: null } });
    }
  }

  // After checking the Q-Link portal, an admin records the real outcome of an unclear line.
  async resolve(itemId: string, actor: number, outcome: "accepted" | "rejected", note: string) {
    const done = await this.db.qlinkMaintenanceItem.updateMany({ where: { id: itemId, status: { in: ["unknown", "sending"] } },
      data: { status: outcome, resolvedBy: actor, resolvedNote: note } });
    if (!done.count) throw new Error("Only an unclear line can be resolved");
    const item = await this.db.qlinkMaintenanceItem.findUniqueOrThrow({ where: { id: itemId } });
    const open = await this.db.qlinkMaintenanceItem.count({ where: { runId: item.runId, status: { in: ["ready", "sending"] } } });
    if (!open && !this.sending.has(item.runId))
      await this.db.qlinkMaintenanceRun.updateMany({ where: { id: item.runId, status: "sending" }, data: { status: "completed" } });
    return item;
  }

  async resultsCsv(id: string) {
    const { run, items } = await this.get(id);
    const esc = (v: unknown) => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const rands = (c: number | null) => c == null ? "" : (c / 100).toFixed(2);
    const head = ["line", "change", "employee_number", "reference", "surname", "initials", "current_premium", "new_premium",
      "salary_month", "status", "error_code", "message", "qlink_log_id", "sent_at"];
    const body = items.map(i => [i.lineNo, i.tranType, i.emplNo, i.reference, i.surname, i.initials, rands(i.currentCents),
      rands(i.newCents), i.salaryMonth, i.status, i.errorCode, i.errorMessage || i.resolvedNote, i.qlinkLogId,
      i.sentAt?.toISOString()].map(esc).join(","));
    return { filename: `qlink-${run.name.replace(/[^A-Za-z0-9]+/g, "-")}-${run.salaryMonth}.csv`, csv: [head.join(","), ...body].join("\n") };
  }
}
export const qlinkMaintenance = new QlinkMaintenanceService();
