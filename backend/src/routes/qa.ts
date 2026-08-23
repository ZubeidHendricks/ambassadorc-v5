import { Router, Response } from "express";
import { SaleStatus } from "@prisma/client";
import prisma from "../lib/prisma";
import { createQaCheckSchema, updateQaCheckSchema } from "../lib/validators";
import { authenticate, AuthRequest } from "../middleware/auth";
import { hasSyncTables } from "../lib/syncCheck";
import { FoxProQaResult, foxProStatusWhere } from "../lib/foxproStatus";
import { writeQaResultToFoxPro } from "../sync/foxpro-writeback";

const router = Router();

// All routes require authentication
router.use(authenticate);

// ─── GET /api/qa ───────────────────────────────────────────────────────────

router.get("/", async (req: AuthRequest, res: Response) => {
  try {
    const page = Math.max(1, parseInt(req.query.page as string) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 20));
    const skip = (page - 1) * limit;
    const statusFilter = (req.query.status as string | undefined)?.toLowerCase();
    const allowedStatusFilters = ["passed", "failed", "pending", "repair"];
    if (statusFilter && !allowedStatusFilters.includes(statusFilter)) {
      res.status(400).json({ success: false, error: "Invalid QA status filter." });
      return;
    }

    const syncAvailable = await hasSyncTables();

    if (syncAvailable) {
      const repairStatusFilter = foxProStatusWhere("repair", "s");
      const qaStatusFilter = `(${foxProStatusWhere("qa_pending", "s")} OR ${foxProStatusWhere("qa_passed", "s")} OR ${repairStatusFilter})`;
      const sourceStatusCase = `CASE
                       WHEN ${foxProStatusWhere("qa_passed", "s")} THEN 'passed'
                       WHEN s."Status" ILIKE '%escalat%' THEN 'repair'
                       WHEN ${repairStatusFilter} THEN 'repair'
                       ELSE 'pending' END`;
      const effectiveStatusCase = `CASE
                       WHEN d.result = 'PASSED' THEN 'passed'
                       WHEN d.result = 'FAILED' THEN 'failed'
                       WHEN d.result = 'ESCALATED' THEN 'repair'
                       ELSE ${sourceStatusCase} END`;
      const effectiveFilter = allowedStatusFilters.includes(statusFilter ?? "")
        ? statusFilter
        : null;
      const rowEffectiveWhere = effectiveFilter ? "WHERE status = $3" : "";
      const countEffectiveWhere = effectiveFilter ? "WHERE status = $1" : "";
      const cteSQL = `WITH latest_decisions AS (
             SELECT DISTINCT ON ("entityId")
                    "entityId"::integer as sync_id,
                    details->>'result' as result,
                    details->>'notes' as notes,
                    "userId" as reviewed_by,
                    "createdAt" as reviewed_at
             FROM audit_logs
             WHERE action = 'SYNC_QA_REVIEW' AND entity = 'sync_sales_data'
             ORDER BY "entityId", "createdAt" DESC
           ),
           qa_items AS (
             SELECT s._sync_id::integer as id, s._sync_id::integer as "saleId",
                    COALESCE(s."IDNumber", '') as "clientIdNumber",
                    CONCAT(s."FirstName", ' ', s."LastName") as "clientName",
                    COALESCE(s."ProductName", 'Unknown') as "productName",
                    COALESCE(s."SalesAgentUserName", '') as "agentName",
                    COALESCE(NULLIF((SELECT CASE WHEN sp."Amount" ~ '^[0-9]+(\\.[0-9]+)?$' THEN sp."Amount"::numeric ELSE 0 END
                     FROM sync_sagepay_transactions sp WHERE sp."IdNumber" = s."IDNumber" AND sp."Amount" IS NOT NULL AND sp."Amount" != '' LIMIT 1), 0),
                     CASE COALESCE(s."ProductName",'') WHEN 'Life Saver Legal' THEN 129 WHEN 'LegalNet' THEN 129 WHEN 'Life Saver 24' THEN 199 WHEN 'Five-In-One' THEN 199 ELSE 129 END
                    ) as "premiumAmount",
                    ${effectiveStatusCase} as status,
                    COALESCE(d.result, s."Status") as verdict,
                    d.notes, d.reviewed_by as "reviewedBy", d.reviewed_at as "reviewedAt",
                    s._synced_at as "createdAt"
             FROM sync_sales_data s
             LEFT JOIN latest_decisions d ON d.sync_id = s._sync_id
             WHERE (${qaStatusFilter} OR d.result IS NOT NULL)
           )`;

      const [rows, countRow] = await Promise.all([
        prisma.$queryRawUnsafe<any[]>(
          `${cteSQL}
           SELECT * FROM qa_items ${rowEffectiveWhere}
           ORDER BY "createdAt" DESC LIMIT $1 OFFSET $2`,
          ...(effectiveFilter ? [limit, skip, effectiveFilter] : [limit, skip])
        ),
        prisma.$queryRawUnsafe<[{ n: bigint }]>(
          `${cteSQL}
           SELECT COUNT(*) as n FROM qa_items ${countEffectiveWhere}`,
          ...(effectiveFilter ? [effectiveFilter] : [])
        ),
      ]);
      const total = Number(countRow[0].n);
      return res.json({ success: true, data: { qualityChecks: rows, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } } });
    }

    // Native Prisma path
    const nativeStatusFilter = allowedStatusFilters.includes(statusFilter ?? "") ? statusFilter : null;
    const where: any = nativeStatusFilter
      ? { status: nativeStatusFilter === "passed" ? "PASSED" : nativeStatusFilter === "failed" ? "FAILED" : nativeStatusFilter === "repair" ? "ESCALATED" : "PENDING" }
      : {};
    const [checks, total] = await Promise.all([
      prisma.qualityCheck.findMany({
        where, skip, take: limit,
        orderBy: { createdAt: "desc" },
        include: { sale: { include: { client: { select: { idNumber: true, firstName: true, lastName: true } }, product: { select: { name: true } }, agent: { select: { firstName: true, lastName: true } } } }, checker: { select: { firstName: true, lastName: true } } },
      }),
      prisma.qualityCheck.count({ where }),
    ]);
    const rows = checks.map((c: any) => ({
      id: c.id, saleId: c.saleId,
      clientIdNumber: c.sale?.client?.idNumber ?? "",
      clientName: c.sale?.client ? `${c.sale.client.firstName} ${c.sale.client.lastName}` : "Unknown",
      productName: c.sale?.product?.name ?? "Unknown",
      agentName: c.sale?.agent ? `${c.sale.agent.firstName} ${c.sale.agent.lastName}` : "Unknown",
      premiumAmount: 129,
      status: c.status?.toLowerCase() ?? "pending",
      verdict: c.verdict,
      notes: c.notes,
      reviewedBy: c.checker ? `${c.checker.firstName} ${c.checker.lastName}` : null,
      reviewedAt: c.updatedAt,
      createdAt: c.createdAt,
    }));
    res.json({ success: true, data: { qualityChecks: rows, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } } });
  } catch (error) {
    console.error("List QA checks error:", error);
    res.status(500).json({ success: false, error: "An unexpected error occurred." });
  }
});

