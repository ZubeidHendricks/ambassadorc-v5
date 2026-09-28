import { Router, Response } from "express";
import prisma from "../lib/prisma";
import {
  createPolicySchema,
  updatePolicyStatusSchema,
  premiumChangeRequestSchema,
  approvePremiumChangeSchema,
} from "../lib/validators";
import { authenticate, AuthRequest } from "../middleware/auth";
import { hasSyncTables } from "../lib/syncCheck";
import crypto from "crypto";
import { POLICY_STATUS_TRANSITIONS, transitionLinkedPolicyStatus } from "../services/policy-activation";
import { createPolicyForSale } from "../services/sale-qa-policy";
import { SaleLifecycleError } from "../services/sale-lifecycle-lock";
import { requestPolicyPremiumChange, decidePolicyPremiumChange, dispatchPremiumNotice, PremiumPolicyError } from "../services/premium-policy-change";

const router = Router();

// All routes require authentication
router.use(authenticate);

// ─── Helpers ───────────────────────────────────────────────────────────────

function generatePolicyNumber(): string {
  const prefix = "POL";
  const timestamp = Date.now().toString(36).toUpperCase();
  const random = crypto.randomBytes(3).toString("hex").toUpperCase();
  return `${prefix}-${timestamp}-${random}`;
}

// ─── POST /api/policies ────────────────────────────────────────────────────

router.post("/", async (req: AuthRequest, res: Response) => {
  try {
    if (!["ADMIN", "QA_OFFICER"].includes(req.ambassador?.role ?? "")) {
      res.status(403).json({ success: false, error: "Only admin or QA users can create policies." });
      return;
    }
    const validation = createPolicySchema.safeParse(req.body);

    if (!validation.success) {
      res.status(400).json({
        success: false,
        error: "Validation failed",
        details: validation.error.flatten().fieldErrors,
      });
      return;
    }

    const { clientId, productId, saleId, premiumAmount } = validation.data;

    const policy = await prisma.$transaction((tx) =>
      createPolicyForSale(tx, {
        clientId,
        productId,
        saleId,
        premiumAmount,
        policyNumber: generatePolicyNumber(),
        actorId: req.ambassador!.id,
        ipAddress: req.ip ?? null,
      }),
    );

    res.status(201).json({ success: true, data: policy });
  } catch (error) {
    if (error instanceof SaleLifecycleError) {
      res.status(error.statusCode).json({ success: false, error: error.message });
      return;
    }
    console.error("Create policy error:", error);
    res.status(500).json({
      success: false,
      error: "An unexpected error occurred.",
    });
  }
});

// ─── GET /api/policies ─────────────────────────────────────────────────────

