import express, { Router, Response } from "express";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { spawn } from "child_process";
import prisma from "../lib/prisma";
import { decryptBankValue, encryptBankValue, getBankDetailsEncryptionKey } from "../lib/bank-crypto";
import { authenticate, AuthRequest } from "../middleware/auth";
import { requireFreshAdmin } from "../services/require-fresh-admin";

const router = Router();
const MAX_WORKBOOK_BYTES = 25 * 1024 * 1024;
// Rows are inserted in batches of this size: 21 bound parameters each, so this
// stays far inside Postgres' 65,535-parameter ceiling while keeping a large
// register down to a few dozen round trips.
const ROW_INSERT_BATCH = 500;
// A full register is archived in one transaction so a failure can never leave a
// half-imported register behind. Prisma's 5s default expired partway through
// any sizeable workbook, so the budget is stated explicitly and generously —
// the advisory lock is keyed to the workbook hash, so a long commit only blocks
// a concurrent import of the very same file.
const TRANSACTION_MAX_WAIT_MS = 15_000;
const TRANSACTION_TIMEOUT_MS = 10 * 60_000;
const MAX_PARSER_OUTPUT_BYTES = 60 * 1024 * 1024;
const REGISTER_TYPES = ["LIFESAVER_24", "LEGAL"] as const;
type RegisterType = (typeof REGISTER_TYPES)[number];

type ParsedCell = {
  column: number;
  value: unknown;
  cachedValue: unknown;
  dataType: string;
  numberFormat: string;
  hasStyle: boolean;
  comment?: string | null;
  hyperlink?: { target?: string | null; location?: string | null; display?: string | null } | null;
};
type ParsedHeaderCell = Pick<ParsedCell, "column" | "value">;
type ParsedRow = {
  sourceSheet: string;
  sourceSheetState: string;
  sourceRowNumber: number;
  rowKind: "HEADER" | "DATA" | "NON_DATA";
  normalized: Record<string, string | null>;
  rawPayload: { headers: ParsedHeaderCell[]; cells: ParsedCell[] };
  validationFlags: string[];
};
type ParsedWorkbook = {
  rows: ParsedRow[];
  sheets: Array<{ name: string; state: string; headerRow: number | null; columns: number; retainedRows: number; dataRows: number }>;
};

