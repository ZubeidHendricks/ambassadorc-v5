import { Router, Response } from "express";
import crypto from "crypto";
import { parseString } from "fast-csv";
import prisma from "../lib/prisma";
import { decryptBankValue, encryptBankValue, getBankDetailsEncryptionKey } from "../lib/bank-crypto";
import { authenticate, AuthRequest } from "../middleware/auth";
import { nativeSaleExportEligibilityWhere } from "../exports/eligibility";

const router = Router();
router.use(authenticate);
type FeedbackRequest = AuthRequest & {
  feedbackAmbassador?: { id: number; role?: string; isActive: boolean };
};

router.use(async (req: AuthRequest, res: Response, next) => {
  try {
    const id = req.ambassador?.id;
    if (!Number.isSafeInteger(id) || id < 1) {
      res.status(401).json({ success: false, error: "Authentication required." });
      return;
    }
    const ambassador = await prisma.ambassador.findUnique({
      where: { id },
      select: { id: true, role: true, isActive: true },
    });
    if (!ambassador?.isActive) {
      res.status(401).json({ success: false, error: "Your account is inactive or no longer exists." });
      return;
    }
    (req as FeedbackRequest).feedbackAmbassador = ambassador;
    next();
  } catch {
    res.status(503).json({ success: false, error: "Unable to verify your account." });
  }
});

type Provider = "NETCASH" | "QLINK";
type PipelineStageCounts = {
  captured: number;
  qaPending: number;
  qaApproved: number;
  readyForExport: number;
  filesGenerated: number;
  awaitingFeedback: number;
  providerSuccess: number;
  providerFailure: number;
  masterRecords: number;
};

export const PIPELINE_PROVIDER_LABELS: Record<Provider, string> = {
  NETCASH: "Netcash",
  QLINK: "Guardrisk (Q-Link feedback)",
};

export const PIPELINE_NOTICES = [
  "Scope is native operational sales only; historical master-register archives and sync data are excluded.",
  "Stage counts are cumulative or current operational counts and intentionally overlap; they are not a conversion funnel.",
  "Ready for export uses the same QA and export eligibility rules as daily file generation. A raw source status T alone is not export-ready.",
  "Generated files are internal call files only; generated does not mean sent to a provider.",
  "QLINK is the internal export branch; Guardrisk is its feedback source.",
] as const;
export type FeedbackRow = { rowNumber: number; saleId: number; policyNumber?: string; outcome: "SUCCESS" | "FAILURE"; externalReference?: string; reason?: string; feedbackAt: Date; sequence: number; agentId: number };
type SaleLookup = { id: number; agentId: number };
type PolicyLookup = { saleId: number | null };
type ExportLookup = { provider: string | null; lastExportedAt: Date | null };
export type FeedbackLookups = {
  saleById: (id: number) => Promise<SaleLookup | null>;
  policyByNumber: (policyNumber: string) => Promise<PolicyLookup | null>;
  exportBySaleId: (saleId: number) => Promise<ExportLookup | null>;
};
const DEFAULT_FAILURE_REASON = "Provider rejected; review bank details";

export function isOperations(role?: string) { return role === "ADMIN" || role === "QA_OFFICER"; }
function text(value: unknown, max = 1000) { return typeof value === "string" ? value.trim().slice(0, max) : ""; }
function normalizeHeader(value: string) { return value.replace(/^\uFEFF/, "").toLowerCase().replace(/[\s_-]/g, ""); }

/**
 * fast-csv is already installed through ExcelJS.  Keep parsing in one place so
 * imports and regression tests use the same RFC 4180 implementation.  In
 * particular, this handles quoted commas, escaped quotes, CRLF and newlines
 * inside quoted fields; the old line-oriented parser did not.
 */
export function parseCsv(content: string): Promise<string[][]> {
  return new Promise((resolve, reject) => {
    const rows: string[][] = [];
    const parser = parseString(content, {
      headers: false,
      ignoreEmpty: true,
      trim: false,
    });
    parser
      .on("error", reject)
      .on("data", (row: string[]) => rows.push(row))
      .on("end", () => resolve(rows));
  });
}

export function parseFeedbackDate(value: string): Date | null {
  const raw = value.trim();
  if (!raw) return null;
  const timestamp = Date.parse(raw);
  if (!Number.isFinite(timestamp)) return null;

  // Date.parse normalises impossible ISO dates (for example 2026-02-31) to a
  // different day.  Reject those rather than silently changing provider
  // feedback history.
  const datePart = raw.match(/^(\d{4})-(\d{2})-(\d{2})(?:$|[T\s])/);
  if (datePart) {
    const year = Number(datePart[1]);
    const month = Number(datePart[2]);
    const day = Number(datePart[3]);
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    if (month < 1 || month > 12 || day < 1 || day > daysInMonth) return null;
  }

  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function isFeedbackNewer(feedbackAt: Date, sequence: number, previousAt: Date | null, previousSequence: number): boolean {
  if (!previousAt) return true;
  return feedbackAt.getTime() > previousAt.getTime()
    || (feedbackAt.getTime() === previousAt.getTime() && sequence > previousSequence);
}

function positiveIntegerQuery(value: unknown, name: string, fallback: number): { value?: number; error?: string } {
  if (value === undefined) return { value: fallback };
  if (typeof value !== "string" || !/^\d+$/.test(value)) return { error: `${name} must be a positive integer.` };
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) return { error: `${name} must be a positive integer.` };
  return { value: parsed };
}