router.get("/", async (req: AuthRequest, res: Response) => {
  try {
    const page = Math.max(1, parseInt(req.query.page as string) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 20));
    const skip = (page - 1) * limit;
    const status = (req.query.status as string | undefined)?.toLowerCase();
    const search = req.query.search as string | undefined;

    const syncAvailable = await hasSyncTables();

    if (syncAvailable) {
      const whereClauses: string[] = [];
      const params: unknown[] = [];
      let p = 1;
      if (status) { whereClauses.push(`LOWER("Status") ILIKE $${p++}`); params.push(`%${status}%`); }
      if (search) { whereClauses.push(`("FirstName" ILIKE $${p} OR "LastName" ILIKE $${p} OR "IDNumber" ILIKE $${p} OR "ProductName" ILIKE $${p})`); params.push(`%${search}%`); p++; }
      const whereSQL = whereClauses.length ? `WHERE ${whereClauses.join(" AND ")}` : "";

      const [rows, countRow] = await Promise.all([
        prisma.$queryRawUnsafe<any[]>(
          `SELECT s._sync_id::integer as id,
                  CONCAT('POL-', s._sync_id::integer) as "policyNumber",
                  s._sync_id::integer as "clientId",
                  CONCAT(s."FirstName", ' ', s."LastName") as "clientName",
                  0 as "productId",
                  COALESCE(s."ProductName", 'Unknown') as "productName",
                  COALESCE(NULLIF((SELECT CASE WHEN sp."Amount" ~ '^[0-9]+(\\.[0-9]+)?$' THEN sp."Amount"::numeric ELSE 0 END
                   FROM sync_sagepay_transactions sp WHERE sp."IdNumber" = s."IDNumber" AND sp."Amount" IS NOT NULL AND sp."Amount" != '' LIMIT 1), 0),
                   CASE COALESCE(s."ProductName",'') WHEN 'Life Saver Legal' THEN 129 WHEN 'LegalNet' THEN 129 WHEN 'Life Saver 24' THEN 199 WHEN 'Five-In-One' THEN 199 ELSE 129 END
                  ) as "premiumAmount",
                  COALESCE(s."Status", 'Unknown') as status,
                  COALESCE(s."DateLoaded"::text, s._synced_at::text) as "startDate",
                  NULL::text as "endDate",
                  COALESCE(s."SalesAgentUserName", '') as "agentName",
                  s._synced_at as "createdAt"
           FROM sync_sales_data s ${whereSQL} ORDER BY s._synced_at DESC LIMIT $${p} OFFSET $${p + 1}`,
          ...params, limit, skip
        ),
        prisma.$queryRawUnsafe<[{ n: bigint }]>(`SELECT COUNT(*) as n FROM sync_sales_data s ${whereSQL}`, ...params),
      ]);
      const total = Number(countRow[0].n);
      return res.json({ success: true, data: { policies: rows, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } } });
    }

    // Native Prisma path
    const where: any = {};
    if (status) where.status = status.toUpperCase();
    if (search) where.OR = [
      { policyNumber: { contains: search, mode: "insensitive" } },
      { client: { OR: [{ firstName: { contains: search, mode: "insensitive" } }, { lastName: { contains: search, mode: "insensitive" } }] } },
    ];
    const [policies, total] = await Promise.all([
      prisma.policy.findMany({
        where, skip, take: limit,
        orderBy: { createdAt: "desc" },
        include: {
          client: { select: { firstName: true, lastName: true } },
          product: { select: { name: true } },
          sale: { select: { source: true } },
        },
      }),
      prisma.policy.count({ where }),
    ]);
    const historicalRowIds = policies
      .map((policy: any) => /^HISTORICAL_REGISTER:(\d+)$/.exec(policy.sale?.source ?? "")?.[1])
      .filter(Boolean)
      .map(Number);
    const correctionRows = historicalRowIds.length
      ? await prisma.$queryRawUnsafe<any[]>(
        `SELECT "sourceRowId","confirmedStatus","note"
           FROM "historical_register_corrections" WHERE "sourceRowId"=ANY($1::int[])`,
        historicalRowIds,
      )
      : [];
    const corrections = new Map(correctionRows.map((item) => [Number(item.sourceRowId), item]));
    const rows = policies.map((p: any) => ({
      id: p.id, policyNumber: p.policyNumber,
      clientId: p.clientId,
      clientName: p.client ? `${p.client.firstName} ${p.client.lastName}` : "Unknown",
      productId: p.productId,
      productName: p.product?.name ?? "Unknown",
      premiumAmount: Number(p.premiumAmount ?? 0),
      status: p.status,
      startDate: p.startDate,
      endDate: p.endDate,
      agentName: "",
      createdAt: p.createdAt,
      verifiedRegisterStatus: corrections.get(Number(/^HISTORICAL_REGISTER:(\d+)$/.exec(p.sale?.source ?? "")?.[1]))?.confirmedStatus ?? null,
      verifiedRegisterNote: corrections.get(Number(/^HISTORICAL_REGISTER:(\d+)$/.exec(p.sale?.source ?? "")?.[1]))?.note ?? null,
    }));
    res.json({ success: true, data: { policies: rows, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } } });
  } catch (error) {
    console.error("List policies error:", error);
    res.status(500).json({ success: false, error: "An unexpected error occurred." });
  }
});

// ─── GET /api/policies/premium-changes ─────────────────────────────────────

// Native-only search: sync IDs are intentionally excluded from editable policies.
router.get("/native-active", async (req: AuthRequest, res: Response) => {
  if (req.ambassador?.role !== "ADMIN") return res.status(403).json({ success: false, error: "Admin access required." });
  const search = String(req.query.search ?? "").trim().slice(0, 100);
  try {
    const policies = await prisma.policy.findMany({
      where: { status: "ACTIVE", ...(search ? { OR: [
        { policyNumber: { contains: search, mode: "insensitive" } },
        { client: { OR: [
          { firstName: { contains: search, mode: "insensitive" } },
          { lastName: { contains: search, mode: "insensitive" } },
        ] } },
      ] } : {}) },
      take: 20, orderBy: { createdAt: "desc" },
      include: { client: { select: { firstName: true, lastName: true } }, product: { select: { name: true } } },
    });
    res.json({ success: true, data: policies.map(p => ({
      id: p.id, policyNumber: p.policyNumber, clientName: `${p.client.firstName} ${p.client.lastName}`,
      productName: p.product.name, premiumAmount: Number(p.premiumAmount),
    })) });
  } catch {
    res.status(500).json({ success: false, error: "Could not search native policies." });
  }
});