const PYTHON_PARSER = String.raw`
import datetime, io, json, os, sys, zipfile
import msoffcrypto
import openpyxl

MAX_UNCOMPRESSED = 150 * 1024 * 1024
MAX_ROWS = 60000
MAX_CELLS = 3000000
KNOWN = {"SALESAGENT","PRODUCTTYPE","DEDUCTIONTYPE","PERSALNETCASHREFRENCENUMBER","PERSALNETCASHREFERENCENUMBER","PERSALNO","TITLE","INITIAL","SURNAME","FIRSTNAME","IDNUMBER","AGE","CELLNO","EMAIL","POSTALADDRESS","POSTALADDRESS1","POSTALADDRESS2","POSTALCODE","GRPREMIUM","PREMIUM","BASICPLUSPLAN","INCEPTIONDATE","GROUP"}
ALIASES = {
  "SALESAGENT": "salesAgent", "PRODUCTTYPE": "productType", "DEDUCTIONTYPE": "deductionType",
  "PERSALNETCASHREFRENCENUMBER": "persalNetcashRef", "PERSALNETCASHREFERENCENUMBER": "persalNetcashRef",
  "PERSALNO": "persalNumber", "TITLE": "title", "INITIAL": "initials", "INITIALS": "initials",
  "SURNAME": "surname", "FIRSTNAME": "firstName", "IDNUMBER": "idNumber", "CELLNO": "cellNo",
  "EMAIL": "email", "INCEPTIONDATE": "inceptionDateText", "GROUP": "groupName"
}
def norm(v):
  return "".join(c for c in str(v or "").upper() if c.isalnum())
def value(v):
  if isinstance(v, (datetime.datetime, datetime.date, datetime.time)):
    return {"kind": "datetime", "iso": v.isoformat()}
  if isinstance(v, (str, int, float, bool)) or v is None:
    return v
  return {"kind": type(v).__name__, "text": str(v)}
def text(v):
  if isinstance(v, dict): return str(v.get("iso") or v.get("text") or "")
  if v is None: return ""
  return str(v).strip()
def cell_payload(cell, cached):
  return {"column": cell.column, "value": value(cell.value), "cachedValue": value(cached.value),
          "dataType": cell.data_type, "numberFormat": cell.number_format or "General",
           "hasStyle": bool(cell.has_style), "comment": cell.comment.text if cell.comment else None,
           "hyperlink": ({"target": cell.hyperlink.target, "location": cell.hyperlink.location,
                          "display": cell.hyperlink.display} if cell.hyperlink else None)}
def meaningful(cell):
  return cell.value is not None or cell.has_style or cell.comment is not None or cell.hyperlink is not None

try:
  raw = sys.stdin.buffer.read()
  password = os.fdopen(3, "rb").read().decode("utf-8")
  office = msoffcrypto.OfficeFile(io.BytesIO(raw))
  if not office.is_encrypted():
    raise ValueError("Workbook is not password-encrypted.")
  office.load_key(password=password)
  decrypted = io.BytesIO()
  office.decrypt(decrypted, verify_integrity=True)
  contents = decrypted.getvalue()
  with zipfile.ZipFile(io.BytesIO(contents)) as archive:
    if sum(item.file_size for item in archive.infolist()) > MAX_UNCOMPRESSED:
      raise ValueError("Workbook expands beyond the safe import limit.")
  original = openpyxl.load_workbook(io.BytesIO(contents), read_only=False, data_only=False, keep_links=False)
  cached = openpyxl.load_workbook(io.BytesIO(contents), read_only=False, data_only=True, keep_links=False)
  output = {"rows": [], "sheets": []}
  all_cells = 0
  for ws in original.worksheets:
    cws = cached[ws.title]
    if ws.max_row > MAX_ROWS or ws.max_column > 500:
      raise ValueError("Workbook dimensions exceed the safe import limit.")
    header_row = None
    header_map = {}
    for r in range(1, min(ws.max_row, 25) + 1):
      candidates = [norm(ws.cell(r, c).value) for c in range(1, ws.max_column + 1)]
      if len([item for item in candidates if item in KNOWN]) >= 3:
        header_row = r
        for c, name in enumerate(candidates, 1):
          if name in ALIASES and name not in header_map: header_map[name] = c
        break
    retained = 0
    data_rows = 0
    # Header labels are repeated compactly for data-row detail display. The
    # complete typed/formatted header cells remain preserved in the HEADER row.
    headers = [{"column": c, "value": value(ws.cell(header_row, c).value)} for c in range(1, ws.max_column + 1)] if header_row else []
    for r in range(1, ws.max_row + 1):
      row_cells = [ws.cell(r, c) for c in range(1, ws.max_column + 1)]
      if not any(meaningful(cell) for cell in row_cells):
        continue
      all_cells += len(row_cells)
      if all_cells > MAX_CELLS: raise ValueError("Workbook contains too many cells for a safe import.")
      kind = "HEADER" if r == header_row else ("DATA" if header_row and r > header_row else "NON_DATA")
      normalized = {}
      if kind == "DATA":
        for header, column in header_map.items():
          normalized[ALIASES[header]] = text(ws.cell(r, column).value) or None
        data_rows += 1
      output["rows"].append({"sourceSheet": ws.title, "sourceSheetState": ws.sheet_state,
        "sourceRowNumber": r, "rowKind": kind, "normalized": normalized, "validationFlags": [],
        "rawPayload": {"headers": headers, "cells": [cell_payload(cell, cws.cell(r, cell.column)) for cell in row_cells]}})
      retained += 1
      if len(output["rows"]) > MAX_ROWS: raise ValueError("Workbook contains too many retained rows.")
    output["sheets"].append({"name": ws.title, "state": ws.sheet_state, "headerRow": header_row,
      "columns": ws.max_column, "retainedRows": retained, "dataRows": data_rows})
  encoded = json.dumps(output, separators=(",", ":"), ensure_ascii=False)
  if len(encoded.encode("utf-8")) > 55 * 1024 * 1024: raise ValueError("Workbook content exceeds the safe import limit.")
  sys.stdout.write(encoded)
except Exception as exc:
  sys.stderr.write(str(exc)[:500])
  sys.exit(2)
`;

