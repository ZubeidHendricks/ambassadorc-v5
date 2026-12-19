import { Router, Response } from "express";
import crypto from "crypto";
import prisma from "../lib/prisma";
import {
  createSaleSchema,
  captureSaleSchema,
  updateSaleStatusSchema,
  assignSaleAgentSchema,
  createCampaignSchema,
  updateCampaignSchema,
} from "../lib/validators";
import { authenticate, AuthRequest } from "../middleware/auth";
import { validateSaId } from "../lib/sa-id";
import { buildMidnightExport } from "../exports/engine";
import { hasSyncTables } from "../lib/syncCheck";
import { resolveReferralAttribution } from "../services/referral-attribution";
import {
  FOXPRO_STATUS_CASE_SQL,
  FOXPRO_STATUS_DEFINITIONS,
  FoxProStatusGroup,
  foxProStatusLabel,
} from "../lib/foxproStatus";
import {
  decryptExportContent,
  getBankDetailsEncryptionKey,
  isEncryptedExportContent,
} from "../lib/bank-crypto";

import { FORMER_REGISTER_AGENTS } from "../config/former-agents";

const router = Router();

async function canViewOperations(userId: number): Promise<boolean> {
  const ambassador = await prisma.ambassador.findUnique({
    where: { id: userId },
    select: { role: true },
  });
  return ambassador?.role === "ADMIN" || ambassador?.role === "QA_OFFICER";
}

// Register agent names vary in spacing (double / non-breaking spaces) and case.
function normaliseAgentName(name: string | null | undefined): string {
  return (name ?? "").replace(/[\s\u00a0]+/g, " ").trim();
}

async function registerAgentGroups() {
  const groups = await prisma.sale.groupBy({
    by: ["capturedBy"],
    where: { source: { startsWith: "HISTORICAL_REGISTER:" } },
    _count: { _all: true },
  });
  const map = new Map<string, { name: string; sales: number; variants: (string | null)[] }>();
  for (const g of groups as any[]) {
    const name = normaliseAgentName(g.capturedBy) || "Unassigned";
    const key = name.toLowerCase();
    const entry = map.get(key) ?? { name, sales: 0, variants: [] };
    entry.sales += g._count._all as number;
    entry.variants.push(g.capturedBy ?? null);
    map.set(key, entry);
  }
  return map;
}

function isFormerRegisterAgent(name: string | null | undefined): boolean {
  const key = normaliseAgentName(name).toLowerCase();
  return FORMER_REGISTER_AGENTS.some((n) => normaliseAgentName(n).toLowerCase() === key);
}

// Roles a sale can be credited to.
const SALE_AGENT_ROLES = ["AGENT", "ADMIN"];

function validationErrorMessage(fieldErrors: Record<string, string[] | undefined>): string {
  const parts = Object.entries(fieldErrors)
    .filter(([, msgs]) => msgs && msgs.length)
    .map(([field, msgs]) => `${field}: ${msgs![0]}`);
  return parts.length ? `Validation failed (${parts.join("; ")})` : "Validation failed";
}

type AgentResolution = { ok: boolean; agentId?: number; status?: number; error?: string };

/**
 * Decide which agent a sale is credited to. With no agent requested (or the
 * caller's own id) it is the logged-in user. Crediting anyone else needs an
 * ADMIN or QA_OFFICER, and the target must be an active AGENT/ADMIN.
 */
async function resolveSaleAgent(req: AuthRequest, requested?: number | null): Promise<AgentResolution> {
  const selfId = req.ambassador!.id;
  if (!requested || requested === selfId) return { ok: true, agentId: selfId };

  if (!(await canViewOperations(selfId))) {
    return { ok: false, status: 403, error: "Only an admin or QA officer can assign a sale to another agent." };
  }

  const agent = await prisma.ambassador.findUnique({
    where: { id: requested },
    select: { id: true, role: true, isActive: true },
  });
  if (!agent) return { ok: false, status: 404, error: "Agent not found." };
  if (!agent.isActive) return { ok: false, status: 400, error: "That agent is inactive." };
  if (!SALE_AGENT_ROLES.includes(agent.role)) {
    return { ok: false, status: 400, error: "Sales can only be assigned to users with the Agent or Admin role." };
  }
  return { ok: true, agentId: agent.id };
}

const nativeSalesStatusToFoxProGroup: Record<string, string> = {
  NEW: "new",
  QA_PENDING: "qa_pending",
  QA_APPROVED: "qa_passed",
  QA_REJECTED: "repair",
  ACTIVE: "qlink_uploaded",
  CANCELLED: "cancelled",
};

const foxProGroupToNativeSalesStatus: Record<string, string[]> = {
  new: ["NEW"],
  qa_pending: ["QA_PENDING"],
  qa_passed: ["QA_APPROVED"],
  exported_awaiting_outcome: ["QA_APPROVED"],
  qlink_uploaded: ["ACTIVE"],
  repair: ["QA_REJECTED"],
  cancelled: ["CANCELLED"],
};

function productPremiumSql(alias = "s") {
  return `CASE
    WHEN COALESCE(${alias}."ProductName", '') ILIKE '%24%basic%' THEN 259
    WHEN COALESCE(${alias}."ProductName", '') ILIKE '%24%plus%' THEN 349
    WHEN COALESCE(${alias}."ProductName", '') ILIKE '%legal%basic%' THEN 179
    WHEN COALESCE(${alias}."ProductName", '') ILIKE '%legal%plus%' THEN 299
    WHEN COALESCE(${alias}."ProductName", '') ILIKE '%five-in-one%' OR COALESCE(${alias}."ProductName", '') ILIKE '%five in one%' THEN 199
    WHEN COALESCE(${alias}."ProductName", '') ILIKE '%life saver 24%' OR COALESCE(${alias}."ProductName", '') ILIKE '%lifesaver 24%' THEN 199
    WHEN COALESCE(${alias}."ProductName", '') ILIKE '%legal%' THEN 129
    ELSE 0
  END`;
}

function isHistoricalRegisterSource(source?: string | null) {
  return source?.startsWith("HISTORICAL_REGISTER:") ?? false;
}