router.get("/premium-changes", async (req: AuthRequest, res: Response) => {
  try {
    const page = Math.max(1, parseInt(req.query.page as string) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 20));
    const skip = (page - 1) * limit;
    const statusFilter = (req.query.status as string | undefined)?.toLowerCase();

    // Build status condition from sync_premium_updates QLinkResult / ErrorCode
    const syncAvailPC = await hasSyncTables();

    // Native rows (e.g. created by the batch letters endpoint) must remain
    // visible and retrievable even when sync tables exist, so the sync branch
    // merges both sources. Each row carries a `source` marker because IDs can
    // collide across sources — per-row document actions pass it back.
    const nativeWhere: any = statusFilter ? { status: statusFilter.toUpperCase() } : {};
    const mapNative = (c: any) => ({
      id: c.id,
      policyId: c.policyId,
      policyNumber: c.policy?.policyNumber ?? `PC-${c.id}`,
      productName: c.policy?.product?.name ?? "Unknown",
      tierName: "",
      currentAmount: Number(c.oldAmount ?? 0),
      newAmount: Number(c.newAmount ?? 0),
      changeType: "UPDATE",
      effectiveDate: c.effectiveDate,
      reason: c.reason,
      status: c.status?.toLowerCase() ?? "pending",
      affectedPolicies: 0,
      requestedBy: "",
      approvedBy: c.approvedBy ?? null,
      createdAt: c.createdAt,
      noticeStatus: c.noticeStatus,
      noticeError: c.noticeError,
      noticeProviderId: c.noticeProviderId,
      noticeAttemptedAt: c.noticeAttemptedAt,
      source: "native" as const,
    });

    if (syncAvailPC) {
      let statusSQL = "";
      if (statusFilter === "approved") statusSQL = `AND ("QLinkResult" IS NOT NULL AND "QLinkResult" != '' AND ("ErrorCode" IS NULL OR "ErrorCode" = ''))`;
      else if (statusFilter === "rejected") statusSQL = `AND ("ErrorCode" IS NOT NULL AND "ErrorCode" != '')`;
      else if (statusFilter === "pending") statusSQL = `AND ("QLinkResult" IS NULL OR "QLinkResult" = '') AND ("ErrorCode" IS NULL OR "ErrorCode" = '')`;

      // Merged pagination: native records come first, then sync rows.
      const nativeTotal = await prisma.premiumChange.count({ where: nativeWhere });
      const nativeSlice =
        skip < nativeTotal
          ? await prisma.premiumChange.findMany({
              where: nativeWhere,
              skip,
              take: limit,
              orderBy: { createdAt: "desc" },
              include: { policy: { include: { product: { select: { name: true } } } } },
            })
          : [];
      const remaining = limit - nativeSlice.length;
      const syncSkip = Math.max(0, skip - nativeTotal);

      const [syncRows, countRow] = await Promise.all([
        remaining > 0
          ? prisma.$queryRawUnsafe<any[]>(
          `SELECT _sync_id::integer as id, NULL::integer as "policyId",
            CONCAT('UPD-', _sync_id::integer) as "policyNumber",
            COALESCE("ProductName", 'Unknown') as "productName",
            COALESCE("PremiumPlan", '') as "tierName",
            COALESCE((SELECT CASE WHEN sp."Amount" ~ '^[0-9]+(\\.[0-9]+)?$' THEN sp."Amount"::numeric ELSE NULL END
             FROM sync_sagepay_transactions sp WHERE sp."IdNumber" = "MemberId" AND sp."Amount" IS NOT NULL AND sp."Amount" != '' LIMIT 1),
             CASE WHEN "PremiumValue"::text ~ '^[0-9]+$' AND "PremiumValue"::integer > 0 THEN ROUND(("PremiumValue"::numeric / 100) * 0.88, 2) ELSE 0 END
            ) as "currentAmount",
            CASE WHEN "PremiumValue"::text ~ '^[0-9]+$' THEN "PremiumValue"::numeric / 100 ELSE 0 END as "newAmount",
            COALESCE("UpdateType", 'UPDATE') as "changeType",
            COALESCE("DateInserted"::text, _synced_at::text) as "effectiveDate",
            NULL::text as reason,
            CASE WHEN "ErrorCode" IS NOT NULL AND "ErrorCode" != '' THEN 'rejected'
                 WHEN "QLinkResult" IS NOT NULL AND "QLinkResult" != '' THEN 'approved' ELSE 'pending' END as status,
            NULL::integer as "affectedPolicies",
            COALESCE("MemberId", '') as "requestedBy",
            NULL::text as "approvedBy",
            _synced_at as "createdAt"
           FROM sync_premium_updates
           WHERE ("PremiumValue"::text ~ '^[0-9]+$' AND "PremiumValue"::integer > 0) ${statusSQL}
           ORDER BY _synced_at DESC LIMIT $1 OFFSET $2`,
          remaining, syncSkip
        )
          : Promise.resolve([] as any[]),
        prisma.$queryRawUnsafe<[{ n: bigint }]>(
          `SELECT COUNT(*) as n FROM sync_premium_updates WHERE ("PremiumValue"::text ~ '^[0-9]+$' AND "PremiumValue"::integer > 0) ${statusSQL}`
        ),
      ]);
      const total = nativeTotal + Number(countRow[0].n);
      const rows = [
        ...nativeSlice.map(mapNative),
        ...syncRows.map((r: any) => ({ ...r, source: "sync" as const })),
      ];
      return res.json({ success: true, data: { premiumChanges: rows, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } } });
    }

    // Native Prisma path
    const [changes, total] = await Promise.all([
      prisma.premiumChange.findMany({
        where: nativeWhere,
        skip,
        take: limit,
        orderBy: { createdAt: "desc" },
        include: { policy: { include: { product: { select: { name: true } } } } },
      }),
      prisma.premiumChange.count({ where: nativeWhere }),
    ]);
    const rows = changes.map(mapNative);
    res.json({ success: true, data: { premiumChanges: rows, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } } });
  } catch (error) {
    console.error("List premium changes error:", error);
    res.status(500).json({
      success: false,
      error: "An unexpected error occurred.",
    });
  }
});