function cleanText(value: unknown, max = 255): string {
  return typeof value === "string" ? value.trim().replace(/[\u0000-\u001f]/g, "").slice(0, max) : "";
}

type HistoricalRegisterColumnFilters = {
  archive?: string;
  person?: string;
  productAgent?: string;
  reference?: string;
  warnings?: "" | "with" | "without";
};

export function parseHistoricalRegisterWarnings(value: unknown): HistoricalRegisterColumnFilters["warnings"] | null {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") return null;
  const cleaned = cleanText(value, 20);
  return cleaned === "" || cleaned === "with" || cleaned === "without" ? cleaned : null;
}

function literalSubstring(value: string): string {
  return `%${value.replace(/[\\%_]/g, "\\$&")}%`;
}

/**
 * Builds only fixed, allowlisted SQL expressions. User input is returned
 * separately as bound values, including values that contain SQL or LIKE
 * metacharacters.
 */
export function buildHistoricalRegisterColumnFilters(
  filters: HistoricalRegisterColumnFilters,
  parameterOffset = 0,
): { conditions: string[]; params: string[] } {
  const conditions: string[] = [];
  const params: string[] = [];
  const addSubstring = (value: string | undefined, columns: readonly string[]) => {
    const cleaned = cleanText(value, 255);
    if (!cleaned) return;
    params.push(literalSubstring(cleaned));
    const placeholder = `$${parameterOffset + params.length}`;
    conditions.push(`(${columns.map((column) => `${column} ILIKE ${placeholder} ESCAPE '\\'`).join(" OR ")})`);
  };

  addSubstring(filters.archive, [
    `i."sourceName"`,
    `r."sourceSheet"`,
    `r."sourceSheetState"`,
    `r."rowKind"`,
    `r."sourceRowNumber"::text`,
    `(CASE i."registerType" WHEN 'LIFESAVER_24' THEN 'LifeSaver 24' WHEN 'LEGAL' THEN 'Legal' ELSE i."registerType" END)`,
  ]);
  addSubstring(filters.person, [
    `r."firstName"`,
    `r."surname"`,
    `concat_ws(' ', r."firstName", r."surname")`,
    `r."idNumber"`,
  ]);
  // Search both the immutable source value and the separately verified
  // correction. Keeping the source column preserves audit-oriented searches.
  addSubstring(filters.productAgent, [`r."productType"`, `r."salesAgent"`, `c."salesAgent"`]);
  addSubstring(filters.reference, [`r."persalNetcashRef"`, `r."persalNumber"`]);

  if (filters.warnings === "with") {
    conditions.push(`jsonb_array_length(COALESCE(r."validationFlags", '[]'::jsonb)) > 0`);
  } else if (filters.warnings === "without") {
    conditions.push(`jsonb_array_length(COALESCE(r."validationFlags", '[]'::jsonb)) = 0`);
  }
  return { conditions, params };
}

function decodeFilename(value: unknown): string {
  try {
    return cleanText(decodeURIComponent(cleanText(value, 1024)), 255) || "master-register.xlsx";
  } catch {
    return "master-register.xlsx";
  }
}

function parsedValueText(value: unknown): string {
  if (value && typeof value === "object" && "iso" in value) return cleanText((value as { iso?: string }).iso, 100);
  return cleanText(value, 255);
}