function saleAgentName(sale: {
  source?: string | null;
  capturedBy?: string | null;
  agent?: { firstName?: string | null; lastName?: string | null } | null;
}) {
  if (isHistoricalRegisterSource(sale.source)) {
    return sale.capturedBy?.trim() || "Unassigned";
  }
  return sale.agent
    ? `${sale.agent.firstName ?? ""} ${sale.agent.lastName ?? ""}`.trim() || "Unassigned"
    : "Unassigned";
}

// All routes require authentication
router.use(authenticate);

// ─── GET /api/sales/agents — agents a sale can be credited to ──────────────

router.get("/agents", async (req: AuthRequest, res: Response) => {
  try {
    const agents = await prisma.ambassador.findMany({
      where: { role: { in: SALE_AGENT_ROLES as any }, isActive: true },
      select: { id: true, firstName: true, lastName: true, role: true },
      orderBy: [{ firstName: "asc" }, { lastName: "asc" }],
    });
    const canAssign = await canViewOperations(req.ambassador!.id);

    // Sales imported from the historical register are stored against a
    // placeholder user; the real agent is the name in capturedBy.
    const registerAgents = [...(await registerAgentGroups()).values()]
      .map(({ name, sales }) => ({ name, sales, former: isFormerRegisterAgent(name) }))
      .sort((a, b) => a.name.localeCompare(b.name));

    res.json({
      success: true,
      data: {
        canAssign,
        agents: agents.map((a) => ({ id: a.id, name: `${a.firstName} ${a.lastName}`.trim(), role: a.role })),
        registerAgents,
      },
    });
  } catch (error) {
    console.error("List sale agents error:", error);
    res.status(500).json({ success: false, error: "An unexpected error occurred." });
  }
});

// ─── POST /api/sales ───────────────────────────────────────────────────────

router.post("/", async (req: AuthRequest, res: Response) => {
  try {
    const validation = createSaleSchema.safeParse(req.body);

    if (!validation.success) {
      res.status(400).json({
        success: false,
        error: validationErrorMessage(validation.error.flatten().fieldErrors),
        details: validation.error.flatten().fieldErrors,
      });
      return;
    }

    const { clientId, productId, source, leadId, referralId } = validation.data;
    const resolved = await resolveSaleAgent(req, validation.data.agentId);
    if (!resolved.ok) {
      res.status(resolved.status!).json({ success: false, error: resolved.error });
      return;
    }
    const agentId = resolved.agentId!;

    // Verify client and product exist
    const [client, product] = await Promise.all([
      prisma.client.findUnique({ where: { id: clientId } }),
      prisma.product.findUnique({ where: { id: productId } }),
    ]);

    if (!client) {
      res.status(404).json({ success: false, error: "Client not found." });
      return;
    }
    if (!product) {
      res.status(404).json({ success: false, error: "Product not found." });
      return;
    }

    let attribution;
    try {
      attribution = await resolveReferralAttribution(prisma, {
        leadId,
        referralId,
        clientCellphone: client.cellphone,
        clientIdNumber: client.idNumber,
      });
    } catch (error) {
      res.status(400).json({ success: false, error: error instanceof Error ? error.message : "Invalid referral attribution." });
      return;
    }
    const sale = await prisma.sale.create({
      data: {
        clientId, productId, agentId, source: source ?? null,
        capturedBy: `${req.ambassador!.mobileNo}`,
        ...attribution,
      },
      include: {
        client: { select: { id: true, firstName: true, lastName: true } },
        product: { select: { id: true, name: true, code: true } },
        agent: { select: { id: true, firstName: true, lastName: true } },
      },
    });

    await prisma.auditLog.create({
      data: {
        userId: String(req.ambassador!.id),
        action: "CREATE",
        entity: "Sale",
        entityId: String(sale.id),
        details: { clientId, productId, agentId, source: source ?? null },
        ipAddress: req.ip ?? null,
      },
    });

    res.status(201).json({ success: true, data: sale });
  } catch (error) {
    console.error("Create sale error:", error);
    res.status(500).json({
      success: false,
      error: "An unexpected error occurred.",
    });
  }
});

// ─── POST /api/sales/capture ─────────────────────────────────────────────────
// FoxPro Sales-Agent capture → QA Bay. Persists the captured sale to the modern
// flow: validates SA ID + mobile, upserts the client, creates the Sale with
// foxStatus "T" (status QA_PENDING), records dependants, and opens a PENDING
// QualityCheck so it appears in the QA mailbox.

