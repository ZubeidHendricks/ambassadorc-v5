/**
 * Midnight export engine
 * ----------------------
 * Replicates the FoxPro "loaded for export @ midnight" step: QA-passed sales
 * are batched into export files — Persal sales → Q-Link, debit-order sales →
 * Netcash/SagePay — and advanced to the "exported / awaiting outcome" state.
 *
 * It CREATES the batch records + file content (FoxPro "Create Files Only");
 * actual transmission to Q-Link / SagePay stays a separate, explicit step.
 */
import prisma from "../lib/prisma";
import crypto from "crypto";
import {
  decryptBankValue,
  encryptExportContent,
  getBankDetailsEncryptionKey,
} from "../lib/bank-crypto";

export interface ExportGroupResult {
  channel: "QLINK" | "NETCASH";
  collectionMethod: "PERSAL" | "DEBIT_ORDER";
  count: number;
  fileExportId?: number;
  fileName: string;
  qlinkBatchId?: string;
  csv: string;
}

export interface MidnightExportResult {
  ranAt: string;
  totalExported: number;
  groups: ExportGroupResult[];
  message: string;
}

function ymd(d = new Date()): string {
  return d.toISOString().slice(0, 10).replace(/-/g, "");
}

function csvCell(v: unknown): string {
  const s = v == null ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

type ExportSale = Awaited<ReturnType<typeof prisma.sale.findMany>>[number] & {
  client: { firstName: string; lastName: string; idNumber: string; cellphone: string };
  product: { name: string };
};

type EncryptedBankDetail = {
  repairId: number;
  saleId: number;
  bankName: string;
  accountCiphertext: string;
  branchCodeCiphertext: string;
  accountType: string;
};

type DecryptedBankDetail = {
  bankName: string;
  accountNumber: string;
  branchCode: string;
  accountType: string;
};

function bankDetailsForExport(rows: EncryptedBankDetail[], key: Buffer | null): Map<number, DecryptedBankDetail> {
  if (rows.length === 0) return new Map();
  if (!key) throw new Error("Bank-detail secure storage is not configured for re-export.");

  const details = new Map<number, DecryptedBankDetail>();
  for (const row of rows) {
    // The most recently updated READY repair wins if old repair rows remain.
    if (details.has(Number(row.saleId))) continue;
    const accountNumber = decryptBankValue(row.accountCiphertext, key);
    const branchCode = decryptBankValue(row.branchCodeCiphertext, key);
    if (!/^\d{6,20}$/.test(accountNumber) || !/^\d{6,10}$/.test(branchCode)) {
      throw new Error(`Stored bank details for sale ${row.saleId} failed validation.`);
    }
    details.set(Number(row.saleId), {
      bankName: row.bankName,
      accountNumber,
      branchCode,
      accountType: row.accountType,
    });
  }
  return details;
}

/**
 * Build the export batches for all QA-passed sales not yet exported.
 * Idempotent: a sale is only picked up while not marked exported, unless a
 * resolved bank-details repair explicitly marks its master record for reexport.
 */
export async function buildMidnightExport(): Promise<MidnightExportResult> {
  // Every retained CSV is encrypted at rest, including files without bank
  // repairs. Fail before opening a transaction so a missing key cannot leave
  // behind metadata, content, batches, or export markers.
  const exportEncryptionKey = getBankDetailsEncryptionKey();
  if (!exportEncryptionKey) {
    throw new Error("Export content encryption is not configured.");
  }

  const groups = await prisma.$transaction(async (tx) => {
    /*
     * Lock the candidate Sale rows before loading their data. SKIP LOCKED is
     * deliberate: a scheduler run and a manual run may overlap, but the
     * second run must return no rows rather than create a duplicate file.
     * All following writes happen in this same transaction.
     */
    const locked = await tx.$queryRawUnsafe<Array<{ id: number }>>(
      `SELECT s."id"::integer AS "id"
         FROM "sales" s
        WHERE s."status"='QA_APPROVED'
          AND EXISTS (
            SELECT 1 FROM "quality_checks" q
             WHERE q."saleId"=s."id" AND q."status"='PASSED'
          )
           AND (
             (
               NOT EXISTS (
                 SELECT 1 FROM "sale_export_masters" m
                  WHERE m."saleId"=s."id" AND m."readyForReexport"=true
               )
               AND NOT EXISTS (
                 SELECT 1 FROM "bank_detail_repairs" r
                  WHERE r."saleId"=s."id"
                    AND r."status" IN ('OPEN','QA_PENDING','READY_FOR_REEXPORT','REEXPORTED')
               )
               AND (s."foxStatus" IS NULL OR s."foxStatus" NOT IN ('u','t1'))
             )
             OR EXISTS (
               SELECT 1
                 FROM "sale_export_masters" m
                WHERE m."saleId"=s."id"
                  AND m."readyForReexport"=true
                  AND EXISTS (
                    SELECT 1
                      FROM (
                        SELECT r."status",r."qaReviewedById",r."qaReviewedAt"
                          FROM "bank_detail_repairs" r
                         WHERE r."saleId"=s."id"
                         ORDER BY r."updatedAt" DESC,r."id" DESC
                         LIMIT 1
                      ) latest
                     WHERE latest."status"='READY_FOR_REEXPORT'
                       AND latest."qaReviewedById" IS NOT NULL
                       AND latest."qaReviewedAt" IS NOT NULL
                  )
             )
           )
        ORDER BY s."id"
        FOR UPDATE OF s SKIP LOCKED`,
    );
    const saleIds = locked.map((row) => Number(row.id)).filter((id) => Number.isInteger(id) && id > 0);
    if (saleIds.length === 0) return [] as ExportGroupResult[];

    // Feedback and repair resolution lock the master row. Lock it here too,
    // so a result cannot be changed halfway through a corrected re-export.
    await tx.$queryRawUnsafe(
      `SELECT "saleId"
         FROM "sale_export_masters"
        WHERE "saleId"=ANY($1::int[])
        FOR UPDATE`,
      saleIds,
    );

    const ready = (await tx.sale.findMany({
      where: {
        id: { in: saleIds },
        status: "QA_APPROVED",
        qualityChecks: { some: { status: "PASSED" } },
        OR: [
          { foxStatus: null },
          { foxStatus: { notIn: ["u", "t1"] } },
          { exportMaster: { readyForReexport: true } },
        ],
      },
      include: {
        client: { select: { firstName: true, lastName: true, idNumber: true, cellphone: true } },
        product: { select: { name: true } },
      },
    })) as ExportSale[];

    // Only a master explicitly marked for re-export may contribute decrypted
    // bank data. Ordinary first exports never read or expose account numbers.
    const reexportMasters = await tx.$queryRawUnsafe<Array<{ saleId: number }>>(
      `SELECT m."saleId"
         FROM "sale_export_masters" m
        WHERE m."saleId"=ANY($1::int[])
          AND m."readyForReexport"=true
          AND EXISTS (
            SELECT 1
              FROM (
                SELECT r."status",r."qaReviewedById",r."qaReviewedAt"
                  FROM "bank_detail_repairs" r
                 WHERE r."saleId"=m."saleId"
                 ORDER BY r."updatedAt" DESC,r."id" DESC
                 LIMIT 1
              ) latest
             WHERE latest."status"='READY_FOR_REEXPORT'
               AND latest."qaReviewedById" IS NOT NULL
               AND latest."qaReviewedAt" IS NOT NULL
          )`,
      saleIds,
    );
    const reexportIds = reexportMasters.map((row) => Number(row.saleId));
    const encryptedDetails = reexportIds.length
      ? await tx.$queryRawUnsafe<EncryptedBankDetail[]>(
          `SELECT r."id" AS "repairId",r."saleId",b."bankName",b."accountCiphertext",b."branchCodeCiphertext",b."accountType"
             FROM "bank_detail_repairs" r
             JOIN "secure_bank_details" b ON b."repairId"=r."id"
            WHERE r."saleId"=ANY($1::int[]) AND r."status"='READY_FOR_REEXPORT'
              AND r."qaReviewedById" IS NOT NULL AND r."qaReviewedAt" IS NOT NULL
              AND NOT EXISTS (
                SELECT 1 FROM "bank_detail_repairs" newer
                 WHERE newer."saleId"=r."saleId"
                   AND (newer."updatedAt",newer."id") > (r."updatedAt",r."id")
              )
            ORDER BY r."saleId",r."updatedAt" DESC
            FOR UPDATE OF r,b`,
          reexportIds,
        )
      : [];
    const bankDetails = bankDetailsForExport(encryptedDetails, exportEncryptionKey);
    for (const saleId of reexportIds) {
      if (!bankDetails.has(saleId)) {
        throw new Error(`Sale ${saleId} is marked ready for re-export but has no ready encrypted bank details.`);
      }
    }

    const buckets: Record<"PERSAL" | "DEBIT_ORDER", ExportSale[]> = { PERSAL: [], DEBIT_ORDER: [] };
    for (const sale of ready) {
      const method = sale.collectionMethod === "PERSAL" ? "PERSAL" : "DEBIT_ORDER";
      buckets[method].push(sale);
    }

    const builtGroups: ExportGroupResult[] = [];
    for (const method of ["PERSAL", "DEBIT_ORDER"] as const) {
      const rows = buckets[method];
      if (rows.length === 0) continue;

      const channel = method === "PERSAL" ? "QLINK" : "NETCASH";
      const header =
        method === "PERSAL"
          ? ["SaleId", "IDNumber", "Name", "Surname", "Product", "Premium", "PersalNumber", "Department", "FirstDebitDate"]
          : [
              "SaleId",
              "IDNumber",
              "Name",
              "Surname",
              "Product",
              "Premium",
              "Cellphone",
              "FirstDebitDate",
              "BankName",
              "AccountNumber",
              "BranchCode",
              "AccountType",
            ];
      const lines = [header.join(",")];
      for (const sale of rows) {
        const base = [
          sale.id,
          sale.client.idNumber,
          sale.client.firstName,
          sale.client.lastName,
          sale.product.name,
          Number(sale.premiumAmount ?? 0),
        ];
        const extra =
          method === "PERSAL"
            ? [sale.persalNumber ?? "", sale.department ?? "", sale.firstDebitDate ? sale.firstDebitDate.toISOString().slice(0, 10) : ""]
            : [
                sale.client.cellphone,
                sale.firstDebitDate ? sale.firstDebitDate.toISOString().slice(0, 10) : "",
                ...(() => {
                  const detail = bankDetails.get(sale.id);
                  return detail ? [detail.bankName, detail.accountNumber, detail.branchCode, detail.accountType] : ["", "", "", ""];
                })(),
              ];
        lines.push([...base, ...extra].map(csvCell).join(","));
      }
      const csv = lines.join("\n");
      const fileName = `${channel}_EXPORT_${ymd()}_${Date.now()}_${crypto.randomBytes(4).toString("hex")}.csv`;
      const contentForStorage = encryptExportContent(csv, exportEncryptionKey);

      /*
       * File metadata, private content, provider batch, sale marker, and
       * repair state are all written before this transaction commits. Any
       * failure rolls back the complete group (and the other group). Every
       * CSV is encrypted before it reaches the private content table;
       * the plaintext is retained only for this transaction's provider
       * payload and returned in the in-memory result.
       */
      const fileExport = await tx.fileExport.create({
        data: {
          fileName,
          direction: "OUTBOUND",
          entryCount: rows.length,
          importType: channel,
          description: `Internal call-file format — NOT a vendor-ready upload (provider layout was not supplied); ${rows.length} ${method === "PERSAL" ? "Persal (Q-Link)" : "debit-order (Netcash)"} sale(s).`,
          status: "COMPLETED",
          processedAt: new Date(),
        },
      });
      await tx.$executeRawUnsafe(
        `INSERT INTO "export_file_contents" ("fileExportId","content","contentHash") VALUES ($1,$2,$3)`,
        fileExport.id,
        contentForStorage,
        crypto.createHash("sha256").update(csv, "utf8").digest("hex"),
      );

      let qlinkBatchId: string | undefined;
      if (method === "PERSAL") {
        qlinkBatchId = `QL-${ymd()}-${fileExport.id}`;
        await tx.qLinkBatch.create({
          data: { batchId: qlinkBatchId, product: "PERSAL", description: fileName, recordCount: rows.length, status: "PENDING" },
        });
      }

      // This is an external export marker only. It must never activate a
      // policy or alter the native SaleStatus.
      await tx.sale.updateMany({
        where: { id: { in: rows.map((row) => row.id) } },
        data: { foxStatus: method === "PERSAL" ? "u" : "t1" },
      });
      await tx.$executeRawUnsafe(
        `INSERT INTO "sale_export_masters" ("saleId","provider","readyForReexport","lastExportedAt")
         SELECT unnest($1::int[]),$2,false,CURRENT_TIMESTAMP
          ON CONFLICT ("saleId") DO UPDATE
            SET "provider"=EXCLUDED."provider","readyForReexport"=false,"lastExportedAt"=CURRENT_TIMESTAMP,"updatedAt"=CURRENT_TIMESTAMP`,
        rows.map((row) => row.id),
        channel,
      );

      const reexportedRows = rows.filter((row) => bankDetails.has(row.id));
      if (reexportedRows.length > 0) {
        const reexportedIds = reexportedRows.map((row) => row.id);
        const repairIds = encryptedDetails
          .filter((detail) => reexportedIds.includes(Number(detail.saleId)))
          .map((detail) => Number(detail.repairId));
        // REEXPORTED is intentionally distinct from CLOSED: provider
        // feedback can still reopen this sale with a new repair if needed.
        await tx.$executeRawUnsafe(
          `UPDATE "bank_detail_repairs"
              SET "status"='REEXPORTED',"updatedAt"=CURRENT_TIMESTAMP
            WHERE "saleId"=ANY($1::int[]) AND "status"='READY_FOR_REEXPORT'`,
          reexportedIds,
        );
        await tx.$executeRawUnsafe(
          `INSERT INTO "bank_detail_repair_events" ("repairId","actorId","event","reason")
           SELECT "id",NULL,'REEXPORTED','Corrected bank details included in outbound export'
             FROM "bank_detail_repairs"
            WHERE "id"=ANY($1::int[]) AND "status"='REEXPORTED'`,
          repairIds,
        );
      }

      builtGroups.push({ channel, collectionMethod: method, count: rows.length, fileExportId: fileExport.id, fileName, qlinkBatchId, csv });
    }
    return builtGroups;
  });

  const totalExported = groups.reduce((count, group) => count + group.count, 0);
  return {
    ranAt: new Date().toISOString(),
    totalExported,
    groups,
    message:
      totalExported > 0
        ? `Generated files for ${totalExported} QA-passed sale(s): ${groups.map((group) => `${group.count} → ${group.channel}`).join(", ")}. Files have not been sent to providers.`
        : "No QA-passed sales were ready for export.",
  };
}

// ─── Scheduler (mirrors sync/engine.ts scheduleDailySync) ───────────────────
// Default 22:00 UTC = 00:00 SAST (midnight in South Africa).
export function scheduleMidnightExport(hourUtc = 22): () => void {
  let timer: NodeJS.Timeout | null = null;

  function scheduleNext() {
    const now = new Date();
    const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hourUtc, 0, 0, 0));
    if (next <= now) next.setUTCDate(next.getUTCDate() + 1);
    const delay = next.getTime() - now.getTime();
    console.log(`[Export] Next midnight export scheduled at ${next.toISOString()} (in ${Math.round(delay / 60000)} min)`);
    timer = setTimeout(async () => {
      try {
        const r = await buildMidnightExport();
        console.log(`[Export] ${r.message}`);
      } catch (err) {
        console.error("[Export] Midnight export failed:", err);
      }
      scheduleNext();
    }, delay);
  }

  scheduleNext();
  return () => { if (timer) clearTimeout(timer); };
}