export function applyValidationFlags(workbook: ParsedWorkbook): ParsedWorkbook {
  const identifiers = new Map<string, ParsedRow[]>();
  for (const row of workbook.rows) {
    if (row.rowKind !== "DATA") continue;
    const id = cleanText(row.normalized.idNumber, 100).replace(/\s/g, "");
    if (!cleanText(row.normalized.salesAgent)) row.validationFlags.push("MISSING_SALES_AGENT");
    if (id && !/^\d{13}$/.test(id)) row.validationFlags.push("MALFORMED_ID_NUMBER");
    if (id) identifiers.set(id, [...(identifiers.get(id) ?? []), row]);
    for (const [key, value] of Object.entries(row.normalized)) {
      if (value !== null) row.normalized[key] = parsedValueText(value);
    }
  }
  for (const [id, rows] of identifiers) {
    if (rows.length > 1) rows.forEach((row) => row.validationFlags.push(`DUPLICATE_ID_NUMBER:${id}`));
  }
  return workbook;
}

function pythonInvocation(): { command: string; args: string[] } {
  const executable = process.env.MASTER_REGISTER_PYTHON
    || path.resolve(__dirname, "..", "..", "..", ".venv", "bin", "python");
  if (process.env.MASTER_REGISTER_PYTHON || fs.existsSync(executable)) {
    return { command: executable, args: ["-c", PYTHON_PARSER] };
  }
  return { command: "uv", args: ["run", "--no-sync", "python", "-c", PYTHON_PARSER] };
}

export async function parseEncryptedWorkbook(content: Buffer, password: string): Promise<ParsedWorkbook> {
  if (!content.length || content.length > MAX_WORKBOOK_BYTES) throw new Error("Workbook exceeds the 25 MB import limit.");
  if (!password || password.length > 512) throw new Error("A valid workbook password is required.");
  const invocation = pythonInvocation();
  return new Promise((resolve, reject) => {
    const child = spawn(invocation.command, invocation.args, { stdio: ["pipe", "pipe", "pipe", "pipe"] });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let bytes = 0;
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("Workbook parsing exceeded the 180 second safety limit."));
    }, 180_000);
    child.stdout.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > MAX_PARSER_OUTPUT_BYTES) child.kill("SIGKILL");
      else stdout.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.on("error", () => {
      clearTimeout(timeout);
      reject(new Error("The secure workbook parser is unavailable. Ensure the build ran uv sync --frozen."));
    });
    child.on("close", (code) => {
      clearTimeout(timeout);
      if (bytes > MAX_PARSER_OUTPUT_BYTES) return reject(new Error("Workbook content exceeds the safe import limit."));
      if (code !== 0) {
        const message = Buffer.concat(stderr).toString("utf8");
        return reject(new Error(/password|decrypt|encrypted/i.test(message) ? "The workbook password is incorrect or the file is not a supported encrypted XLSX." : "The workbook could not be parsed safely."));
      }
      try {
        resolve(applyValidationFlags(JSON.parse(Buffer.concat(stdout).toString("utf8")) as ParsedWorkbook));
      } catch {
        reject(new Error("The workbook parser returned an invalid result."));
      }
    });
    child.stdin.end(content);
    (child.stdio[3] as NodeJS.WritableStream).end(Buffer.from(password, "utf8"));
  });
}

function requestPassword(req: AuthRequest): string {
  const encoded = req.get("x-master-register-password-b64") || "";
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(encoded) || encoded.length > 2048) return "";
  try { return Buffer.from(encoded, "base64").toString("utf8"); } catch { return ""; }
}

function requestRegisterType(req: AuthRequest): RegisterType | null {
  const value = cleanText(req.get("x-master-register-type"), 40).toUpperCase();
  return REGISTER_TYPES.includes(value as RegisterType) ? value as RegisterType : null;
}

function previewData(workbook: ParsedWorkbook, contentHash: string, registerType: RegisterType) {
  const dataRows = workbook.rows.filter((row) => row.rowKind === "DATA");
  const warnings = workbook.rows.flatMap((row) => row.validationFlags.map((flag) => ({ sheet: row.sourceSheet, row: row.sourceRowNumber, flag })));
  return {
    registerType, contentHash, retainedRows: workbook.rows.length, dataRows: dataRows.length,
    warningCount: warnings.length, warnings: warnings.slice(0, 100), warningsTruncated: warnings.length > 100,
    sheets: workbook.sheets, notice: "All retained rows, including duplicates and incomplete records, will be preserved exactly as a historical register. This will not create or activate sales, policies, collections, or earnings.",
  };
}