// ─── GET /api/qa/pending ───────────────────────────────────────────────────

router.get("/pending", async (req: AuthRequest, res: Response) => {
  try {
    const page = Math.max(1, parseInt(req.query.page as string) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 20));
    const skip = (page - 1) * limit;

    const where = { status: "PENDING" as const };

    const [checks, total] = await Promise.all([
      prisma.qualityCheck.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: "asc" }, // oldest first for priority
        include: {
          sale: {
            include: {
              client: { select: { id: true, firstName: true, lastName: true } },
              product: { select: { id: true, name: true, code: true } },
              agent: { select: { id: true, firstName: true, lastName: true } },
            },
          },
          checker: { select: { id: true, firstName: true, lastName: true } },
        },
      }),
      prisma.qualityCheck.count({ where }),
    ]);

    res.json({
      success: true,
      data: {
        qualityChecks: checks,
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.ceil(total / limit),
        },
      },
    });
  } catch (error) {
    console.error("List pending QA checks error:", error);
    res.status(500).json({
      success: false,
      error: "An unexpected error occurred.",
    });
  }
});

// ─── POST /api/qa ──────────────────────────────────────────────────────────

router.post("/", async (req: AuthRequest, res: Response) => {
  try {
    if (!["ADMIN", "QA_OFFICER"].includes(req.ambassador?.role ?? "")) {
      res.status(403).json({ success: false, error: "Only QA officers and administrators can create QA checks." });
      return;
    }
    const validation = createQaCheckSchema.safeParse(req.body);

    if (!validation.success) {
      res.status(400).json({
        success: false,
        error: "Validation failed",
        details: validation.error.flatten().fieldErrors,
      });
      return;
    }

    const { saleId } = validation.data;
    const checkerId = req.ambassador!.id;

    // Verify sale exists
    const sale = await prisma.sale.findUnique({
      where: { id: saleId },
      include: { policy: { select: { id: true } } },
    });

    if (!sale) {
      res.status(404).json({ success: false, error: "Sale not found." });
      return;
    }
    if (sale.policy) {
      res.status(409).json({
        success: false,
        error: `Sale #${saleId} is already linked to policy #${sale.policy.id} and cannot re-enter QA.`,
      });
      return;
    }

    // Check for existing pending QA check
    const existingCheck = await prisma.qualityCheck.findFirst({
      where: { saleId, status: "PENDING" },
    });

    if (existingCheck) {
      res.status(409).json({
        success: false,
        error: "A pending QA check already exists for this sale.",
      });
      return;
    }

    const check = await prisma.qualityCheck.create({
      data: {
        saleId,
        checkerId,
      },
      include: {
        sale: {
          include: {
            client: { select: { id: true, firstName: true, lastName: true } },
            product: { select: { id: true, name: true } },
          },
        },
        checker: { select: { id: true, firstName: true, lastName: true } },
      },
    });

    // Update sale status to QA_PENDING
    await prisma.sale.update({
      where: { id: saleId },
      data: { status: "QA_PENDING" },
    });

    await prisma.auditLog.create({
      data: {
        userId: String(checkerId),
        action: "CREATE",
        entity: "QualityCheck",
        entityId: String(check.id),
        details: { saleId },
        ipAddress: req.ip ?? null,
      },
    });

    res.status(201).json({ success: true, data: check });
  } catch (error) {
    console.error("Create QA check error:", error);
    res.status(500).json({
      success: false,
      error: "An unexpected error occurred.",
    });
  }
});