router.post("/capture", async (req: AuthRequest, res: Response) => {
  try {
    const parsed = captureSaleSchema.safeParse(req.body);
    if (!parsed.success) {
      const fieldErrors = parsed.error.flatten().fieldErrors;
      res.status(400).json({ success: false, error: validationErrorMessage(fieldErrors), details: fieldErrors });
      return;
    }
    const d = parsed.data;

    // 0. Which agent gets the sale (defaults to the logged-in user)
    const resolvedAgent = await resolveSaleAgent(req, d.agentId);
    if (!resolvedAgent.ok) {
      res.status(resolvedAgent.status!).json({ success: false, error: resolvedAgent.error });
      return;
    }
    const agentId = resolvedAgent.agentId!;

    // 1. SA ID validation (Luhn + DOB)
    const idInfo = validateSaId(d.idNumber);
    if (!idInfo.valid) {
      res.status(400).json({ success: false, error: idInfo.reason || "Invalid ID number." });
      return;
    }

    // 2. Resolve product + premium
    const product = await prisma.product.findUnique({ where: { id: d.productId } });
    if (!product) {
      res.status(404).json({ success: false, error: "Product not found." });
      return;
    }
    const premium = d.premiumAmount ?? Number(product.premiumAmount ?? 0);

    // 3. Upsert client by ID number
    const client = await prisma.client.upsert({
      where: { idNumber: d.idNumber },
      update: {
        title: d.title ?? undefined,
        firstName: d.firstName,
        lastName: d.lastName,
        cellphone: d.cellphone,
        email: d.email ?? undefined,
        address1: d.address1 ?? undefined,
        addressCode: d.addressCode ?? undefined,
        province: (d.province ?? undefined) as any,
      },
      create: {
        title: d.title ?? null,
        firstName: d.firstName,
        lastName: d.lastName,
        idNumber: d.idNumber,
        cellphone: d.cellphone,
        email: d.email ?? null,
        address1: d.address1 ?? null,
        addressCode: d.addressCode ?? null,
        province: (d.province ?? null) as any,
      },
    });

    // 4. Create the Sale — foxStatus "T", lands in the QA Bay (QA_PENDING)
    let attribution;
    try {
      attribution = await resolveReferralAttribution(prisma, {
        leadId: d.leadId,
        referralId: d.referralId,
        clientCellphone: d.cellphone,
        clientIdNumber: d.idNumber,
      });
    } catch (error) {
      res.status(400).json({ success: false, error: error instanceof Error ? error.message : "Invalid referral attribution." });
      return;
    }
    const sale = await prisma.sale.create({
      data: {
        clientId: client.id,
        productId: product.id,
        agentId,
        status: "QA_PENDING",
        foxStatus: "T",
        tierName: d.tierName ?? null,
        premiumAmount: premium,
        collectionMethod: d.collectionMethod,
        firstDebitDate: d.firstDebitDate ? new Date(d.firstDebitDate) : null,
        persalNumber: d.collectionMethod === "PERSAL" ? d.persalNumber ?? null : null,
        department: d.collectionMethod === "PERSAL" ? d.department ?? null : null,
        validationAgent: d.validationAgent ?? null,
        source: d.source ?? `${d.collectionMethod}`,
        capturedBy: req.ambassador!.mobileNo,
        ...attribution,
        dependants: d.dependants && d.dependants.length
          ? {
              create: d.dependants
                .filter((x) => x.name?.trim())
                .map((x) => ({ name: x.name, relationship: x.relationship ?? null, dateOfBirth: x.dateOfBirth ?? null })),
            }
          : undefined,
        qualityChecks: {
          create: {
            checkerId: req.ambassador!.id,
          },
        },
      },
      include: {
        client: { select: { id: true, firstName: true, lastName: true } },
        product: { select: { id: true, name: true } },
        agent: { select: { id: true, firstName: true, lastName: true } },
        dependants: true,
      },
    });

    // 5. Audit
    await prisma.auditLog.create({
      data: {
        userId: String(req.ambassador!.id),
        action: "FOXPRO_CAPTURE",
        entity: "Sale",
        entityId: String(sale.id),
        details: {
          clientId: client.id,
          productId: product.id,
          agentId,
          capturedById: req.ambassador!.id,
          collectionMethod: d.collectionMethod,
          tierName: d.tierName ?? null,
          premium,
          idInfo: { ...idInfo },
          dependants: sale.dependants.length,
        } as any,
        ipAddress: req.ip ?? null,
      },
    });

    res.status(201).json({
      success: true,
      data: {
        saleId: sale.id,
        clientId: client.id,
        product: product.name,
        premium,
        foxStatus: "T",
        agentId,
        agentName: `${sale.agent.firstName} ${sale.agent.lastName}`.trim(),
        idInfo,
        message: `Sale captured for ${d.firstName} ${d.lastName} and assigned to ${sale.agent.firstName} ${sale.agent.lastName}. Status T, now in the QA Bay for the second check.`,
      },
    });
  } catch (error) {
    console.error("FoxPro capture error:", error);
    res.status(500).json({ success: false, error: "An unexpected error occurred while capturing the sale." });
  }
});

// ─── GET /api/sales ────────────────────────────────────────────────────────