function createPreviewToken(contentHash: string, registerType: RegisterType, adminId: number): string {
  const payload = Buffer.from(JSON.stringify({ contentHash, registerType, adminId, expiresAt: Date.now() + 10 * 60_000 })).toString("base64url");
  const key = getBankDetailsEncryptionKey();
  if (!key) throw new Error("Historical-register encrypted storage is not configured.");
  const signature = crypto.createHmac("sha256", key).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

function verifyPreviewToken(token: string | undefined, contentHash: string, registerType: RegisterType, adminId: number): boolean {
  if (!token || token.length > 2048) return false;
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra) return false;
  const key = getBankDetailsEncryptionKey();
  if (!key) return false;
  const expected = crypto.createHmac("sha256", key).update(payload).digest("base64url");
  if (signature.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return false;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return data.contentHash === contentHash && data.registerType === registerType && data.adminId === adminId
      && Number.isSafeInteger(data.expiresAt) && data.expiresAt >= Date.now();
  } catch {
    return false;
  }
}

async function parseRequest(req: AuthRequest): Promise<{ content: Buffer; password: string; registerType: RegisterType; sourceName: string; hash: string; workbook: ParsedWorkbook }> {
  const content = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const password = requestPassword(req);
  const registerType = requestRegisterType(req);
  if (!registerType) throw new Error("Choose LifeSaver 24 or Legal for this historical register.");
  if (!password) throw new Error("A workbook password is required.");
  if (!content.length) throw new Error("Choose a password-encrypted XLSX file.");
  const sourceName = decodeFilename(req.get("x-master-register-filename"));
  const hash = crypto.createHash("sha256").update(content).digest("hex");
  const workbook = await parseEncryptedWorkbook(content, password);
  return { content, password, registerType, sourceName, hash, workbook };
}

router.use(authenticate);
// Reject stale/deactivated/non-admin roles before accepting a potentially large
// encrypted upload. Handlers verify again immediately before sensitive reads or
// writes so a role change during a request cannot grant access.
router.use(async (req: AuthRequest, res: Response, next) => {
  try {
    if (!(await requireFreshAdmin(req, res))) return;
    next();
  } catch {
    res.status(503).json({ success: false, error: "Unable to verify your account." });
  }
});

// Scoped raw parsing leaves the rest of the API's small JSON body limit intact.
const xlsxBody = express.raw({
  type: ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "application/octet-stream"],
  limit: MAX_WORKBOOK_BYTES,
});

router.post("/preview", xlsxBody, async (req: AuthRequest, res: Response) => {
  try {
    const adminId = await requireFreshAdmin(req, res);
    if (!adminId) return;
    if (Number(req.get("content-length") || 0) > MAX_WORKBOOK_BYTES) {
      res.status(413).json({ success: false, error: "Workbook exceeds the 25 MB import limit." });
      return;
    }
    // Verify secure at-rest storage before parsing a sensitive customer register.
    if (!getBankDetailsEncryptionKey()) {
      res.status(503).json({ success: false, error: "Historical-register encrypted storage is not configured." });
      return;
    }
    const parsed = await parseRequest(req);
    res.json({ success: true, data: { ...previewData(parsed.workbook, parsed.hash, parsed.registerType), previewToken: createPreviewToken(parsed.hash, parsed.registerType, adminId) } });
  } catch (error) {
    res.status(400).json({ success: false, error: error instanceof Error ? error.message : "The workbook could not be previewed." });
  }
});