// ─── POST /api/qa/:id/verdict ───────────────────────────────────────────────

router.post("/:id/verdict", async (req: AuthRequest, res: Response) => {
  try {
    const id = parseInt(req.params.id);
    if (isNaN(id)) {
      res.status(400).json({ success: false, error: "Invalid QA check ID." });
      return;
    }

    const reviewer = await prisma.ambassador.findUnique({
      where: { id: req.ambassador!.id },
      select: { role: true },
    });
    if (!reviewer || (reviewer.role !== "ADMIN" && reviewer.role !== "QA_OFFICER")) {
      res.status(403).json({ success: false, error: "Only QA officers and administrators can submit QA verdicts." });
      return;
    }

    const verdict = String(req.body?.verdict ?? "").toLowerCase();
    const notes = req.body?.notes ? String(req.body.notes) : "";
    const statusMap: Record<string, "PASSED" | "FAILED" | "ESCALATED"> = {
      passed: "PASSED",
      submit: "PASSED",
      failed: "FAILED",
      cancel: "FAILED",
      cancelled: "FAILED",
      repair: "ESCALATED",
      escalated: "ESCALATED",
    };
    const status = statusMap[verdict];
    if (!status) {
      res.status(400).json({ success: false, error: "Unknown QA verdict." });
      return;
    }
    const responseStatus = status === "PASSED" ? "passed" : status === "FAILED" ? "failed" : "repair";

    if (await hasSyncTables()) {
      const rows = await prisma.$queryRawUnsafe<any[]>(
        `SELECT s._sync_id::integer as id, s._sync_id::integer as "saleId",
                s."id" as "sourceId",
                CONCAT(COALESCE(s."FirstName", ''), ' ', COALESCE(s."LastName", '')) as "clientName",
                COALESCE(s."ProductName", 'Unknown') as "productName",
                COALESCE(s."SalesAgentUserName", '') as "agentName",
                s."Status" as verdict,
                s."Status" as "previousStatus",
                s."SubStatus" as "previousSubStatus",
                s._synced_at as "createdAt"
         FROM sync_sales_data s
         WHERE s._sync_id = $1
         LIMIT 1`,
        id
      );
      if (!rows[0]) {
        res.status(404).json({ success: false, error: "QA item not found." });
        return;
      }
      const sourceId = Number(rows[0].sourceId);
      let writeBack;
      try {
        writeBack = await writeQaResultToFoxPro(sourceId, status as FoxProQaResult);
      } catch (writeBackError: any) {
        const message = writeBackError?.message ?? String(writeBackError);
        console.error("FoxPro QA write-back error:", { syncId: id, sourceId, result: status, error: message });
        await prisma.auditLog.create({
          data: {
            userId: String(req.ambassador!.id),
            action: "SYNC_QA_REVIEW_WRITEBACK_FAILED",
            entity: "sync_sales_data",
            entityId: String(id),
            details: {
              result: status,
              notes,
              sourceSystem: "FoxPro SalesData",
              sourceId: Number.isFinite(sourceId) ? sourceId : null,
              previousStatus: rows[0].previousStatus ?? null,
              previousSubStatus: rows[0].previousSubStatus ?? null,
              writeBack: { status: "failed", error: message },
            },
            ipAddress: req.ip ?? null,
          },
        });
        res.status(502).json({ success: false, error: `FoxPro write-back failed: ${message}` });
        return;
      }
      let localStagingUpdate: { status: string; error?: string } = { status: "success" };
      try {
        await prisma.$executeRawUnsafe(
          `UPDATE sync_sales_data
           SET "Status" = $1, "SubStatus" = $2, _synced_at = NOW()
           WHERE _sync_id = $3`,
          writeBack.status,
          writeBack.subStatus,
          id
        );
      } catch (localUpdateError: any) {
        localStagingUpdate = {
          status: "failed",
          error: localUpdateError?.message ?? String(localUpdateError),
        };
        console.error("Local QA staging update error:", { syncId: id, sourceId, error: localStagingUpdate });
      }
      await prisma.auditLog.create({
        data: {
          userId: String(req.ambassador!.id),
          action: "SYNC_QA_REVIEW",
          entity: "sync_sales_data",
          entityId: String(id),
          details: {
            result: status,
            notes,
            sourceSystem: "FoxPro SalesData",
            sourceId,
            previousStatus: rows[0].previousStatus ?? null,
            previousSubStatus: rows[0].previousSubStatus ?? null,
            writeBack: { status: "success", ...writeBack },
            localStagingUpdate,
          },
          ipAddress: req.ip ?? null,
        },
      });
      res.json({
        success: true,
        data: {
          ...rows[0],
          status: responseStatus,
          notes,
          reviewedBy: `${req.ambassador!.id}`,
          reviewedAt: new Date().toISOString(),
          verdict: writeBack.status,
          writeBack,
        },
      });
      return;
    }

    const existing = await prisma.qualityCheck.findUnique({
      where: { id },
      include: { sale: { select: { policy: { select: { id: true } } } } },
    });
    if (!existing) {
      res.status(404).json({ success: false, error: "QA check not found." });
      return;
    }
    if (existing.sale.policy) {
      res.status(409).json({
        success: false,
        error: `Sale #${existing.saleId} is linked to policy #${existing.sale.policy.id} and cannot be changed through QA.`,
      });
      return;
    }

    if (existing.status !== "PENDING") {
      res.status(400).json({ success: false, error: "This QA check has already been processed." });
      return;
    }

    const check = await prisma.qualityCheck.update({
      where: { id },
      data: { status, notes: notes || null, checkedAt: new Date() },
    });

    const newSaleStatus: SaleStatus = status === "PASSED"
      ? SaleStatus.QA_APPROVED
      : status === "FAILED"
        ? SaleStatus.QA_REJECTED
        : SaleStatus.QA_PENDING;

    await prisma.sale.update({
      where: { id: existing.saleId },
      data: { status: newSaleStatus },
    });

    await prisma.auditLog.create({
      data: {
        userId: String(req.ambassador!.id),
        action: "QA_REVIEW",
        entity: "QualityCheck",
        entityId: String(id),
        details: { saleId: existing.saleId, result: status, notes },
        ipAddress: req.ip ?? null,
      },
    });

    res.json({ success: true, data: check });
  } catch (error) {
    console.error("Submit QA verdict error:", error);
    res.status(500).json({ success: false, error: "An unexpected error occurred." });
  }
});