router.get("/", async (req: AuthRequest, res: Response) => {
  try {
    const page = Math.max(1, parseInt(req.query.page as string) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit as string) || 20));
    const skip = (page - 1) * limit;

    const status = req.query.status as string | undefined;
    const agentId = req.query.agentId ? parseInt(req.query.agentId as string) : undefined;
    const productId = req.query.productId ? parseInt(req.query.productId as string) : undefined;
    // App agent ids (ambassadors) and FoxPro SalesAgentIds are different
    // numbering schemes; agentSource says which one an agentId filter means.
    const agentSource = ["native", "sync", "register"].includes(String(req.query.agentSource))
      ? (req.query.agentSource as "native" | "sync" | "register")
      : undefined;
    // Register agents are identified by name (capturedBy), not by user id.
    const agentName = typeof req.query.agentName === "string" ? req.query.agentName.trim() : "";
    const registerFilter = agentSource === "register" && agentName.length > 0;
    // Former agents' register sales are hidden unless asked for (or filtered to directly).
    const includeFormer = req.query.includeFormer === "1" || req.query.includeFormer === "true";

    // Sales held in the app's own table (captured, or promoted from the register).
    const where: any = {};
    // Extra conditions are collected here and folded into a single where.AND
    // object below: the Prisma test-record middleware wraps where.AND as
    // [where.AND, filter], so where.AND must never be an array.
    const andConds: any[] = [];
    if (status) {
      const mappedStatuses = foxProGroupToNativeSalesStatus[status] ?? [status.toUpperCase()];
      where.status = { in: mappedStatuses };
    }
    if (registerFilter) {
      where.source = { startsWith: "HISTORICAL_REGISTER:" };
      const entry = (await registerAgentGroups()).get(normaliseAgentName(agentName).toLowerCase());
      const variants = entry?.variants ?? [];
      const named = variants.filter((v): v is string => v !== null);
      andConds.push({
        OR: [
          { capturedBy: { in: named.length ? named : ["__no_register_match__"] } },
          ...(variants.includes(null) ? [{ capturedBy: null }] : []),
        ],
      });
    } else if (agentId && !isNaN(agentId)) {
      where.agentId = agentId;
      if (agentSource === "native") {
        // An app agent's own sales, not register imports parked on a placeholder user.
        andConds.push({ OR: [{ source: null }, { NOT: { source: { startsWith: "HISTORICAL_REGISTER:" } } }] });
      }
    }
    if (agentId && agentSource === "sync") where.id = { in: [] };
    if (!includeFormer && !registerFilter && FORMER_REGISTER_AGENTS.length) {
      const formerVariants = [...(await registerAgentGroups()).values()]
        .filter((entry) => isFormerRegisterAgent(entry.name))
        .flatMap((entry) => entry.variants)
        .filter((v): v is string => v !== null);
      if (formerVariants.length) {
        // Keep everything except register sales whose agent is a former agent.
        // (Written as an OR so rows with a NULL source or capturedBy are kept.)
        andConds.push({
          OR: [
            { source: null },
            { NOT: { source: { startsWith: "HISTORICAL_REGISTER:" } } },
            { capturedBy: null },
            { capturedBy: { notIn: formerVariants } },
          ],
        });
      }
    }
    if (andConds.length) where.AND = andConds.length === 1 ? andConds[0] : { AND: andConds };
    if (productId && !isNaN(productId)) where.productId = productId;

    const loadNative = async (nSkip: number, nTake: number) => {
      const sales = nTake > 0
        ? await prisma.sale.findMany({
            where,
            skip: nSkip,
            take: nTake,
            orderBy: { createdAt: "desc" },
            include: {
              client: { select: { id: true, firstName: true, lastName: true } },
              product: { select: { id: true, name: true, premiumAmount: true } },
              agent: { select: { id: true, firstName: true, lastName: true } },
            },
          })
        : [];
      const historicalRowIds = sales
        .map((sale: any) => /^HISTORICAL_REGISTER:(\d+)$/.exec(sale.source ?? "")?.[1])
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

      const mapped = sales.map((s: any) => ({
        id: s.id,
        clientId: s.clientId,
        clientName: `${s.client.firstName} ${s.client.lastName}`,
        productId: s.productId,
        productName: s.product.name,
        agentId: s.agentId,
        agentName: saleAgentName(s),
        premiumAmount: s.premiumAmount === null && s.source?.startsWith("HISTORICAL_REGISTER:")
          ? null : Number(s.premiumAmount ?? s.product.premiumAmount ?? 0),
        source: s.source,
        foxStatus: s.foxStatus,
        status: nativeSalesStatusToFoxProGroup[s.status] ?? 'new',
        campaignId: null,
        campaignName: null,
        createdAt: s.createdAt,
        verifiedRegisterStatus: corrections.get(Number(/^HISTORICAL_REGISTER:(\d+)$/.exec(s.source ?? "")?.[1]))?.confirmedStatus ?? null,
        verifiedRegisterNote: corrections.get(Number(/^HISTORICAL_REGISTER:(\d+)$/.exec(s.source ?? "")?.[1]))?.note ?? null,
        origin: "native",
      }));
      return mapped;
    };

    // ── Native Prisma path (production — no sync tables) ──────────────────
    if (!(await hasSyncTables())) {
      const [mapped, total] = await Promise.all([
        loadNative(skip, limit),
        prisma.sale.count({ where }),
      ]);

      res.json({
        success: true,
        data: {
          sales: mapped,
          pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
        },
      });
      return;
    }

    // ── Sync path (ETL environment) ───────────────────────────────────────

    // Build dynamic WHERE from sync_sales_data columns
    let whereClauses: string[] = [];
    const params: (string | number)[] = [];
    let p = 1;

    if (status) {
      const groupedStatus = FOXPRO_STATUS_DEFINITIONS.some((item) => item.group === status)
        ? status
        : status === "active" || status === "approved"
          ? "qlink_uploaded"
          : null;

      if (groupedStatus) {
        whereClauses.push(`(${FOXPRO_STATUS_CASE_SQL}) = $${p}`);
        params.push(groupedStatus);
        p++;
      } else {
        whereClauses.push(`"Status" ILIKE $${p}`);
        params.push(`%${status}%`);
        p++;
      }
    }

    if (registerFilter || (agentId && agentSource === "native")) {
      whereClauses.push("FALSE");
    } else if (agentId && !isNaN(agentId)) {
      whereClauses.push(`"SalesAgentId" = $${p}`);
      params.push(agentId);
      p++;
    }
    if (productId && !isNaN(productId)) {
      whereClauses.push(`"CampaignID" = $${p}`);
      params.push(productId);
      p++;
    }

    const whereSQL = whereClauses.length ? `WHERE ${whereClauses.join(" AND ")}` : "";

    // Sales in the app's own table are listed first, then the FoxPro sync rows,
    // so a sale captured in the app is visible even where sync tables exist.
    const nativeTotal = await prisma.sale.count({ where });
    const nativeTake = Math.max(0, Math.min(limit, nativeTotal - skip));
    const nativeRows = await loadNative(Math.min(skip, nativeTotal), nativeTake);
    const syncLimit = limit - nativeRows.length;
    const syncSkip = Math.max(0, skip - nativeTotal);

    const [salesRows, countRow] = await Promise.all([
      prisma.$queryRawUnsafe<any[]>(
        `SELECT _sync_id::integer as id,
                0 as "clientId",
                CONCAT("FirstName", ' ', "LastName") as "clientName",
                COALESCE("CampaignID", 0)::integer as "productId",
                COALESCE("ProductName", 'Unknown') as "productName",
                COALESCE("SalesAgentId", 0)::integer as "agentId",
                COALESCE("SalesAgentUserName", '') as "agentName",
                COALESCE(
                  NULLIF(
                    (SELECT CASE WHEN sp."Amount" ~ '^[0-9]+(\\.[0-9]+)?$' THEN sp."Amount"::numeric ELSE 0 END
                     FROM sync_sagepay_transactions sp WHERE sp."IdNumber" = "IDNumber" AND sp."Amount" IS NOT NULL AND sp."Amount" != '' LIMIT 1),
                    0
                  ),
                  CASE COALESCE("ProductName",'') WHEN 'Life Saver Legal' THEN 129 WHEN 'LegalNet' THEN 129 WHEN 'Life Saver 24' THEN 199 WHEN 'Five-In-One' THEN 199 ELSE 129 END
                ) as "premiumAmount",
                ${FOXPRO_STATUS_CASE_SQL} as status,
                COALESCE("CampaignID", 0)::bigint as "campaignId",
                COALESCE("ClientGroupName", "DataSource", '') as "campaignName",
                COALESCE("Status", 'Unknown') as "rawStatus",
                'sync' as origin,
                _synced_at as "createdAt"
         FROM sync_sales_data
         ${whereSQL}
         ORDER BY _synced_at DESC
         LIMIT $${p} OFFSET $${p + 1}`,
        ...params, syncLimit, syncSkip
      ),
      prisma.$queryRawUnsafe<[{ n: bigint }]>(
        `SELECT COUNT(*) as n FROM sync_sales_data ${whereSQL}`,
        ...params
      ),
    ]);

    const total = Number(countRow[0].n) + nativeTotal;

    res.json({
      success: true,
      data: {
        sales: [...nativeRows, ...(syncLimit > 0 ? salesRows : [])],
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.ceil(total / limit),
        },
      },
    });
  } catch (error) {
    console.error("List sales error:", error);
    res.status(500).json({
      success: false,
      error: "An unexpected error occurred.",
    });
  }
});