router.post("/commit", xlsxBody, async (req: AuthRequest, res: Response) => {
  try {
    const adminId = await requireFreshAdmin(req, res);
    if (!adminId) return;
    if (req.get("x-master-register-confirmation") !== "PRESERVE_ALL_ROWS") {
      res.status(400).json({ success: false, error: "Explicit confirmation to preserve all historical rows is required." });
      return;
    }
    const key = getBankDetailsEncryptionKey();
    if (!key) {
      res.status(503).json({ success: false, error: "Historical-register encrypted storage is not configured." });
      return;
    }
    const parsed = await parseRequest(req);
    if (!verifyPreviewToken(req.get("x-master-register-preview-token"), parsed.hash, parsed.registerType, adminId)) {
      res.status(400).json({ success: false, error: "Preview this exact workbook again before confirming the import." });
      return;
    }
    const result = await prisma.$transaction(async (tx) => {
      // Serialize commits for the same exact workbook. Unlike a check-then-
      // insert alone, this gives concurrent confirmation clicks the same
      // idempotent result without ever inserting a second archive.
      await tx.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, parsed.hash);
      const existing = await tx.$queryRawUnsafe<any[]>(
        `SELECT "id","registerType","retainedRows","dataRows","committedAt" FROM "historical_register_imports" WHERE "contentHash"=$1 FOR UPDATE`,
        parsed.hash,
      );
      if (existing[0]) {
        if (existing[0].registerType !== parsed.registerType) return { conflict: true };
        return { ...existing[0], duplicate: true };
      }
      const preview = previewData(parsed.workbook, parsed.hash, parsed.registerType);
      const created = await tx.$queryRawUnsafe<any[]>(
        `INSERT INTO "historical_register_imports" ("registerType","contentHash","sourceName","sheetSummary","retainedRows","dataRows","warningCount","importedBy")
         VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8) RETURNING "id","committedAt"`,
        parsed.registerType, parsed.hash, parsed.sourceName, JSON.stringify(parsed.workbook.sheets),
        preview.retainedRows, preview.dataRows, preview.warningCount, adminId,
      );
      const importId = Number(created[0].id);
      for (let start = 0; start < parsed.workbook.rows.length; start += ROW_INSERT_BATCH) {
        const batch = parsed.workbook.rows.slice(start, start + ROW_INSERT_BATCH);
        const values: unknown[] = [];
        const parts = batch.map((row, index) => {
          const base = index * 21;
          values.push(
            importId, row.sourceSheet, row.sourceSheetState, row.sourceRowNumber, row.rowKind,
            encryptBankValue(JSON.stringify(row.rawPayload), key), JSON.stringify(row.validationFlags),
            row.normalized.salesAgent ?? null, row.normalized.productType ?? null, row.normalized.deductionType ?? null,
            row.normalized.persalNetcashRef ?? null, row.normalized.persalNumber ?? null, row.normalized.title ?? null,
            row.normalized.initials ?? null, row.normalized.surname ?? null, row.normalized.firstName ?? null,
            row.normalized.idNumber ?? null, row.normalized.cellNo ?? null, row.normalized.email ?? null,
            row.normalized.inceptionDateText ?? null, row.normalized.groupName ?? null,
          );
          const placeholders = Array.from({ length: 21 }, (_, i) => `$${base + i + 1}`);
          placeholders[6] += "::jsonb";
          return `(${placeholders.join(",")})`;
        });
        await tx.$executeRawUnsafe(
          `INSERT INTO "historical_register_rows"
           ("importId","sourceSheet","sourceSheetState","sourceRowNumber","rowKind","rawPayloadCiphertext","validationFlags",
            "salesAgent","productType","deductionType","persalNetcashRef","persalNumber","title","initials","surname","firstName",
            "idNumber","cellNo","email","inceptionDateText","groupName")
           VALUES ${parts.join(",")}`,
          ...values,
        );
      }
      await tx.auditLog.create({
        data: { userId: String(adminId), action: "HISTORICAL_REGISTER_IMPORT", entity: "HistoricalRegisterImport",
          entityId: String(importId), details: { registerType: parsed.registerType, contentHash: parsed.hash, retainedRows: preview.retainedRows, dataRows: preview.dataRows, warningCount: preview.warningCount },
          ipAddress: req.ip ?? null },
      });
      return { id: importId, retainedRows: preview.retainedRows, dataRows: preview.dataRows, warningCount: preview.warningCount, committedAt: created[0].committedAt, duplicate: false };
    }, { maxWait: TRANSACTION_MAX_WAIT_MS, timeout: TRANSACTION_TIMEOUT_MS });
    if (result.conflict) {
      res.status(409).json({ success: false, error: "This exact workbook is already archived under a different historical register type." });
      return;
    }
    res.status(result.duplicate ? 200 : 201).json({ success: true, data: result });
  } catch {
    // Do not serialize parser/database errors: they can contain workbook content.
    res.status(400).json({ success: false, error: "The historical register could not be committed; no rows were saved." });
  }
});