// ─── PUT /api/policies/premium-changes/:id ─────────────────────────────────

router.put("/premium-changes/:id", async (req: AuthRequest, res: Response) => {
  try {
    if (req.ambassador?.role !== "ADMIN") return res.status(403).json({ success: false, error: "Admin access required." });
    const id = parseInt(req.params.id);

    if (isNaN(id)) {
      res.status(400).json({ success: false, error: "Invalid premium change ID." });
      return;
    }

    const validation = approvePremiumChangeSchema.safeParse(req.body);

    if (!validation.success) {
      res.status(400).json({
        success: false,
        error: "Validation failed",
        details: validation.error.flatten().fieldErrors,
      });
      return;
    }

    const { status } = validation.data;
    const change = await decidePolicyPremiumChange(prisma, {
      id, status, confirmed: req.body.confirmNotice === true,
      actorId: req.ambassador!.id, ipAddress: req.ip ?? null,
    });
    if (status === "APPROVED") {
      // Approval commits independently of document rendering and gateway availability.
      try {
        const notice = await dispatchPremiumNotice(prisma, id);
        return res.json({ success: true, data: notice });
      } catch {
        return res.json({ success: true, data: change, noticeError: "Approved. Notice dispatch could not complete; review notice status before retrying." });
      }
    }
    res.json({ success: true, data: change });
  } catch (error) {
    if (error instanceof PremiumPolicyError) return res.status(error.statusCode).json({ success: false, error: error.message });
    console.error("Approve/reject premium change error:", error);
    res.status(500).json({
      success: false,
      error: "An unexpected error occurred.",
    });
  }
});

router.post("/premium-changes/:id/retry-notice", async (req: AuthRequest, res: Response) => {
  if (req.ambassador?.role !== "ADMIN") return res.status(403).json({ success: false, error: "Admin access required." });
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0 || req.body?.confirmNotice !== true)
    return res.status(400).json({ success: false, error: "Valid ID and explicit notice retry confirmation required." });
  try {
    const change = await dispatchPremiumNotice(prisma, id);
    return res.json({ success: true, data: change });
  } catch (error) {
    if (error instanceof PremiumPolicyError) return res.status(error.statusCode).json({ success: false, error: error.message });
    return res.status(500).json({ success: false, error: "Notice dispatch failed; review status before retrying." });
  }
});

// ─── GET /api/policies/:id ─────────────────────────────────────────────────