// ─── POST /api/sales/export/run — build the midnight export batches now ──────
// Batches QA-passed sales → Q-Link (Persal) / Netcash (debit order). Normally
// runs automatically at midnight (SAST); this lets operations trigger it on demand.
router.post("/export/run", async (req: AuthRequest, res: Response) => {
  if (!(await canViewOperations(req.ambassador!.id))) {
    res.status(403).json({ success: false, error: "Only operations users can run exports." });
    return;
  }
  try {
    const result = await buildMidnightExport();
    await prisma.auditLog.create({
      data: {
        userId: String(req.ambassador!.id),
        action: "EXPORT_RUN",
        entity: "Sale",
        entityId: "batch",
        details: { totalExported: result.totalExported, groups: result.groups.map((g) => ({ channel: g.channel, count: g.count, fileExportId: g.fileExportId })) } as any,
        ipAddress: req.ip ?? null,
      },
    });
    // CSV content is large; return metadata only.
    res.json({
      success: true,
      data: {
        ranAt: result.ranAt,
        totalExported: result.totalExported,
        message: result.message,
        groups: result.groups.map((g) => ({ channel: g.channel, collectionMethod: g.collectionMethod, count: g.count, fileName: g.fileName, fileExportId: g.fileExportId, qlinkBatchId: g.qlinkBatchId })),
      },
    });
  } catch (error) {
    console.error("Run export error:", error);
    res.status(500).json({ success: false, error: "An unexpected error occurred while running the export." });
  }
});

// ─── GET /api/sales/export/files — recent outbound export files ──────────────
router.get("/export/files", async (req: AuthRequest, res: Response) => {
  if (!(await canViewOperations(req.ambassador!.id))) {
    res.status(403).json({ success: false, error: "Only operations users can view export files." });
    return;
  }
  try {
    const files = await prisma.fileExport.findMany({
      where: { direction: "OUTBOUND" },
      orderBy: { createdAt: "desc" },
      take: 25,
    });
    res.json({ success: true, data: { files } });
  } catch (error) {
    console.error("List export files error:", error);
    res.status(500).json({ success: false, error: "An unexpected error occurred." });
  }
});

// Generated call files are private operational data, not static/public files.
router.get("/export/files/:id/download", async (req: AuthRequest, res: Response) => {
  if (!(await canViewOperations(req.ambassador!.id))) {
    res.status(403).json({ success: false, error: "Only operations users can download export files." });
    return;
  }
  const rawId = req.params.id;
  const id = Number(rawId);
  if (!/^\d+$/.test(rawId) || !Number.isSafeInteger(id) || id < 1) {
    res.status(400).json({ success: false, error: "Invalid export file ID." });
    return;
  }
  try {
    const rows = await prisma.$queryRawUnsafe<any[]>(
      `SELECT f."fileName", c."content", c."contentHash"
         FROM "file_exports" f
         JOIN "export_file_contents" c ON c."fileExportId"=f."id"
        WHERE f."id"=$1 AND f."direction"='OUTBOUND' AND f."status"='COMPLETED'`,
      id
    );
    if (!rows[0]) { res.status(404).json({ success: false, error: "Export content was not retained for this file." }); return; }
    const storedContent = String(rows[0].content);
    let content: string;
    if (isEncryptedExportContent(storedContent)) {
      const key = getBankDetailsEncryptionKey();
      if (!key) {
        res.status(503).json({ success: false, error: "Export content encryption is not configured." });
        return;
      }
      try {
        content = decryptExportContent(storedContent, key);
      } catch {
        res.status(409).json({ success: false, error: "Export content failed its integrity check." });
        return;
      }
    } else {
      content = storedContent;
    }
    const actualHash = crypto.createHash("sha256").update(content, "utf8").digest("hex");
    if (actualHash !== String(rows[0].contentHash)) {
      res.status(409).json({ success: false, error: "Export content failed its integrity check." });
      return;
    }
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Disposition", `attachment; filename="${String(rows[0].fileName).replace(/[^a-zA-Z0-9._-]/g, "_")}"`);
    res.send(content);
  } catch (error) {
    console.error("Download export file error:", error);
    res.status(500).json({ success: false, error: "Unable to download export file." });
  }
});

// ─── GET /api/sales/status-dictionary ───────────────────────────────────────

router.get("/status-dictionary", async (req: AuthRequest, res: Response) => {
  if (!(await canViewOperations(req.ambassador!.id))) {
    res.status(403).json({ success: false, error: "Only operations users can access the status dictionary." });
    return;
  }
  res.json({ success: true, data: { statuses: FOXPRO_STATUS_DEFINITIONS } });
});

// ─── GET /api/sales/export-status ───────────────────────────────────────────

