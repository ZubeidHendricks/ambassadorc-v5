// Q-Link payroll maintenance runs: bulk QUPD (premium change) and QDEL (cancellation) on PERSAL deductions.
// Flow: import list -> per-line SEPDI validation -> admin approves the exact list -> lines sent one at a time.
// A line is claimed (ready -> sending) in the database BEFORE it goes to Q-Link and is never resent
// automatically: an unclear outcome stays "unknown" until an admin checks the Q-Link portal and resolves it.
import { randomUUID } from "node:crypto";
import prisma from "../lib/prisma";
import { assertLiveAllowed, requiredSecret } from "./config";
import { buildQlink, parseQlink, QLINK_QA_URL, salaryMonth } from "./qlink-xml";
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

const HEADERS: Record<string, keyof MaintenanceLine | "change" | "current" | "new" | "inflation"> = {
  employee_number: "emplNo", persal: "emplNo", persal_number: "emplNo", empl_no: "emplNo",
  reference: "reference", reference_no: "reference", policy_number: "reference",
  surname: "surname", initials: "initials", id_number: "idNo", idno: "idNo",
  deduction_type: "deductType", deduct_type: "deductType",
  change: "change", change_type: "change", action: "change",
  current_premium: "current", new_premium: "new", inflation: "inflation", inflation_increase: "inflation",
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
  const rows = content.replace(/^\uFEFF/, "").split(/\r?\n/).filter(l => l.trim());
  if (rows.length < 2) throw new Error("The file needs a header row and at least one member line");
  if (rows.length > 5001) throw new Error("A run can hold at most 5,000 lines; split the file");
  const header = splitCsvLine(rows[0]).map(h => HEADERS[h.toLowerCase().replace(/[^a-z]+/g, "_").replace(/^_|_$/g, "")]);
  for (const need of ["emplNo", "reference", "change"]) {
    if (!header.includes(need as any)) throw new Error(`Missing column for ${need === "emplNo" ? "employee number" : need}`);
  }
  return rows.slice(1).map((row, i) => {
    const cells = splitCsvLine(row);
    const get = (name: string) => { const idx = header.indexOf(name as any); return idx < 0 ? "" : (cells[idx] ?? ""); };
    const current = randsToCents(get("current"));
    const next = randsToCents(get("new"));
    const line: MaintenanceLine = {
      lineNo: i + 1, tranType: changeType(get("change")), emplNo: get("emplNo").replace(/\s/g, ""),
      reference: qlinkText(get("reference")).replace(/ /g, ""), surname: qlinkText(get("surname")),
      initials: qlinkText(get("initials")).replace(/ /g, ""), idNo: get("idNo").replace(/\s/g, ""),
      deductType: get("deductType").replace(/\s/g, "") || "0201",
      currentCents: Number.isNaN(current) ? null : current, newCents: Number.isNaN(next) ? null : next,
      inflationUpdate: /^(y|yes|true|1)$/i.test(get("inflation")),
      identitySource: "file", errors: [],
    };
    if (Number.isNaN(current)) line.errors.push("Current premium is not a valid rand amount");
    if (Number.isNaN(next)) line.errors.push("New premium is not a valid rand amount");
    return line;
  });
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
  if (!line.initials) errors.push("Initials missing");
  if (!/^\d{13}$/.test(line.idNo)) errors.push("ID number must be 13 digits");
  if (!/^[A-Z0-9]{1,20}$/.test(line.reference)) errors.push("Reference must be 1-20 letters or digits");
  if (!/^\d{4}$/.test(line.deductType)) errors.push("Deduction type must be 4 digits");
  if (!errors.length) {
    try {
      // Dummy credentials: this only runs the SEPDI builder rules, nothing is sent.
      buildQlink({ trx: 5, user: "VALIDATE", password: "VALIDATE", key: "VALIDATE", month, data: trx5Data(line, month) }, now);
    } catch (err: any) { errors.push(err.message); }
  }
  return errors;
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

  async createRun(input: { name: string; salaryMonth: string; content: string; createdBy: number }) {
    const month = salaryMonth(input.salaryMonth);
    const lines = parseMaintenanceCsv(input.content);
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
        response: { identitySource: line.identitySource } as any };
    });
    // Block lines already sent (or in flight) in another run for the same deduction and month.
    const active = await this.db.qlinkMaintenanceItem.findMany({
      where: { salaryMonth: month, status: { in: ["ready", "sending", "accepted", "unknown"] },
        OR: items.filter(i => i.status === "ready").map(i => ({ emplNo: i.emplNo, reference: i.reference, tranType: i.tranType })) },
      select: { emplNo: true, reference: true, tranType: true, run: { select: { name: true } } },
    });
    for (const item of items) {
      const hit = active.find(a => a.emplNo === item.emplNo && a.reference === item.reference && a.tranType === item.tranType);
      if (hit && item.status === "ready") { item.status = "invalid"; item.errorMessage = `Already in run "${hit.run.name}" for this month`; }
    }
    await this.db.$transaction([
      this.db.qlinkMaintenanceRun.create({ data: { id: runId, name: input.name, salaryMonth: month, target: "QA", createdBy: input.createdBy } }),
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
    if (target === "LIVE") assertLiveAllowed(true);
    const ready = await this.db.qlinkMaintenanceItem.count({ where: { runId: id, status: "ready" } });
    if (!ready) throw new Error("No valid lines to approve");
    const done = await this.db.qlinkMaintenanceRun.updateMany({ where: { id, status: "draft" },
      data: { status: "approved", approvedBy: actor, approvedAt: new Date(), target } });
    if (!done.count) throw new Error("Only a draft run can be approved");
    return this.get(id);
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
    if (run.target === "LIVE") assertLiveAllowed(!!run.approvedBy);
    requiredSecret("QLINK_XML_USER"); requiredSecret("QLINK_XML_PASSWORD");
    if (this.sending.has(id)) return this.get(id);
    await this.db.qlinkMaintenanceRun.update({ where: { id }, data: { status: "sending" } });
    this.sending.add(id);
    void this.sendAll(id).catch(err => console.error("Q-Link run failed:", err?.message))
      .finally(() => this.sending.delete(id));
    return this.get(id);
  }

  async sendAll(id: string) {
    for (;;) {
      const next = await this.db.qlinkMaintenanceItem.findFirst({ where: { runId: id, status: "ready" }, orderBy: { lineNo: "asc" } });
      if (!next) break;
      await this.sendOne(next.id);
    }
    const open = await this.db.qlinkMaintenanceItem.count({ where: { runId: id, status: { in: ["ready", "sending"] } } });
    if (!open) await this.db.qlinkMaintenanceRun.update({ where: { id }, data: { status: "completed" } });
  }

  async sendOne(itemId: string) {
    const item = await this.db.qlinkMaintenanceItem.findUniqueOrThrow({ where: { id: itemId }, include: { run: true } });
    if (item.run.target !== "QA") assertLiveAllowed(!!item.run.approvedBy);
    let xml: string;
    try {
      xml = buildQlink({ trx: 5, user: requiredSecret("QLINK_XML_USER"), password: requiredSecret("QLINK_XML_PASSWORD"),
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
      const res = await this.transport()(QLINK_QA_URL, { method: "POST", headers: { "Content-Type": "text/xml; charset=us-ascii" },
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