export async function validate(
  _provider: Provider,
  content: string,
  lookups: FeedbackLookups = {
    saleById: (id) => prisma.sale.findUnique({ where: { id }, select: { id: true, agentId: true } }),
    policyByNumber: (policyNumber) => prisma.policy.findUnique({ where: { policyNumber }, select: { saleId: true } }),
    exportBySaleId: (saleId) => prisma.saleExportMaster.findUnique({ where: { saleId }, select: { provider: true, lastExportedAt: true } }),
  },
): Promise<{ rows: FeedbackRow[]; errors: string[]; hash: string }> {
  const hash = crypto.createHash("sha256").update(content, "utf8").digest("hex");
  const errors: string[] = [];
  if (Buffer.byteLength(content, "utf8") > 1024 * 1024) return { rows: [], errors: ["CSV exceeds the 1 MB limit."], hash };
  let parsed: string[][];
  try { parsed = await parseCsv(content); } catch (e) { return { rows: [], errors: [e instanceof Error ? e.message : "Malformed CSV."], hash }; }
  if (parsed.length < 2) return { rows: [], errors: ["CSV needs a header and at least one data row."], hash };
  const headers = parsed[0].map(normalizeHeader);
  const index = (aliases: string[]) => headers.findIndex((h) => aliases.includes(h));
  const sale = index(["saleid"]); const policy = index(["policynumber"]); const outcome = index(["status", "outcome"]);
  const reference = index(["externalreference", "reference"]); const reason = index(["reason", "failure_reason", "failurereason"]);
  const feedbackAt = index(["feedbackdate", "feedbackat", "date"]); const sequence = index(["sequence", "attempt"]);
  if (sale < 0 && policy < 0) errors.push("Header requires saleId or policyNumber.");
  if (outcome < 0) errors.push("Header requires status (SUCCESS or FAILURE).");
  if (feedbackAt < 0) errors.push("Header requires feedbackDate.");
  const duplicateHeader = headers.find((header, i) => header && headers.indexOf(header) !== i);
  if (duplicateHeader) errors.push(`Header contains duplicate column "${duplicateHeader}".`);
  if (errors.length) return { rows: [], errors, hash };
  const rows: FeedbackRow[] = []; const seen = new Map<number, string>();
  const sales = new Map<number, SaleLookup | null>();
  const policies = new Map<string, PolicyLookup | null>();
  const exports = new Map<number, ExportLookup | null>();
  const findSale = async (id: number) => {
    if (!sales.has(id)) sales.set(id, await lookups.saleById(id));
    return sales.get(id) ?? null;
  };
  const findPolicy = async (policyNumber: string) => {
    if (!policies.has(policyNumber)) policies.set(policyNumber, await lookups.policyByNumber(policyNumber));
    return policies.get(policyNumber) ?? null;
  };
  const findExport = async (saleId: number) => {
    if (!exports.has(saleId)) exports.set(saleId, await lookups.exportBySaleId(saleId));
    return exports.get(saleId) ?? null;
  };
  for (let i = 1; i < parsed.length; i++) {
    const r = parsed[i];
    if (r.length !== headers.length) {
      errors.push(`Row ${i + 1}: expected ${headers.length} columns but found ${r.length}.`);
      continue;
    }
    const saleValue = sale >= 0 ? text(r[sale], 30) : ""; const policyValue = policy >= 0 ? text(r[policy], 50) : "";
    const hasSaleId = Boolean(saleValue);
    let saleId = saleValue ? Number(saleValue) : NaN;
    let found: SaleLookup | null = null;
    if (saleValue && (!/^\d+$/.test(saleValue) || !Number.isSafeInteger(saleId) || saleId < 1)) errors.push(`Row ${i + 1}: saleId must be a positive integer.`);
    if (!saleValue && !policyValue) errors.push(`Row ${i + 1}: saleId or policyNumber is required.`);
    if (saleValue && /^\d+$/.test(saleValue) && Number.isSafeInteger(saleId) && saleId > 0) {
      found = await findSale(saleId);
      if (!found) errors.push(`Row ${i + 1}: saleId ${saleId} is unknown.`);
    }
    if (policyValue) {
      const p = await findPolicy(policyValue);
      if (!p?.saleId) errors.push(`Row ${i + 1}: policyNumber is unknown or not linked to a sale.`);
      else {
        const policySale = await findSale(p.saleId);
        if (found && found.id !== p.saleId) errors.push(`Row ${i + 1}: saleId and policyNumber identify different sales.`);
        else if (!hasSaleId) { saleId = p.saleId; found = policySale; }
        else if (!policySale) errors.push(`Row ${i + 1}: policyNumber is not linked to an existing sale.`);
      }
    }
    const status = text(r[outcome], 20).toUpperCase();
    if (status !== "SUCCESS" && status !== "FAILURE") errors.push(`Row ${i + 1}: status must be SUCCESS or FAILURE.`);
    const dateValue = text(r[feedbackAt], 80);
    const date = parseFeedbackDate(dateValue);
    if (!dateValue) errors.push(`Row ${i + 1}: feedbackDate is required.`);
    else if (!date) errors.push(`Row ${i + 1}: feedbackDate is invalid.`);
    const seqValue = sequence >= 0 ? text(r[sequence], 20) : ""; const seq = seqValue ? Number(seqValue) : 0;
    if (!Number.isInteger(seq) || seq < 0) errors.push(`Row ${i + 1}: sequence must be a non-negative integer.`);
    if (found) {
      const exported = await findExport(found.id);
      if (!exported?.lastExportedAt) errors.push(`Row ${i + 1}: saleId ${found.id} has no completed provider export.`);
      else if (exported.provider !== _provider) errors.push(`Row ${i + 1}: feedback provider does not match the sale's export provider.`);
      else {
        const exportedAt = exported.lastExportedAt instanceof Date ? exported.lastExportedAt.getTime() : new Date(exported.lastExportedAt).getTime();
        if (date && Number.isFinite(exportedAt) && date.getTime() < exportedAt) errors.push(`Row ${i + 1}: feedbackDate cannot be earlier than the sale's export time.`);
      }
    }
    if (found && date && (status === "SUCCESS" || status === "FAILURE")) {
      const fingerprint = `${status}|${text(r[reference], 150)}|${date.toISOString()}|${seq}`;
      const prior = seen.get(found.id); if (prior && prior !== fingerprint) errors.push(`Row ${i + 1}: conflicting duplicate result for saleId ${found.id}.`);
      seen.set(found.id, fingerprint);
      rows.push({ rowNumber: i + 1, saleId: found.id, policyNumber: policyValue || undefined, outcome: status as "SUCCESS" | "FAILURE", externalReference: reference >= 0 ? text(r[reference], 150) || undefined : undefined, reason: reason >= 0 ? text(r[reason], 1000) || undefined : undefined, feedbackAt: date, sequence: seq, agentId: found.agentId });
    }
  }
  return { rows, errors, hash };
}

class FeedbackConflictError extends Error {
  readonly statusCode = 409;
}

function isUniqueConstraintError(error: unknown): boolean {
  const candidate = error as { code?: string; meta?: { code?: string }; message?: string } | null;
  return candidate?.code === "P2002"
    || candidate?.meta?.code === "23505"
    || candidate?.message?.includes("duplicate key") === true;
}

function duplicateImportResponse(existing: any) {
  return {
    id: existing.id,
    duplicate: true,
    rowCount: existing.rowCount,
    committedAt: existing.committedAt,
  };
}

router.get("/template", (req: FeedbackRequest, res: Response) => {
  const provider = text(req.query.provider, 20).toUpperCase();
  if (!["NETCASH", "QLINK"].includes(provider)) { res.status(400).json({ success: false, error: "Provider must be NETCASH or QLINK." }); return; }
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${provider.toLowerCase()}_feedback_template.csv"`);
  res.send("saleId,policyNumber,status,externalReference,reason,feedbackDate,sequence\n123,,SUCCESS,provider-reference,,2026-06-14T12:00:00Z,1\n");
});

router.post("/preview", async (req: FeedbackRequest, res: Response) => {
  if (!isOperations(req.feedbackAmbassador?.role)) { res.status(403).json({ success: false, error: "Only admin or QA users can preview provider feedback." }); return; }
  const provider = text(req.body?.provider, 20).toUpperCase() as Provider; const content = typeof req.body?.content === "string" ? req.body.content : "";
  if (!["NETCASH", "QLINK"].includes(provider)) { res.status(400).json({ success: false, error: "Provider must be NETCASH or QLINK." }); return; }
  try {
    const result = await validate(provider, content);
    res.json({ success: true, data: { provider, contentHash: result.hash, valid: result.errors.length === 0, errors: result.errors, rows: result.rows.map(({ agentId, ...r }) => ({ ...r, feedbackAt: r.feedbackAt.toISOString() })), supportedHeaders: ["saleId", "policyNumber", "status", "externalReference", "reason", "feedbackDate", "sequence"] } });
  } catch {
    res.status(500).json({ success: false, error: "Feedback preview could not be generated." });
  }
});