router.get("/export-status", async (req: AuthRequest, res: Response) => {
  try {
    if (!(await canViewOperations(req.ambassador!.id))) {
      res.status(403).json({ success: false, error: "Only operations users can access export status." });
      return;
    }

    const page = Math.max(1, parseInt(req.query.page as string) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 20));
    const skip = (page - 1) * limit;
    const group = (req.query.group as string | undefined) || "";
    const isFoxProStatusGroup = (value: string): value is FoxProStatusGroup =>
      FOXPRO_STATUS_DEFINITIONS.some((item) => item.group === value);

    if (await hasSyncTables()) {
      const caseSQL = FOXPRO_STATUS_CASE_SQL.replaceAll('"Status"', 's."Status"');
      const premiumSQL = productPremiumSql("s");
      const hasGroupFilter = group && isFoxProStatusGroup(group);
      const whereSQL = hasGroupFilter ? `WHERE (${caseSQL}) = $1` : "";
      const limitPlaceholder = hasGroupFilter ? "$2" : "$1";
      const offsetPlaceholder = hasGroupFilter ? "$3" : "$2";
      const statusParams = hasGroupFilter ? [group, limit, skip] : [limit, skip];
      const countParams = hasGroupFilter ? [group] : [];

      const [summaryRows, productRows, returnRows, statusRows, countRow] = await Promise.all([
        prisma.$queryRawUnsafe<any[]>(
          `SELECT export_group as "group", COUNT(*)::integer as count
           FROM (SELECT ${caseSQL} as export_group FROM sync_sales_data s) grouped
           GROUP BY export_group
           ORDER BY count DESC`
        ),
        prisma.$queryRawUnsafe<any[]>(
          `SELECT COALESCE(s."ProductName", 'Unknown') as "productName",
                  ${premiumSQL}::numeric as "premiumAmount",
                  COUNT(*)::integer as count
           FROM sync_sales_data s
           GROUP BY COALESCE(s."ProductName", 'Unknown'), ${premiumSQL}
           ORDER BY "productName"`
        ),
        prisma.$queryRawUnsafe<any[]>(
          `SELECT return_group as "statusGroup",
                  COALESCE(NULLIF("lastOutcome", ''), NULLIF("subStatus", ''), NULLIF("rawStatus", ''), 'Returned') as reason,
                  COUNT(*)::integer as count
           FROM (
             SELECT ${caseSQL} as return_group,
                    COALESCE(s."Status", '') as "rawStatus",
                    COALESCE(s."SubStatus", '') as "subStatus",
                    COALESCE(s."LastOutcome", '') as "lastOutcome"
             FROM sync_sales_data s
           ) returns
           WHERE return_group IN ('repair', 'cancelled')
           GROUP BY return_group, reason
           ORDER BY count DESC
           LIMIT 5`
        ),
        prisma.$queryRawUnsafe<any[]>(
          `SELECT s._sync_id::integer as id,
                  CONCAT(COALESCE(s."FirstName", ''), ' ', COALESCE(s."LastName", '')) as "clientName",
                  COALESCE(s."ProductName", 'Unknown') as "productName",
                  COALESCE(s."SalesAgentUserName", '') as "agentName",
                  COALESCE(s."Status", 'Unknown') as "rawStatus",
                  COALESCE(s."SubStatus", '') as "subStatus",
                  ${caseSQL} as "statusGroup",
                  s."LastOutcome" as "lastOutcome",
                  s."LastUpdated" as "lastUpdated",
                  s."DateLoaded" as "dateLoaded",
                  s._synced_at as "syncedAt"
           FROM sync_sales_data s
           ${whereSQL}
           ORDER BY s."LastUpdated" DESC NULLS LAST, s._synced_at DESC
           LIMIT ${limitPlaceholder} OFFSET ${offsetPlaceholder}`,
          ...statusParams
        ),
        prisma.$queryRawUnsafe<[{ n: bigint }]>(
          `SELECT COUNT(*) as n FROM sync_sales_data s ${whereSQL}`,
          ...countParams
        ),
      ]);

      const summary = summaryRows.map((row) => ({
        ...row,
        label: foxProStatusLabel(row.group),
      }));

      res.json({
        success: true,
        data: {
          summary,
          productRows: productRows.map((row) => ({
            productName: row.productName,
            premiumAmount: Number(row.premiumAmount ?? 0),
            count: Number(row.count ?? 0),
          })),
          returnRows: returnRows.map((row) => ({
            statusGroup: row.statusGroup,
            reason: row.reason,
            count: Number(row.count ?? 0),
            action: "Switch to Debit Order",
          })),
          statuses: statusRows.map((row) => ({
            ...row,
            label: foxProStatusLabel(row.statusGroup),
          })),
          pagination: { page, limit, total: Number(countRow[0].n), totalPages: Math.ceil(Number(countRow[0].n) / limit) },
        },
      });
      return;
    }

    const nativeWhere: any = {};
    if (group && isFoxProStatusGroup(group)) {
      nativeWhere.status = { in: foxProGroupToNativeSalesStatus[group] ?? [] };
      // Promoted register rows retain NEW in storage for workflow compatibility,
      // but they are not newly captured operational sales.
      nativeWhere.OR = [
        { source: null },
        { source: { not: { startsWith: "HISTORICAL_REGISTER:" } } },
      ];
    }
    const operationalSourceWhere = {
      OR: [
        { source: null },
        { source: { not: { startsWith: "HISTORICAL_REGISTER:" } } },
      ],
    };
    const [nativeRows, nativeStatusRows, nativeTotal, historicalImported] = await Promise.all([
      prisma.sale.groupBy({
        by: ["status"],
        where: operationalSourceWhere,
        _count: { status: true },
      }),
      prisma.sale.findMany({
        where: nativeWhere,
        skip,
        take: limit,
        orderBy: { createdAt: "desc" },
        include: {
          client: { select: { firstName: true, lastName: true } },
          product: { select: { name: true, premiumAmount: true } },
          agent: { select: { firstName: true, lastName: true } },
        },
      }),
      prisma.sale.count({ where: nativeWhere }),
      prisma.sale.count({ where: { source: { startsWith: "HISTORICAL_REGISTER:" } } }),
    ]);
    const summaryMap = new Map<string, number>();
    const productMap = new Map<string, { productName: string; premiumAmount: number | null; count: number }>();
    const returnMap = new Map<string, { statusGroup: string; reason: string; count: number; action: string }>();
    for (const row of nativeRows) {
      const grouped = nativeSalesStatusToFoxProGroup[String(row.status)] ?? "new";
      summaryMap.set(grouped, (summaryMap.get(grouped) ?? 0) + row._count.status);
    }
    for (const sale of nativeStatusRows) {
      if (isHistoricalRegisterSource(sale.source)) continue;
      const productName = sale.product?.name ?? "Unknown";
      const premiumAmount = sale.premiumAmount === null ? null : Number(sale.premiumAmount);
      const productKey = `${productName}|${premiumAmount}`;
      const productRow = productMap.get(productKey) ?? { productName, premiumAmount, count: 0 };
      productRow.count += 1;
      productMap.set(productKey, productRow);
      const statusGroup = nativeSalesStatusToFoxProGroup[String(sale.status)] ?? "new";
      if (statusGroup === "repair" || statusGroup === "cancelled") {
        const reason = statusGroup === "repair" ? "Returned QA repair required" : "Returned client cancelled";
        const returnRow = returnMap.get(reason) ?? { statusGroup, reason, count: 0, action: "Switch to Debit Order" };
        returnRow.count += 1;
        returnMap.set(reason, returnRow);
      }
    }
    const summary = [...summaryMap.entries()].map(([statusGroup, count]) => ({
      group: statusGroup,
      label: foxProStatusLabel(statusGroup),
      count,
    }));
    res.json({
      success: true,
      data: {
        summary,
        historicalImported,
        productRows: [...productMap.values()].sort((a, b) => a.productName.localeCompare(b.productName)),
        returnRows: [...returnMap.values()].sort((a, b) => b.count - a.count),
        statuses: nativeStatusRows.map((sale) => {
          const statusGroup = nativeSalesStatusToFoxProGroup[String(sale.status)] ?? "new";
          return {
            id: sale.id,
            clientName: sale.client ? `${sale.client.firstName} ${sale.client.lastName}` : "Unknown",
            productName: sale.product?.name ?? "Unknown",
            agentName: saleAgentName(sale),
            source: sale.source,
            imported: isHistoricalRegisterSource(sale.source),
            rawStatus: String(sale.status),
            subStatus: "",
            statusGroup,
            label: foxProStatusLabel(statusGroup),
            lastOutcome: null,
            lastUpdated: sale.updatedAt,
            dateLoaded: sale.createdAt,
            syncedAt: sale.createdAt,
          };
        }),
        pagination: { page, limit, total: nativeTotal, totalPages: Math.ceil(nativeTotal / limit) },
      },
    });
  } catch (error) {
    console.error("Export status error:", error);
    res.status(500).json({ success: false, error: "An unexpected error occurred." });
  }
});