// ─── PUT /api/qa/:id ──────────────────────────────────────────────────────

router.put("/:id", async (req: AuthRequest, res: Response) => {
  try {
    if (!["ADMIN", "QA_OFFICER"].includes(req.ambassador?.role ?? "")) {
      res.status(403).json({ success: false, error: "Only QA officers and administrators can update QA checks." });
      return;
    }
    const id = parseInt(req.params.id);

    if (isNaN(id)) {
      res.status(400).json({ success: false, error: "Invalid QA check ID." });
      return;
    }

    const validation = updateQaCheckSchema.safeParse(req.body);

    if (!validation.success) {
      res.status(400).json({
        success: false,
        error: "Validation failed",
        details: validation.error.flatten().fieldErrors,
      });
      return;
    }

    const existing = await prisma.qualityCheck.findUnique({
      where: { id },
      include: { sale: { select: { policy: { select: { id: true } } } } },
    });

    if (!existing) {
      res.status(404).json({ success: false, error: "QA check not found." });
      return;
    }
    if (existing.sale.policy) {
      res.status(409).json({
        success: false,
        error: `Sale #${existing.saleId} is linked to policy #${existing.sale.policy.id} and cannot be changed through QA.`,
      });
      return;
    }

    if (existing.status !== "PENDING") {
      res.status(400).json({
        success: false,
        error: "This QA check has already been processed.",
      });
      return;
    }

    const { status, notes } = validation.data;

    const check = await prisma.qualityCheck.update({
      where: { id },
      data: {
        status,
        notes: notes ?? null,
        checkedAt: new Date(),
      },
      include: {
        sale: {
          include: {
            client: { select: { id: true, firstName: true, lastName: true } },
            product: { select: { id: true, name: true } },
          },
        },
        checker: { select: { id: true, firstName: true, lastName: true } },
      },
    });

    // Update sale status based on QA result
    let newSaleStatus: SaleStatus;
    if (status === "PASSED") {
      newSaleStatus = SaleStatus.QA_APPROVED;
    } else if (status === "FAILED") {
      newSaleStatus = SaleStatus.QA_REJECTED;
    } else {
      newSaleStatus = SaleStatus.QA_PENDING; // ESCALATED stays pending
    }

    await prisma.sale.update({
      where: { id: existing.saleId },
      data: { status: newSaleStatus },
    });

    await prisma.auditLog.create({
      data: {
        userId: String(req.ambassador!.id),
        action: "QA_REVIEW",
        entity: "QualityCheck",
        entityId: String(id),
        details: { saleId: existing.saleId, result: status, notes },
        ipAddress: req.ip ?? null,
      },
    });

    res.json({ success: true, data: check });
  } catch (error) {
    console.error("Update QA check error:", error);
    res.status(500).json({
      success: false,
      error: "An unexpected error occurred.",
    });
  }
});

export default router;