router.get("/:id", async (req: AuthRequest, res: Response) => {
  try {
    const id = parseInt(req.params.id);

    if (isNaN(id)) {
      res.status(400).json({ success: false, error: "Invalid policy ID." });
      return;
    }

    const policy = await prisma.policy.findUnique({
      where: { id },
      include: {
        client: true,
        product: true,
        payments: {
          orderBy: { paymentDate: "desc" },
          take: 50,
        },
        premiumChanges: {
          orderBy: { createdAt: "desc" },
        },
      },
    });

    if (!policy) {
      res.status(404).json({ success: false, error: "Policy not found." });
      return;
    }

    res.json({ success: true, data: policy });
  } catch (error) {
    console.error("Get policy error:", error);
    res.status(500).json({
      success: false,
      error: "An unexpected error occurred.",
    });
  }
});

// ─── PUT /api/policies/:id/status ──────────────────────────────────────────

router.put("/:id/status", async (req: AuthRequest, res: Response) => {
  try {
    const role = req.ambassador?.role;
    if (!role || !["ADMIN", "QA_OFFICER"].includes(role)) {
      res.status(403).json({ success: false, error: "Only admin or QA users can change policy status." });
      return;
    }
    const id = parseInt(req.params.id);

    if (isNaN(id)) {
      res.status(400).json({ success: false, error: "Invalid policy ID." });
      return;
    }

    const validation = updatePolicyStatusSchema.safeParse(req.body);

    if (!validation.success) {
      res.status(400).json({
        success: false,
        error: "Validation failed",
        details: validation.error.flatten().fieldErrors,
      });
      return;
    }

    const existing = await prisma.policy.findUnique({ where: { id } });

    if (!existing) {
      res.status(404).json({ success: false, error: "Policy not found." });
      return;
    }
    const nextStatus = validation.data.status;
    if (nextStatus === "ACTIVE" && role !== "ADMIN") {
      res.status(403).json({ success: false, error: "Only an admin can confirm a successful policy activation." });
      return;
    }
    if (nextStatus !== existing.status && !POLICY_STATUS_TRANSITIONS[existing.status].includes(nextStatus)) {
      res.status(409).json({ success: false, error: `Policy status cannot change from ${existing.status} to ${nextStatus}.` });
      return;
    }

    const policy = await prisma.$transaction(async (tx) => {
      const result = await transitionLinkedPolicyStatus(tx, id, nextStatus);
      await tx.auditLog.create({
        data: {
          userId: String(req.ambassador!.id),
          action: "STATUS_CHANGE",
          entity: "Policy",
          entityId: String(id),
          details: {
            oldStatus: result.previousStatus,
            newStatus: nextStatus,
            saleId: result.policy.saleId,
          },
          ipAddress: req.ip ?? null,
        },
      });
      return result.policy;
    });

    res.json({ success: true, data: policy });
  } catch (error) {
    if (error instanceof SaleLifecycleError) {
      res.status(error.statusCode).json({ success: false, error: error.message });
      return;
    }
    console.error("Update policy status error:", error);
    res.status(500).json({
      success: false,
      error: "An unexpected error occurred.",
    });
  }
});

// ─── POST /api/policies/:id/premium-change ─────────────────────────────────

router.post("/:id/premium-change", async (req: AuthRequest, res: Response) => {
  try {
    if (req.ambassador?.role !== "ADMIN") return res.status(403).json({ success: false, error: "Admin access required." });
    const policyId = parseInt(req.params.id);

    if (isNaN(policyId)) {
      res.status(400).json({ success: false, error: "Invalid policy ID." });
      return;
    }

    const validation = premiumChangeRequestSchema.safeParse(req.body);

    if (!validation.success) {
      res.status(400).json({
        success: false,
        error: "Validation failed",
        details: validation.error.flatten().fieldErrors,
      });
      return;
    }

    const { oldAmount, newAmount, reason, effectiveDate } = validation.data;
    if (!reason?.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(effectiveDate) ||
      new Date(`${effectiveDate}T00:00:00.000Z`).toISOString().slice(0, 10) !== effectiveDate)
      return res.status(400).json({ success: false, error: "Reason and valid YYYY-MM-DD effective date are required." });
    const change = await requestPolicyPremiumChange(prisma, {
      policyId, expectedAmount: oldAmount, newAmount, reason: reason.trim(), effectiveDate,
      actorId: req.ambassador!.id, ipAddress: req.ip ?? null,
    });

    res.status(201).json({ success: true, data: change });
  } catch (error) {
    if (error instanceof PremiumPolicyError) return res.status(error.statusCode).json({ success: false, error: error.message });
    console.error("Premium change request error:", error);
    res.status(500).json({
      success: false,
      error: "An unexpected error occurred.",
    });
  }
});

export default router;