router.post("/commit", async (req: FeedbackRequest, res: Response) => {
  if (!isOperations(req.feedbackAmbassador?.role)) { res.status(403).json({ success: false, error: "Only admin or QA users can import provider feedback." }); return; }
  const provider = text(req.body?.provider, 20).toUpperCase() as Provider; const content = typeof req.body?.content === "string" ? req.body.content : "";
  if (req.body?.confirmed !== true) { res.status(400).json({ success: false, error: "Commit confirmation is required." }); return; }
  if (!["NETCASH", "QLINK"].includes(provider)) { res.status(400).json({ success: false, error: "Provider must be NETCASH or QLINK." }); return; }
  let checked: Awaited<ReturnType<typeof validate>>;
  try {
    checked = await validate(provider, content);
  } catch {
    res.status(500).json({ success: false, error: "Feedback import could not be validated." });
    return;
  }
  if (checked.errors.length) { res.status(400).json({ success: false, error: "Feedback import was rejected; no rows were saved.", details: checked.errors }); return; }
  try {
    const imported = await prisma.$transaction(async (tx) => {
      // Lock every sale touched by this import before checking idempotency or
      // applying feedback.  Sorting avoids deadlocks when two files overlap
      // on several sales, and serialises first-import races for the same sale.
      const saleIds = [...new Set(checked.rows.map((row) => row.saleId))].sort((a, b) => a - b);
      const lockedSaleAgents = new Map<number, number>();
      for (const saleId of saleIds) {
        // Read the owner under the same row lock used for the import. The
        // validation snapshot may be stale if an agent was reassigned after
        // preview, so never use FeedbackRow.agentId for repair ownership.
        const locked = await tx.$queryRawUnsafe<any[]>(`SELECT "id","agentId" FROM "sales" WHERE "id"=$1 FOR UPDATE`, saleId);
        if (!locked[0]) throw new Error(`Sale ${saleId} no longer exists.`);
        lockedSaleAgents.set(saleId, Number(locked[0].agentId));
      }
      const existing = await tx.$queryRawUnsafe<any[]>(`SELECT "id", "rowCount", "committedAt" FROM "feedback_imports" WHERE "provider"=$1 AND "contentHash"=$2 FOR UPDATE`, provider, checked.hash);
      if (existing[0]) return { ...duplicateImportResponse(existing[0]), duplicate: true };

      const created = await tx.$queryRawUnsafe<any[]>(`INSERT INTO "feedback_imports" ("provider","contentHash","sourceName","rowCount","importedBy") VALUES ($1,$2,$3,$4,$5) RETURNING "id","committedAt"`, provider, checked.hash, text(req.body?.sourceName, 255) || null, checked.rows.length, req.feedbackAmbassador!.id);
      if (!created[0]) throw new Error("Feedback import could not be created.");
      const importId = created[0].id;
      for (const row of checked.rows) {
        const masters = await tx.$queryRawUnsafe<any[]>(`SELECT "lastFeedbackAt", "feedbackSequence", "outcome", "externalReference","provider","lastExportedAt" FROM "sale_export_masters" WHERE "saleId"=$1 FOR UPDATE`, row.saleId);
        const old = masters[0];
        if (!old?.lastExportedAt) {
          throw new FeedbackConflictError(`Row ${row.rowNumber}: saleId ${row.saleId} has no completed provider export.`);
        }
        if (old.provider !== provider) {
          throw new FeedbackConflictError(`Row ${row.rowNumber}: feedback provider does not match the sale's export provider.`);
        }
        const exportedAt = old.lastExportedAt instanceof Date ? old.lastExportedAt.getTime() : new Date(old.lastExportedAt).getTime();
        if (Number.isFinite(exportedAt) && row.feedbackAt.getTime() < exportedAt) {
          throw new FeedbackConflictError(`Row ${row.rowNumber}: feedbackDate cannot be earlier than the sale's export time.`);
        }
        if (old?.lastFeedbackAt) {
          const oldAt = old.lastFeedbackAt instanceof Date ? old.lastFeedbackAt.getTime() : new Date(old.lastFeedbackAt).getTime();
          const oldSequence = Number(old.feedbackSequence);
          if (Number.isFinite(oldAt) && !isFeedbackNewer(row.feedbackAt, row.sequence, new Date(oldAt), oldSequence)) {
            throw new FeedbackConflictError(`Row ${row.rowNumber}: feedbackDate and sequence must be newer than the current feedback for saleId ${row.saleId}.`);
          }
        }
        const effectiveReason = row.outcome === "FAILURE"
          ? row.reason || DEFAULT_FAILURE_REASON
          : row.reason || null;
        const currentAgentId = lockedSaleAgents.get(row.saleId);
        if (!Number.isSafeInteger(currentAgentId) || currentAgentId < 1) {
          throw new Error(`Sale ${row.saleId} has no valid assigned agent.`);
        }
        await tx.$executeRawUnsafe(`INSERT INTO "feedback_import_rows" ("feedbackImportId","rowNumber","saleId","policyNumber","outcome","externalReference","reason","feedbackAt","sequence") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, importId, row.rowNumber, row.saleId, row.policyNumber || null, row.outcome, row.externalReference || null, row.reason || null, row.feedbackAt, row.sequence);
        await tx.$executeRawUnsafe(`INSERT INTO "sale_export_masters" ("saleId","outcome","provider","externalReference","lastFeedbackAt","reason","feedbackImportId","feedbackSequence","readyForReexport") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,false) ON CONFLICT ("saleId") DO UPDATE SET "outcome"=EXCLUDED."outcome","provider"=EXCLUDED."provider","externalReference"=EXCLUDED."externalReference","lastFeedbackAt"=EXCLUDED."lastFeedbackAt","reason"=EXCLUDED."reason","feedbackImportId"=EXCLUDED."feedbackImportId","feedbackSequence"=EXCLUDED."feedbackSequence","readyForReexport"=false,"updatedAt"=CURRENT_TIMESTAMP`, row.saleId, row.outcome, provider, row.externalReference || null, row.feedbackAt, effectiveReason, importId, row.sequence);
        const active = await tx.$queryRawUnsafe<any[]>(`SELECT "id" FROM "bank_detail_repairs" WHERE "saleId"=$1 AND "status" IN ('OPEN','QA_PENDING','READY_FOR_REEXPORT','REEXPORTED') ORDER BY "updatedAt" DESC FOR UPDATE`, row.saleId);
        if (row.outcome === "FAILURE") {
          let repairId = active[0]?.id;
          if (active.length) {
            // A provider failure invalidates every in-progress submission for
            // this sale.  Contact, authorization, and submission must be
            // collected again rather than allowing an old READY row to export.
            for (const repair of active) {
              await tx.$executeRawUnsafe(
                `UPDATE "bank_detail_repairs"
                    SET "status"='OPEN',"assignedToId"=$2,"reason"=$3,"sourceImportId"=$4,
                        "resolvedAt"=NULL,"resolvedById"=NULL,
                        "callOutcome"=NULL,"callNotes"=NULL,"nextCallAt"=NULL,
                        "authorizationReference"=NULL,"customerAuthorized"=false,
                        "submittedById"=NULL,"submittedAt"=NULL,
                        "qaReviewedById"=NULL,"qaReviewedAt"=NULL,"qaReason"=NULL,
                        "updatedAt"=CURRENT_TIMESTAMP
                  WHERE "id"=$1`,
                repair.id,
                currentAgentId,
                effectiveReason,
                importId,
              );
              await tx.$executeRawUnsafe(
                `UPDATE "secure_bank_details"
                    SET "authorizationReference"=NULL,"customerAuthorized"=false,"updatedAt"=CURRENT_TIMESTAMP
                  WHERE "repairId"=$1`,
                repair.id,
              );
              await tx.$executeRawUnsafe(
                `INSERT INTO "bank_detail_repair_events" ("repairId","actorId","event","reason") VALUES ($1,$2,'FAILED_IMPORT',$3)`,
                repair.id,
                req.feedbackAmbassador!.id,
                effectiveReason,
              );
            }
          } else {
            const r = await tx.$queryRawUnsafe<any[]>(`INSERT INTO "bank_detail_repairs" ("saleId","assignedToId","status","reason","sourceImportId") VALUES ($1,$2,'OPEN',$3,$4) RETURNING "id"`, row.saleId, currentAgentId, effectiveReason, importId);
            repairId = r[0].id;
            await tx.$executeRawUnsafe(`INSERT INTO "bank_detail_repair_events" ("repairId","actorId","event","reason") VALUES ($1,$2,'FAILED_IMPORT',$3)`, repairId, req.feedbackAmbassador!.id, effectiveReason);
          }
        } else if (active[0]) {
          // Success closes every in-progress repair, including a stale
          // submission left beside a newer ready/re-exported row.
          for (const repair of active) {
            await tx.$executeRawUnsafe(`UPDATE "bank_detail_repairs" SET "status"='CLOSED',"resolvedAt"=CURRENT_TIMESTAMP,"updatedAt"=CURRENT_TIMESTAMP WHERE "id"=$1`, repair.id);
            await tx.$executeRawUnsafe(`INSERT INTO "bank_detail_repair_events" ("repairId","actorId","event","reason") VALUES ($1,$2,'CLOSED_BY_SUCCESS',$3)`, repair.id, req.feedbackAmbassador!.id, "Provider success feedback");
          }
        }
      }
      const imported = { id: importId, rowCount: checked.rows.length, committedAt: created[0].committedAt, duplicate: false };
      // Audit in the same transaction as the import.  A successful response
      // must never leave a committed import without its audit trail.
      await tx.auditLog.create({ data: { userId: String(req.feedbackAmbassador!.id), action: "FEEDBACK_IMPORT", entity: "FeedbackImport", entityId: String(imported.id), details: { provider, contentHash: checked.hash, rowCount: imported.rowCount }, ipAddress: req.ip ?? null } });
      return imported;
    });
    res.status(imported.duplicate ? 200 : 201).json({ success: true, data: imported });
  } catch (error) {
    if (error instanceof FeedbackConflictError) {
      res.status(error.statusCode).json({ success: false, error: "Feedback import conflicts with newer feedback.", details: [error.message] });
      return;
    }
    if (isUniqueConstraintError(error)) {
      // This is only expected if a database transaction raced before the sale
      // row lock became visible.  Return the same idempotent result rather
      // than exposing a database constraint error.
      try {
        const existing = await prisma.$queryRawUnsafe<any[]>(`SELECT "id", "rowCount", "committedAt" FROM "feedback_imports" WHERE "provider"=$1 AND "contentHash"=$2`, provider, checked.hash);
        if (existing[0]) { res.json({ success: true, data: duplicateImportResponse(existing[0]) }); return; }
      } catch {
        // Fall through to the generic persistence error.
      }
    }
    res.status(500).json({ success: false, error: "Feedback import could not be committed." });
  }
});

router.get("/imports", async (req: FeedbackRequest, res: Response) => {
  if (!isOperations(req.feedbackAmbassador?.role)) { res.status(403).json({ success: false, error: "Only admin or QA users can view feedback history." }); return; }
  const imports = await prisma.$queryRawUnsafe<any[]>(`SELECT "id","provider","contentHash","sourceName","rowCount","importedBy","committedAt" FROM "feedback_imports" ORDER BY "committedAt" DESC LIMIT 50`);
  res.json({ success: true, data: { imports } });
});

// ─── GET /api/export-feedback/pipeline — native operational pipeline summary ──
router.get("/pipeline", async (req: FeedbackRequest, res: Response) => {
  if (!isOperations(req.feedbackAmbassador?.role)) {
    res.status(403).json({ success: false, error: "Only admin or QA users can view the operational pipeline." });
    return;
  }
  try {
    // The CTE is deliberately the same eligibility predicate used by
    // buildMidnightExport.  In particular, a raw FoxPro T marker does not
    // override the QA-approved/PASSED and repair safeguards.
    const [stageRows, providerRows] = await Promise.all([
      prisma.$queryRawUnsafe<PipelineStageCounts[]>(`
        WITH eligible AS (
          SELECT s."id"
            FROM "sales" s
           WHERE ${nativeSaleExportEligibilityWhere("s")}
        ),
        exported_masters AS (
          SELECT m."saleId",m."provider",m."outcome"
            FROM "sale_export_masters" m
            JOIN "sales" s ON s."id"=m."saleId"
           WHERE m."lastExportedAt" IS NOT NULL AND EXISTS (SELECT 1 FROM clients c WHERE c.id=s."clientId" AND c.is_test=false)
             AND m."provider" IN ('NETCASH','QLINK')
        )
        SELECT
          (SELECT COUNT(*)::int FROM "sales" s WHERE EXISTS (SELECT 1 FROM clients c WHERE c.id=s."clientId" AND c.is_test=false)) AS "captured",
          (SELECT COUNT(*)::int FROM "sales" s WHERE s."status"='QA_PENDING' AND EXISTS (SELECT 1 FROM clients c WHERE c.id=s."clientId" AND c.is_test=false)) AS "qaPending",
          (SELECT COUNT(*)::int FROM "sales" s WHERE s."status"='QA_APPROVED' AND EXISTS (SELECT 1 FROM clients c WHERE c.id=s."clientId" AND c.is_test=false)
             AND EXISTS (SELECT 1 FROM "quality_checks" q WHERE q."saleId"=s."id" AND q."status"='PASSED')) AS "qaApproved",
          (SELECT COUNT(*)::int FROM eligible) AS "readyForExport",
          (SELECT COUNT(*)::int FROM "file_exports"
             WHERE "direction"='OUTBOUND' AND "importType" IN ('NETCASH','QLINK') AND "status"='COMPLETED') AS "filesGenerated",
          (SELECT COUNT(DISTINCT "saleId")::int FROM exported_masters WHERE "outcome" IS NULL) AS "awaitingFeedback",
          (SELECT COUNT(DISTINCT "saleId")::int FROM exported_masters WHERE "outcome"='SUCCESS') AS "providerSuccess",
          (SELECT COUNT(DISTINCT "saleId")::int FROM exported_masters WHERE "outcome"='FAILURE') AS "providerFailure",
          (SELECT COUNT(DISTINCT "saleId")::int FROM exported_masters) AS "masterRecords"
      `),
      prisma.$queryRawUnsafe<Array<{ provider: Provider; total: number; pending: number; success: number; failure: number }>>(`
        WITH providers AS (
          SELECT 'NETCASH'::text AS "provider"
          UNION ALL SELECT 'QLINK'::text
        ),
        exported_masters AS (
          SELECT m."saleId",m."provider",m."outcome"
            FROM "sale_export_masters" m
            JOIN "sales" s ON s."id"=m."saleId"
           WHERE m."lastExportedAt" IS NOT NULL AND EXISTS (SELECT 1 FROM clients c WHERE c.id=s."clientId" AND c.is_test=false)
             AND m."provider" IN ('NETCASH','QLINK')
        )
        SELECT p."provider",
               COUNT(DISTINCT m."saleId")::int AS "total",
               COUNT(DISTINCT m."saleId") FILTER (WHERE m."outcome" IS NULL)::int AS "pending",
               COUNT(DISTINCT m."saleId") FILTER (WHERE m."outcome"='SUCCESS')::int AS "success",
               COUNT(DISTINCT m."saleId") FILTER (WHERE m."outcome"='FAILURE')::int AS "failure"
          FROM providers p
          LEFT JOIN exported_masters m ON m."provider"=p."provider"
         GROUP BY p."provider"
         ORDER BY CASE p."provider" WHEN 'NETCASH' THEN 1 ELSE 2 END
      `),
    ]);
    const stages = stageRows[0];
    if (!stages || providerRows.length !== 2) {
      throw new Error("Pipeline aggregation returned an incomplete result.");
    }
    res.json({
      success: true,
      data: {
        generatedAt: new Date().toISOString(),
        scope: "native operational sales",
        stages,
        providers: providerRows.map((row) => ({
          provider: row.provider,
          label: PIPELINE_PROVIDER_LABELS[row.provider],
          total: Number(row.total),
          pending: Number(row.pending),
          success: Number(row.success),
          failure: Number(row.failure),
        })),
        notices: [...PIPELINE_NOTICES],
      },
    });
  } catch {
    // Never substitute mock zeroes when an operational database query fails.
    res.status(503).json({ success: false, error: "Operational pipeline summary is currently unavailable." });
  }
});

router.get("/master", async (req: FeedbackRequest, res: Response) => {
  const role = req.feedbackAmbassador?.role;
  if (!(isOperations(role) || role === "AGENT")) { res.status(403).json({ success: false, error: "Master records are restricted to operations and assigned agents." }); return; }
  const pageResult = positiveIntegerQuery(req.query.page, "page", 1);
  const limitResult = positiveIntegerQuery(req.query.limit, "limit", 20);
  if (pageResult.error || limitResult.error) { res.status(400).json({ success: false, error: pageResult.error || limitResult.error }); return; }
  const page = pageResult.value!;
  const limit = Math.min(100, limitResult.value!);
  const offset = (page - 1) * limit;
  if (!Number.isSafeInteger(offset)) { res.status(400).json({ success: false, error: "page is too large." }); return; }
  const search = text(req.query.search, 100); const outcome = text(req.query.outcome, 20).toUpperCase(); const provider = text(req.query.provider, 20).toUpperCase(); const repair = text(req.query.repair, 30).toUpperCase();
  if (provider && !["NETCASH", "QLINK"].includes(provider)) { res.status(400).json({ success: false, error: "Provider must be NETCASH or QLINK." }); return; }
  // READY remains the UI-friendly alias. Filter the lateral latest-repair row
  // below rather than any historical repair: an old CLOSED row must not make a
  // currently QA_PENDING repair appear in the closed queue (or vice versa).
  const repairStatus = repair === "READY" ? "READY_FOR_REEXPORT" : repair;
  if (repairStatus && !["OPEN", "QA_PENDING", "READY_FOR_REEXPORT", "REEXPORTED", "CLOSED"].includes(repairStatus)) {
    res.status(400).json({ success: false, error: "Repair must be OPEN, QA_PENDING, READY, REEXPORTED, or CLOSED." });
    return;
  }
  const sortBy = ["updatedAt", "lastFeedbackAt", "clientName", "outcome"].includes(text(req.query.sortBy, 30)) ? text(req.query.sortBy, 30) : "updatedAt";
  const direction = text(req.query.direction, 4).toUpperCase() === "ASC" ? "ASC" : "DESC";
  const values: any[] = []; const conditions: string[] = ['c.is_test=false'];
  const add = (sql: string, value: any) => { values.push(value); conditions.push(sql.replace("?", `$${values.length}`)); };
  if (search) {
    values.push(`%${search}%`, `%${search}%`, search, `%${search}%`);
    conditions.push(`(c."firstName" ILIKE $${values.length - 3} OR c."lastName" ILIKE $${values.length - 2} OR CAST(s."id" AS text)=$${values.length - 1} OR p."policyNumber" ILIKE $${values.length})`);
  }
  if (outcome && ["SUCCESS", "FAILURE", "PENDING"].includes(outcome)) add(`COALESCE(m."outcome",'PENDING')=?`, outcome);
  if (provider) add(`m."provider"=?`, provider);
  if (repairStatus) add(`COALESCE(r."status",'')=?`, repairStatus);
  if (role === "AGENT") add(`s."agentId"=?`, req.feedbackAmbassador!.id);
  conditions.push(`m."lastExportedAt" IS NOT NULL AND m."provider" IN ('NETCASH','QLINK')`);
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const sortColumn: Record<string, string> = { updatedAt: `COALESCE(m."lastFeedbackAt",s."updatedAt")`, lastFeedbackAt: `m."lastFeedbackAt"`, clientName: `c."lastName"`, outcome: `m."outcome"` };
  const base = `FROM "sales" s JOIN "clients" c ON c."id"=s."clientId" LEFT JOIN "policies" p ON p."saleId"=s."id" LEFT JOIN "sale_export_masters" m ON m."saleId"=s."id" LEFT JOIN LATERAL (SELECT rr.* FROM "bank_detail_repairs" rr WHERE rr."saleId"=s."id" ORDER BY rr."updatedAt" DESC,rr."id" DESC LIMIT 1) r ON true`;
  const counts = await prisma.$queryRawUnsafe<any[]>(`SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE m."outcome"='SUCCESS')::int AS success, COUNT(*) FILTER (WHERE m."outcome"='FAILURE')::int AS failure, COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM "bank_detail_repairs" rr WHERE rr."saleId"=s."id" AND rr."status"='OPEN'))::int AS "openRepairs" ${base} ${where}`, ...values);
  const dataValues = [...values, limit, offset];
   const records = await prisma.$queryRawUnsafe<any[]>(`SELECT s."id" AS "saleId", CONCAT(c."firstName",' ',c."lastName") AS "clientName",c."cellphone",p."policyNumber",s."status" AS "saleStatus",m."outcome",m."provider",m."externalReference",m."lastFeedbackAt",m."reason",m."readyForReexport",COALESCE(r."status",'') AS "repairStatus",r."callOutcome",r."callNotes",r."nextCallAt",r."authorizationReference",r."customerAuthorized",r."submittedById",r."submittedAt",r."qaReviewedById",r."qaReviewedAt",r."qaReason",CASE WHEN b."repairId" IS NULL THEN NULL ELSE json_build_object('bankName',b."bankName",'accountLastFour',CONCAT('••••',b."accountLastFour"),'accountType',b."accountType") END AS "bankDetails" ${base} LEFT JOIN "secure_bank_details" b ON b."repairId"=r."id" ${where} ORDER BY ${sortColumn[sortBy]} ${direction} NULLS LAST LIMIT $${dataValues.length - 1} OFFSET $${dataValues.length}`, ...dataValues);
  res.json({ success: true, data: { records, counts: counts[0] ?? { total: 0, success: 0, failure: 0, openRepairs: 0 }, pagination: { page, limit, total: Number(counts[0]?.total ?? 0), totalPages: Math.max(1, Math.ceil(Number(counts[0]?.total ?? 0) / limit)) } } });
});

router.get("/master/:saleId", async (req: FeedbackRequest, res: Response) => {
  const saleId = Number(req.params.saleId); const role = req.feedbackAmbassador?.role;
  if (!/^\d+$/.test(req.params.saleId) || !Number.isSafeInteger(saleId) || saleId < 1) { res.status(400).json({ success: false, error: "Invalid sale ID." }); return; }
  const sale = await prisma.sale.findUnique({
    where: { id: saleId },
    select: {
      agentId: true,
      client: { select: { cellphone: true } },
      policy: { select: { policyNumber: true } },
      exportMaster: { select: { provider: true, lastExportedAt: true } },
    },
  });
  if (!sale) { res.status(404).json({ success: false, error: "Sale not found." }); return; }
  if (!(isOperations(role) || (role === "AGENT" && sale.agentId === req.feedbackAmbassador!.id))) { res.status(403).json({ success: false, error: "You may only view your own assigned sale records." }); return; }
  if (!sale.exportMaster?.lastExportedAt || !["NETCASH", "QLINK"].includes(sale.exportMaster.provider ?? "")) {
    res.status(404).json({ success: false, error: "Exported sale record not found." });
    return;
  }
  const [feedback, repairs, events] = await Promise.all([
    prisma.$queryRawUnsafe<any[]>(`SELECT f."provider",r."outcome",r."externalReference",r."reason",r."feedbackAt",r."sequence",r."rowNumber",f."sourceName" FROM "feedback_import_rows" r JOIN "feedback_imports" f ON f."id"=r."feedbackImportId" WHERE r."saleId"=$1 ORDER BY r."feedbackAt" DESC,r."sequence" DESC`, saleId),
    prisma.$queryRawUnsafe<any[]>(`SELECT r."id",r."status",r."reason",r."assignedToId",r."createdAt",r."updatedAt",r."callOutcome",r."callNotes",r."nextCallAt",r."authorizationReference",r."customerAuthorized",r."submittedById",r."submittedAt",r."qaReviewedById",r."qaReviewedAt",r."qaReason",b."bankName",b."accountLastFour",b."accountType" FROM "bank_detail_repairs" r LEFT JOIN "secure_bank_details" b ON b."repairId"=r."id" WHERE r."saleId"=$1 ORDER BY r."updatedAt" DESC`, saleId),
    prisma.$queryRawUnsafe<any[]>(`SELECT e."repairId",e."actorId",e."event",e."reason" AS "eventReason",e."authorizationReference",e."createdAt" AS "eventAt" FROM "bank_detail_repair_events" e JOIN "bank_detail_repairs" r ON r."id"=e."repairId" WHERE r."saleId"=$1 ORDER BY e."createdAt" DESC`, saleId),
  ]);
  res.json({
    success: true,
    data: {
      cellphone: sale.client.cellphone,
      policyNumber: sale.policy?.policyNumber ?? null,
      feedback,
      repairs: repairs.map((r) => ({ ...r, accountLastFour: r.accountLastFour ? `••••${r.accountLastFour}` : null })),
      events,
    },
  });
});

export function canAccessRepair(repair: { assignedToId?: unknown; agentId?: unknown }, userId: number, role?: string): boolean {
  return isOperations(role)
    || (role === "AGENT" && Number(repair.assignedToId) === userId && Number(repair.agentId) === userId);
}

class RepairMutationError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
  }
}

/**
 * Mutating a repair always takes locks in this order: sale, export master,
 * repair.  This matches the import/export workflows and makes the
 * authorization and status check part of the same transaction as the write.
 */
async function lockRepairForMutation(tx: any, id: number, userId: number, role?: string, requireOpen = true, operation = "edit") {
  const saleRows = await tx.$queryRawUnsafe(
    `SELECT s."id",s."agentId"
       FROM "bank_detail_repairs" r
       JOIN "sales" s ON s."id"=r."saleId"
      WHERE r."id"=$1
      FOR UPDATE OF s`,
    id,
  );
  if (!saleRows[0]) throw new RepairMutationError("Repair not found.", 404);
  const saleId = Number(saleRows[0].id);

  await tx.$queryRawUnsafe(
    `SELECT "saleId" FROM "sale_export_masters" WHERE "saleId"=$1 FOR UPDATE`,
    saleId,
  );

  const repairs = await tx.$queryRawUnsafe(
    `SELECT r.* FROM "bank_detail_repairs" r WHERE r."id"=$1 FOR UPDATE`,
    id,
  );
  if (!repairs[0]) throw new RepairMutationError("Repair not found.", 404);
  const repair = { ...repairs[0], agentId: saleRows[0].agentId, saleId };
  if (!canAccessRepair(repair, userId, role)) {
    throw new RepairMutationError(`You may only ${operation} your assigned repairs.`, 403);
  }
  if (requireOpen && repair.status !== "OPEN") {
    throw new RepairMutationError("Only open repairs can be changed.", 409);
  }
  return repair;
}

router.get("/repairs", async (req: FeedbackRequest, res: Response) => {
  const role = req.feedbackAmbassador?.role; if (!(isOperations(role) || role === "AGENT")) { res.status(403).json({ success: false, error: "Repair access is restricted to operations and assigned agents." }); return; }
  const agentParams: any[] = [];
  const agentClause = role === "AGENT" ? `AND r."assignedToId"=$1 AND s."agentId"=$1` : "";
  if (role === "AGENT") agentParams.push(req.feedbackAmbassador!.id);
  const repairs = await prisma.$queryRawUnsafe<any[]>(`SELECT r."id",r."saleId",r."assignedToId",r."status",r."reason",r."createdAt",r."updatedAt",r."callOutcome",r."callNotes",r."nextCallAt",r."authorizationReference",r."customerAuthorized",r."submittedById",r."submittedAt",r."qaReviewedById",r."qaReviewedAt",r."qaReason",c."firstName",c."lastName",c."cellphone",p."policyNumber",m."outcome",m."provider",m."externalReference",b."bankName",b."accountLastFour",b."accountType" FROM "bank_detail_repairs" r JOIN "sales" s ON s."id"=r."saleId" JOIN "clients" c ON c."id"=s."clientId" LEFT JOIN "policies" p ON p."saleId"=s."id" LEFT JOIN "sale_export_masters" m ON m."saleId"=s."id" LEFT JOIN "secure_bank_details" b ON b."repairId"=r."id" WHERE 1=1 ${agentClause} ORDER BY CASE WHEN r."status"='OPEN' THEN 0 ELSE 1 END,r."updatedAt" DESC`, ...agentParams);
  const events = repairs.length ? await prisma.$queryRawUnsafe<any[]>(
    `SELECT "id","repairId","actorId","event","reason","authorizationReference","createdAt"
       FROM "bank_detail_repair_events" WHERE "repairId"=ANY($1::int[])
       ORDER BY "createdAt" DESC,"id" DESC`,
    repairs.map((repair) => repair.id),
  ) : [];
  res.json({ success: true, data: { repairs: repairs.map((r) => ({
    ...r,
    events: events.filter((event) => event.repairId === r.id),
    bankDetails: r.bankName ? { bankName: r.bankName, accountLastFour: `••••${r.accountLastFour}`, accountType: r.accountType } : null,
  })) } });
});

router.post("/repairs/:id/call-outcome", async (req: FeedbackRequest, res: Response) => {
  const id = Number(req.params.id);
  if (!/^\d+$/.test(req.params.id) || !Number.isSafeInteger(id) || id < 1) {
    res.status(400).json({ success: false, error: "Invalid repair ID." });
    return;
  }
  const outcome = text(req.body?.outcome, 20).toUpperCase();
  const notes = text(req.body?.notes, 1000);
  const nextCallValue = req.body?.nextCallAt;
  if (!["CONTACTED", "CALL_BACK", "DECLINED", "WRONG_NUMBER"].includes(outcome)) {
    res.status(400).json({ success: false, error: "Outcome must be CONTACTED, CALL_BACK, DECLINED, or WRONG_NUMBER." });
    return;
  }
  if (!notes) {
    res.status(400).json({ success: false, error: "Call notes are required." });
    return;
  }
  let nextCallAt: Date | null = null;
  if (nextCallValue !== undefined && nextCallValue !== null && String(nextCallValue).trim()) {
    const timestamp = new Date(String(nextCallValue)).getTime();
    if (!Number.isFinite(timestamp)) {
      res.status(400).json({ success: false, error: "nextCallAt must be a valid datetime." });
      return;
    }
    nextCallAt = new Date(timestamp);
  }
  if (outcome === "CALL_BACK" && (!nextCallAt || nextCallAt.getTime() <= Date.now())) {
    res.status(400).json({ success: false, error: "CALL_BACK requires a future nextCallAt datetime." });
    return;
  }
  if (outcome !== "CALL_BACK" && nextCallAt) {
    res.status(400).json({ success: false, error: "nextCallAt is only valid for CALL_BACK." });
    return;
  }
  try {
    await prisma.$transaction(async (tx) => {
      const repair = await lockRepairForMutation(tx, id, req.feedbackAmbassador!.id, req.feedbackAmbassador?.role, true, "record a call outcome");
      // A new call outcome starts a new authorization evidence attempt.  The
      // encrypted account may remain for operational comparison, but it can
      // never be submitted without a new bank-save authorization reference.
      await tx.$executeRawUnsafe(
        `UPDATE "bank_detail_repairs"
            SET "callOutcome"=$2,"callNotes"=$3,"nextCallAt"=$4,
                "authorizationReference"=NULL,"customerAuthorized"=false,
                "submittedById"=NULL,"submittedAt"=NULL,
                "qaReviewedById"=NULL,"qaReviewedAt"=NULL,"qaReason"=NULL,
                "resolvedById"=NULL,"resolvedAt"=NULL,
                "updatedAt"=CURRENT_TIMESTAMP
          WHERE "id"=$1 AND "status"='OPEN'`,
        id,
        outcome,
        notes,
        nextCallAt,
      );
      await tx.$executeRawUnsafe(
        `UPDATE "secure_bank_details"
            SET "authorizationReference"=NULL,"customerAuthorized"=false,"updatedAt"=CURRENT_TIMESTAMP
          WHERE "repairId"=$1`,
        id,
      );
      await tx.$executeRawUnsafe(
        `INSERT INTO "bank_detail_repair_events" ("repairId","actorId","event","reason") VALUES ($1,$2,$3,$4)`,
        id,
        req.feedbackAmbassador!.id,
        `CALL_OUTCOME_${outcome}`,
        notes,
      );
      if (repair.status !== "OPEN") throw new RepairMutationError("Only open repairs can record a call outcome.", 409);
    });
    res.json({
      success: true,
      data: {
        repairId: id,
        status: "OPEN",
        callOutcome: outcome,
        callNotes: notes,
        nextCallAt: nextCallAt?.toISOString() ?? null,
        customerAuthorized: false,
        authorizationReference: null,
      },
    });
  } catch (error) {
    if (error instanceof RepairMutationError) { res.status(error.statusCode).json({ success: false, error: error.message }); return; }
    res.status(500).json({ success: false, error: "Call outcome could not be recorded." });
  }
});

router.put("/repairs/:id/bank-details", async (req: FeedbackRequest, res: Response) => {
  const id = Number(req.params.id);
  if (!/^\d+$/.test(req.params.id) || !Number.isSafeInteger(id) || id < 1) { res.status(400).json({ success: false, error: "Invalid repair ID." }); return; }
  const bankName = text(req.body?.bankName, 100); const accountNumber = text(req.body?.accountNumber, 50).replace(/\s/g, ""); const branchCode = text(req.body?.branchCode, 20).replace(/\s/g, ""); const accountType = text(req.body?.accountType, 30);
  const authorizationReference = text(req.body?.authorizationReference, 255);
  const customerAuthorized = req.body?.customerAuthorized === true;
  if (bankName.length < 2 || !/^\d{6,20}$/.test(accountNumber) || !/^\d{6,10}$/.test(branchCode) || !["CHEQUE","SAVINGS","TRANSMISSION"].includes(accountType)) { res.status(400).json({ success: false, error: "Provide a bank name, 6–20 digit account number, 6–10 digit branch code, and supported account type." }); return; }
  if (!authorizationReference || !customerAuthorized) {
    res.status(400).json({ success: false, error: "Customer authorization and a call recording or mandate reference are required before saving bank details." });
    return;
  }
  try {
    await prisma.$transaction(async (tx) => {
      const repair = await lockRepairForMutation(tx, id, req.feedbackAmbassador!.id, req.feedbackAmbassador?.role);
      if (repair.callOutcome !== "CONTACTED") {
        throw new RepairMutationError("Bank details may only be captured after a CONTACTED call outcome.", 409);
      }
      const k = getBankDetailsEncryptionKey();
      if (!k) throw new RepairMutationError("Bank-detail secure storage is not configured.", 503);
      await tx.$executeRawUnsafe(
        `INSERT INTO "secure_bank_details" ("repairId","bankName","accountLastFour","accountCiphertext","branchCodeCiphertext","accountType","authorizationReference","customerAuthorized")
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT ("repairId") DO UPDATE
           SET "bankName"=EXCLUDED."bankName","accountLastFour"=EXCLUDED."accountLastFour",
               "accountCiphertext"=EXCLUDED."accountCiphertext","branchCodeCiphertext"=EXCLUDED."branchCodeCiphertext",
               "accountType"=EXCLUDED."accountType","authorizationReference"=EXCLUDED."authorizationReference",
               "customerAuthorized"=EXCLUDED."customerAuthorized","updatedAt"=CURRENT_TIMESTAMP`,
        id,
        bankName,
        accountNumber.slice(-4),
        encryptBankValue(accountNumber, k),
        encryptBankValue(branchCode, k),
        accountType,
        authorizationReference,
        customerAuthorized,
      );
      await tx.$executeRawUnsafe(
        `UPDATE "bank_detail_repairs"
            SET "authorizationReference"=$2,"customerAuthorized"=true,"updatedAt"=CURRENT_TIMESTAMP
          WHERE "id"=$1 AND "status"='OPEN'`,
        id,
        authorizationReference,
      );
      await tx.$executeRawUnsafe(
        `INSERT INTO "bank_detail_repair_events" ("repairId","actorId","event","authorizationReference") VALUES ($1,$2,'BANK_DETAILS_SAVED',$3)`,
        id,
        req.feedbackAmbassador!.id,
        authorizationReference,
      );
    });
    res.json({ success: true, data: { repairId: id, authorizationReference, customerAuthorized, bankDetails: { bankName, accountLastFour: `••••${accountNumber.slice(-4)}`, accountType } } });
  } catch (error) {
    if (error instanceof RepairMutationError) { res.status(error.statusCode).json({ success: false, error: error.message }); return; }
    res.status(500).json({ success: false, error: "Bank details could not be saved." });
  }
});

router.post("/repairs/:id/resolve", async (req: FeedbackRequest, res: Response) => {
  const id = Number(req.params.id);
  if (!/^\d+$/.test(req.params.id) || !Number.isSafeInteger(id) || id < 1) { res.status(400).json({ success: false, error: "Invalid repair ID." }); return; }
  const reason = text(req.body?.reason, 1000);
  if (!reason) { res.status(400).json({ success: false, error: "A resolution reason is required." }); return; }
  try {
    await prisma.$transaction(async (tx) => {
      const repair = await lockRepairForMutation(tx, id, req.feedbackAmbassador!.id, req.feedbackAmbassador?.role, true, "submit");
      if (repair.callOutcome !== "CONTACTED") {
        throw new RepairMutationError("A CONTACTED call outcome is required before submitting this repair for QA.", 409);
      }
      if (repair.customerAuthorized !== true || !text(repair.authorizationReference, 255)) {
        throw new RepairMutationError("Customer authorization and its evidence reference are required before QA submission.", 409);
      }
      const details = await tx.$queryRawUnsafe<any[]>(`SELECT "id","accountCiphertext","branchCodeCiphertext","authorizationReference","customerAuthorized" FROM "secure_bank_details" WHERE "repairId"=$1 FOR UPDATE`, id);
      if (!details[0]) throw new RepairMutationError("Save valid bank details before resolving this repair.", 409);
      if (details[0].customerAuthorized !== true || details[0].authorizationReference !== repair.authorizationReference) {
        throw new RepairMutationError("Saved bank details are missing matching authorization evidence.", 409);
      }
      await tx.$executeRawUnsafe(
        `UPDATE "bank_detail_repairs"
            SET "status"='QA_PENDING',"submittedById"=$2,"submittedAt"=CURRENT_TIMESTAMP,
                "resolvedAt"=NULL,"resolvedById"=NULL,"qaReviewedById"=NULL,
                "qaReviewedAt"=NULL,"qaReason"=NULL,"updatedAt"=CURRENT_TIMESTAMP
          WHERE "id"=$1 AND "status"='OPEN'`,
        id,
        req.feedbackAmbassador!.id,
      );
      await tx.$executeRawUnsafe(
        `INSERT INTO "bank_detail_repair_events" ("repairId","actorId","event","reason","authorizationReference") VALUES ($1,$2,'SUBMITTED_FOR_QA',$3,$4)`,
        id,
        req.feedbackAmbassador!.id,
        reason,
        repair.authorizationReference,
      );
    });
    res.json({ success: true, data: { repairId: id, status: "QA_PENDING", submittedById: req.feedbackAmbassador!.id, submittedAt: new Date().toISOString(), notice: "Repair submitted for QA review; it is not exportable until approved." } });
  } catch (error) {
    if (error instanceof RepairMutationError) { res.status(error.statusCode).json({ success: false, error: error.message }); return; }
    res.status(500).json({ success: false, error: "Repair could not be submitted for QA." });
  }
});

router.post("/repairs/:id/qa", async (req: FeedbackRequest, res: Response) => {
  const id = Number(req.params.id);
  if (!/^\d+$/.test(req.params.id) || !Number.isSafeInteger(id) || id < 1) {
    res.status(400).json({ success: false, error: "Invalid repair ID." });
    return;
  }
  const decision = text(req.body?.decision, 20).toUpperCase();
  const reason = text(req.body?.reason, 1000);
  if (!["APPROVE", "RETURN"].includes(decision)) {
    res.status(400).json({ success: false, error: "Decision must be APPROVE or RETURN." });
    return;
  }
  if (decision === "RETURN" && !reason) {
    res.status(400).json({ success: false, error: "A reason is required when returning a repair." });
    return;
  }
  if (!isOperations(req.feedbackAmbassador?.role)) {
    res.status(403).json({ success: false, error: "Only admin or QA users can review bank repairs." });
    return;
  }
  try {
    await prisma.$transaction(async (tx) => {
      const repair = await lockRepairForMutation(tx, id, req.feedbackAmbassador!.id, req.feedbackAmbassador?.role, false, "review");
      if (repair.status !== "QA_PENDING") {
        throw new RepairMutationError("Only repairs submitted for QA can be reviewed.", 409);
      }
      const details = await tx.$queryRawUnsafe<any[]>(
        `SELECT "id","bankName","accountLastFour","accountCiphertext","branchCodeCiphertext","accountType","authorizationReference","customerAuthorized"
           FROM "secure_bank_details" WHERE "repairId"=$1 FOR UPDATE`,
        id,
      );
      if (decision === "APPROVE") {
        if (repair.callOutcome !== "CONTACTED" || repair.customerAuthorized !== true || !text(repair.authorizationReference, 255)) {
          throw new RepairMutationError("Approval requires a CONTACTED call and explicit authorization evidence.", 409);
        }
        if (!details[0] || details[0].customerAuthorized !== true || details[0].authorizationReference !== repair.authorizationReference) {
          throw new RepairMutationError("Approval requires saved bank details with matching authorization evidence.", 409);
        }
        const key = getBankDetailsEncryptionKey();
        if (!key) throw new RepairMutationError("Bank-detail secure storage is not configured.", 503);
        let accountNumber = "";
        let branchCode = "";
        try {
          accountNumber = decryptBankValue(details[0].accountCiphertext, key);
          branchCode = decryptBankValue(details[0].branchCodeCiphertext, key);
        } catch {
          throw new RepairMutationError("Saved bank details could not be verified.", 409);
        }
        if (!/^\d{6,20}$/.test(accountNumber) || !/^\d{6,10}$/.test(branchCode) || details[0].accountLastFour !== accountNumber.slice(-4)) {
          throw new RepairMutationError("Saved bank details failed validation.", 409);
        }
        await tx.$executeRawUnsafe(
          `UPDATE "bank_detail_repairs"
              SET "status"='READY_FOR_REEXPORT',"resolvedById"=$2,"resolvedAt"=CURRENT_TIMESTAMP,
                  "qaReviewedById"=$2,"qaReviewedAt"=CURRENT_TIMESTAMP,"qaReason"=$3,
                  "updatedAt"=CURRENT_TIMESTAMP
            WHERE "id"=$1 AND "status"='QA_PENDING'`,
          id,
          req.feedbackAmbassador!.id,
          reason || null,
        );
        // Corrected details use the debit-order/Netcash path only after QA
        // approval, never at submission time.
        await tx.$executeRawUnsafe(`UPDATE "sales" SET "collectionMethod"='DEBIT_ORDER',"updatedAt"=CURRENT_TIMESTAMP WHERE "id"=$1`, repair.saleId);
        await tx.$executeRawUnsafe(
          `INSERT INTO "sale_export_masters" ("saleId","readyForReexport") VALUES ($1,true)
           ON CONFLICT ("saleId") DO UPDATE SET "readyForReexport"=true,"updatedAt"=CURRENT_TIMESTAMP`,
          repair.saleId,
        );
        await tx.$executeRawUnsafe(
          `INSERT INTO "bank_detail_repair_events" ("repairId","actorId","event","reason","authorizationReference") VALUES ($1,$2,'QA_APPROVED',$3,$4)`,
          id,
          req.feedbackAmbassador!.id,
          reason || "Repair approved for corrected export",
          repair.authorizationReference,
        );
      } else {
        await tx.$executeRawUnsafe(
          `UPDATE "bank_detail_repairs"
              SET "status"='OPEN',"qaReviewedById"=$2,"qaReviewedAt"=CURRENT_TIMESTAMP,
                  "qaReason"=$3,"resolvedById"=NULL,"resolvedAt"=NULL,
                  "submittedById"=NULL,"submittedAt"=NULL,"updatedAt"=CURRENT_TIMESTAMP
            WHERE "id"=$1 AND "status"='QA_PENDING'`,
          id,
          req.feedbackAmbassador!.id,
          reason,
        );
        await tx.$executeRawUnsafe(
          `UPDATE "sale_export_masters" SET "readyForReexport"=false,"updatedAt"=CURRENT_TIMESTAMP WHERE "saleId"=$1`,
          repair.saleId,
        );
        await tx.$executeRawUnsafe(`INSERT INTO "bank_detail_repair_events" ("repairId","actorId","event","reason") VALUES ($1,$2,'QA_RETURNED',$3)`, id, req.feedbackAmbassador!.id, reason);
      }
    });
    res.json({
      success: true,
      data: {
        repairId: id,
        decision,
        status: decision === "APPROVE" ? "READY_FOR_REEXPORT" : "OPEN",
        qaReviewedById: req.feedbackAmbassador!.id,
        qaReviewedAt: new Date().toISOString(),
        qaReason: reason || null,
        ...(decision === "APPROVE" ? { collectionMethod: "DEBIT_ORDER", readyForReexport: true } : { readyForReexport: false }),
      },
    });
  } catch (error) {
    if (error instanceof RepairMutationError) { res.status(error.statusCode).json({ success: false, error: error.message }); return; }
    res.status(500).json({ success: false, error: "Repair QA review could not be saved." });
  }
});

export default router;