// ─── PUT /api/sales/:id/status ─────────────────────────────────────────────

router.put("/:id/status", async (req: AuthRequest, res: Response) => {
  try {
    const role = req.ambassador?.role;
    if (!role || !["ADMIN", "QA_OFFICER"].includes(role)) {
      res.status(403).json({ success: false, error: "Only admin or QA users can change sale status." });
      return;
    }
    const id = parseInt(req.params.id);

    if (isNaN(id)) {
      res.status(400).json({ success: false, error: "Invalid sale ID." });
      return;
    }

    const validation = updateSaleStatusSchema.safeParse(req.body);

    if (!validation.success) {
      res.status(400).json({
        success: false,
        error: "Validation failed",
        details: validation.error.flatten().fieldErrors,
      });
      return;
    }

    const existing = await prisma.sale.findUnique({
      where: { id },
      include: { policy: { select: { id: true, status: true } } },
    });

    if (!existing) {
      res.status(404).json({ success: false, error: "Sale not found." });
      return;
    }
    const nextStatus = validation.data.status;
    if (existing.policy && nextStatus !== existing.status) {
      res.status(409).json({
        success: false,
        error: `Sale #${id} is linked to policy #${existing.policy.id}. Change the policy status so sale and remuneration stay synchronized.`,
      });
      return;
    }
    const allowedTransitions: Record<string, string[]> = {
      NEW: ["QA_PENDING", "CANCELLED"],
      QA_PENDING: ["QA_APPROVED", "QA_REJECTED", "CANCELLED"],
      QA_APPROVED: ["CANCELLED"],
      QA_REJECTED: ["QA_PENDING", "CANCELLED"],
      ACTIVE: [],
      CANCELLED: [],
    };
    if (nextStatus !== existing.status && !allowedTransitions[existing.status]?.includes(nextStatus)) {
      res.status(409).json({
        success: false,
        error: `Sale status cannot change from ${existing.status} to ${nextStatus}.`,
      });
      return;
    }
    if (nextStatus === "ACTIVE" && existing.status !== "ACTIVE") {
      res.status(409).json({ success: false, error: "Activate the linked policy to confirm activation and create remuneration." });
      return;
    }

    const sale = await prisma.$transaction(async (tx) => {
      const updated = await tx.sale.update({
        where: { id },
        data: { status: nextStatus },
        include: {
          client: { select: { id: true, firstName: true, lastName: true } },
          product: { select: { id: true, name: true } },
          agent: { select: { id: true, firstName: true, lastName: true } },
        },
      });
      return updated;
    });

    await prisma.auditLog.create({
      data: {
        userId: String(req.ambassador!.id),
        action: "STATUS_CHANGE",
        entity: "Sale",
        entityId: String(id),
        details: { oldStatus: existing.status, newStatus: nextStatus },
        ipAddress: req.ip ?? null,
      },
    });

    res.json({ success: true, data: sale });
  } catch (error) {
    console.error("Update sale status error:", error);
    res.status(500).json({
      success: false,
      error: "An unexpected error occurred.",
    });
  }
});

// ─── PUT /api/sales/:id/agent — reassign a sale to another agent ───────────
// Admin / QA officer only. Pending commissions on the sale move with it;
// paid or cancelled commissions stay with the original agent.