router.get("/imports", async (req: AuthRequest, res: Response) => {
  try {
    if (!(await requireFreshAdmin(req, res))) return;
    const imports = await prisma.$queryRawUnsafe<any[]>(
      `SELECT "id","registerType","contentHash","sourceName","sheetSummary","retainedRows","dataRows","warningCount","committedAt"
       FROM "historical_register_imports" ORDER BY "committedAt" DESC LIMIT 100`,
    );
    res.json({ success: true, data: { imports } });
  } catch {
    res.status(500).json({ success: false, error: "Historical register history could not be loaded." });
  }
});

router.get("/rows", async (req: AuthRequest, res: Response) => {
  try {
    if (!(await requireFreshAdmin(req, res))) return;
    const requestedPage = String(req.query.page || "");
    const requestedLimit = String(req.query.limit || "");
    if ((requestedPage && (!/^\d+$/.test(requestedPage) || !Number.isSafeInteger(Number(requestedPage)) || Number(requestedPage) < 1))
      || (requestedLimit && (!/^\d+$/.test(requestedLimit) || !Number.isSafeInteger(Number(requestedLimit)) || Number(requestedLimit) < 1))) {
      res.status(400).json({ success: false, error: "page and limit must be positive integers." });
      return;
    }
    const page = requestedPage ? Number(requestedPage) : 1;
    const limit = requestedLimit ? Math.min(100, Number(requestedLimit)) : 25;
    const offset = (page - 1) * limit;
    if (!Number.isSafeInteger(offset)) {
      res.status(400).json({ success: false, error: "page is too large." });
      return;
    }
    const search = cleanText(req.query.search, 100);
    const registerType = cleanText(req.query.registerType, 40).toUpperCase();
    const sheet = cleanText(req.query.sheet, 255);
    const warnings = parseHistoricalRegisterWarnings(req.query.warnings);
    if (warnings === null) {
      res.status(400).json({ success: false, error: "warnings must be 'with', 'without', or empty." });
      return;
    }
    const conditions: string[] = [];
    const params: unknown[] = [];
    const add = (sql: string, value: unknown) => { params.push(value); conditions.push(sql.replace("?", `$${params.length}`)); };
    if (search) {
      params.push(`%${search}%`);
      const p = `$${params.length}`;
      conditions.push(`(r."idNumber" ILIKE ${p} OR r."surname" ILIKE ${p} OR r."firstName" ILIKE ${p} OR r."persalNumber" ILIKE ${p} OR r."persalNetcashRef" ILIKE ${p} OR r."cellNo" ILIKE ${p} OR r."email" ILIKE ${p} OR r."salesAgent" ILIKE ${p} OR c."salesAgent" ILIKE ${p} OR r."productType" ILIKE ${p} OR r."deductionType" ILIKE ${p} OR r."groupName" ILIKE ${p})`);
    }
    if (REGISTER_TYPES.includes(registerType as RegisterType)) add(`i."registerType"=?`, registerType);
    if (sheet) add(`r."sourceSheet"=?`, sheet);
    const columnFilters = buildHistoricalRegisterColumnFilters({
      archive: cleanText(req.query.archive, 255),
      person: cleanText(req.query.person, 255),
      productAgent: cleanText(req.query.productAgent, 255),
      reference: cleanText(req.query.reference, 255),
      warnings,
    }, params.length);
    conditions.push(...columnFilters.conditions);
    params.push(...columnFilters.params);
    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    const count = await prisma.$queryRawUnsafe<any[]>(
      `SELECT COUNT(*)::int AS total FROM "historical_register_rows" r
       JOIN "historical_register_imports" i ON i."id"=r."importId"
       LEFT JOIN "historical_register_corrections" c ON c."sourceRowId"=r."id"
       ${where}`, ...params,
    );
    const records = await prisma.$queryRawUnsafe<any[]>(
      `SELECT r."id",r."sourceSheet",r."sourceSheetState",r."sourceRowNumber",r."rowKind",r."validationFlags",
        r."salesAgent",r."productType",r."deductionType",r."persalNetcashRef",r."persalNumber",r."surname",r."firstName",r."idNumber",r."cellNo",r."email",r."inceptionDateText",r."groupName",
        i."id" AS "importId",i."registerType",i."sourceName",i."committedAt",
         CASE WHEN c."id" IS NULL THEN NULL ELSE jsonb_build_object(
           'salesAgent',c."salesAgent",'identityType',c."identityType",
           'confirmedStatus',c."confirmedStatus",'note',c."note",'verifiedAt',c."verifiedAt"
         ) END AS "verifiedCorrection"
         FROM "historical_register_rows" r JOIN "historical_register_imports" i ON i."id"=r."importId"
         LEFT JOIN "historical_register_corrections" c ON c."sourceRowId"=r."id"
       ${where} ORDER BY i."committedAt" DESC,r."sourceSheet",r."sourceRowNumber" LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      ...params, limit, offset,
    );
    const total = Number(count[0]?.total || 0);
    res.json({ success: true, data: { records, pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) } } });
  } catch {
    res.status(500).json({ success: false, error: "Historical register rows could not be loaded." });
  }
});

router.get("/rows/:id", async (req: AuthRequest, res: Response) => {
  try {
    if (!(await requireFreshAdmin(req, res))) return;
    const id = Number(req.params.id);
    if (!/^\d+$/.test(req.params.id) || !Number.isSafeInteger(id) || id < 1) {
      res.status(400).json({ success: false, error: "Invalid historical register row." });
      return;
    }
    const rows = await prisma.$queryRawUnsafe<any[]>(
      `SELECT r.*,i."registerType",i."sourceName",i."committedAt",
         CASE WHEN c."id" IS NULL THEN NULL ELSE jsonb_build_object(
           'salesAgent',c."salesAgent",'identityType',c."identityType",
           'confirmedStatus',c."confirmedStatus",'note',c."note",'verifiedAt',c."verifiedAt"
         ) END AS "verifiedCorrection"
       FROM "historical_register_rows" r
       JOIN "historical_register_imports" i ON i."id"=r."importId"
       LEFT JOIN "historical_register_corrections" c ON c."sourceRowId"=r."id"
       WHERE r."id"=$1`, id,
    );
    if (!rows[0]) { res.status(404).json({ success: false, error: "Historical register row not found." }); return; }
    const key = getBankDetailsEncryptionKey();
    if (!key) { res.status(503).json({ success: false, error: "Historical-register encrypted storage is not configured." }); return; }
    let rawPayload: unknown;
    try { rawPayload = JSON.parse(decryptBankValue(rows[0].rawPayloadCiphertext, key)); } catch {
      res.status(409).json({ success: false, error: "This historical row cannot be decrypted with the configured key." }); return;
    }
    const row = rows[0];
    const clientCandidate = row.idNumber
      ? await prisma.client.findUnique({ where: { idNumber: row.idNumber }, select: { id: true, firstName: true, lastName: true, idNumber: true } })
      : null;
    res.json({ success: true, data: { ...row, rawPayload, clientCandidate,
      linkageNotice: "This is a historical register record. Candidate links are read-only exact identifier matches; importing never creates or changes clients, policies, sales, collections, commissions, or attribution." } });
  } catch {
    res.status(500).json({ success: false, error: "Historical register detail could not be loaded." });
  }
});

export default router;