router.put("/:id/agent", async (req: AuthRequest, res: Response) => {
  try {
    const id = parseInt(String(req.params.id));
    if (isNaN(id)) {
      res.status(400).json({ success: false, error: "Invalid sale ID." });
      return;
    }

    if (!(await canViewOperations(req.ambassador!.id))) {
      res.status(403).json({ success: false, error: "Only an admin or QA officer can reassign sales." });
      return;
    }

    const parsed = assignSaleAgentSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ success: false, error: validationErrorMessage(parsed.error.flatten().fieldErrors) });
      return;
    }

    const existing = await prisma.sale.findUnique({ where: { id }, select: { id: true, agentId: true } });
    if (!existing) {
      res.status(404).json({ success: false, error: "Sale not found." });
      return;
    }

    const resolved = await resolveSaleAgent(req, parsed.data.agentId);
    if (!resolved.ok) {
      res.status(resolved.status!).json({ success: false, error: resolved.error });
      return;
    }
    const newAgentId = resolved.agentId!;

    if (existing.agentId === newAgentId) {
      res.status(400).json({ success: false, error: "The sale is already assigned to that agent." });
      return;
    }

    const [sale, movedCommissions] = await prisma.$transaction([
      prisma.sale.update({
        where: { id },
        data: { agentId: newAgentId },
        include: { agent: { select: { id: true, firstName: true, lastName: true } } },
      }),
      prisma.commission.updateMany({
        where: { saleId: id, status: "PENDING", ambassadorId: existing.agentId },
        data: { ambassadorId: newAgentId },
      }),
    ]);

    await prisma.auditLog.create({
      data: {
        userId: String(req.ambassador!.id),
        action: "REASSIGN_AGENT",
        entity: "Sale",
        entityId: String(id),
        details: {
          fromAgentId: existing.agentId,
          toAgentId: newAgentId,
          reason: parsed.data.reason ?? null,
          pendingCommissionsMoved: movedCommissions.count,
        },
        ipAddress: req.ip ?? null,
      },
    });

    res.json({
      success: true,
      data: {
        id: sale.id,
        agentId: sale.agentId,
        agentName: `${sale.agent.firstName} ${sale.agent.lastName}`.trim(),
        pendingCommissionsMoved: movedCommissions.count,
      },
    });
  } catch (error) {
    console.error("Reassign sale agent error:", error);
    res.status(500).json({ success: false, error: "An unexpected error occurred." });
  }
});

// ─── GET /api/sales/campaigns ──────────────────────────────────────────────

router.get("/campaigns", async (req: AuthRequest, res: Response) => {
  try {
    const page = Math.max(1, parseInt(req.query.page as string) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 20));
    const skip = (page - 1) * limit;

    const [campaigns, total] = await Promise.all([
      prisma.salesCampaign.findMany({
        skip,
        take: limit,
        orderBy: { createdAt: "desc" },
        include: {
          _count: { select: { assignedAmbassadors: true } },
        },
      }),
      prisma.salesCampaign.count(),
    ]);

    res.json({
      success: true,
      data: {
        campaigns,
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.ceil(total / limit),
        },
      },
    });
  } catch (error) {
    console.error("List campaigns error:", error);
    res.status(500).json({
      success: false,
      error: "An unexpected error occurred.",
    });
  }
});

// ─── POST /api/sales/campaigns ─────────────────────────────────────────────

router.post("/campaigns", async (req: AuthRequest, res: Response) => {
  try {
    // Check admin role
    const ambassador = await prisma.ambassador.findUnique({
      where: { id: req.ambassador!.id },
      select: { role: true },
    });

    if (ambassador?.role !== "ADMIN") {
      res.status(403).json({
        success: false,
        error: "Only administrators can create campaigns.",
      });
      return;
    }

    const validation = createCampaignSchema.safeParse(req.body);

    if (!validation.success) {
      res.status(400).json({
        success: false,
        error: "Validation failed",
        details: validation.error.flatten().fieldErrors,
      });
      return;
    }

    const data = validation.data;

    const campaign = await prisma.salesCampaign.create({
      data: {
        name: data.name,
        description: data.description ?? null,
        startDate: new Date(data.startDate),
        endDate: data.endDate ? new Date(data.endDate) : null,
      },
    });

    res.status(201).json({ success: true, data: campaign });
  } catch (error) {
    console.error("Create campaign error:", error);
    res.status(500).json({
      success: false,
      error: "An unexpected error occurred.",
    });
  }
});

// ─── PUT /api/sales/campaigns/:id ──────────────────────────────────────────

router.put("/campaigns/:id", async (req: AuthRequest, res: Response) => {
  try {
    const id = parseInt(req.params.id);

    if (isNaN(id)) {
      res.status(400).json({ success: false, error: "Invalid campaign ID." });
      return;
    }

    // Check admin role
    const ambassador = await prisma.ambassador.findUnique({
      where: { id: req.ambassador!.id },
      select: { role: true },
    });

    if (ambassador?.role !== "ADMIN") {
      res.status(403).json({
        success: false,
        error: "Only administrators can update campaigns.",
      });
      return;
    }

    const validation = updateCampaignSchema.safeParse(req.body);

    if (!validation.success) {
      res.status(400).json({
        success: false,
        error: "Validation failed",
        details: validation.error.flatten().fieldErrors,
      });
      return;
    }

    const existing = await prisma.salesCampaign.findUnique({ where: { id } });

    if (!existing) {
      res.status(404).json({ success: false, error: "Campaign not found." });
      return;
    }

    const updateData: Record<string, unknown> = {};
    if (validation.data.name !== undefined) updateData.name = validation.data.name;
    if (validation.data.description !== undefined) updateData.description = validation.data.description;
    if (validation.data.startDate !== undefined) updateData.startDate = new Date(validation.data.startDate);
    if (validation.data.endDate !== undefined) updateData.endDate = validation.data.endDate ? new Date(validation.data.endDate) : null;
    if (validation.data.isActive !== undefined) updateData.isActive = validation.data.isActive;

    const campaign = await prisma.salesCampaign.update({
      where: { id },
      data: updateData,
    });

    res.json({ success: true, data: campaign });
  } catch (error) {
    console.error("Update campaign error:", error);
    res.status(500).json({
      success: false,
      error: "An unexpected error occurred.",
    });
  }
});

export default router;
