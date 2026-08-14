import { Router, Response } from "express";
import prisma from "../lib/prisma";
import {
  createWelcomePackSchema,
  recordSignatureSchema,
  requestCallbackSchema,
} from "../lib/validators";
import { authenticate, AuthRequest } from "../middleware/auth";
import { hasSyncTables } from "../lib/syncCheck";
import { startPdf, startPdfBuffer, finishPdf, addLetterPage, sectionHeading, keyValueTable, paragraph, formatRand, formatDate, COMPANY } from "../lib/pdf";
import { sendUltraMsgDocument } from "../integrations/ultramsg";

// PDF routes expose client PII — restrict to back-office roles
function requireBackOffice(req: AuthRequest, res: Response): boolean {
  const role = req.ambassador?.role;
  if (role !== "ADMIN" && role !== "QA_OFFICER") {
    res.status(403).json({ success: false, error: "You do not have permission to access this document." });
    return false;
  }
  return true;
}

// Canonical positive integer route/body ID (rejects "1junk", fractions, etc.)
function parseId(value: unknown): number | null {
  const s = String(value);
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

// Conservative ASCII allowlist for Content-Disposition filename components
function safeFilePart(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "");
  return cleaned || "document";
}

// ─── Shared PDF content renderers (used by download + WhatsApp send) ────────

type WelcomePackPdfData = {
  client: any;
  policy: any;
  product: any;
  dependants: { name: string; relationship: string | null; dateOfBirth: string | null }[];
};

async function loadWelcomePackPdfData(id: number): Promise<WelcomePackPdfData | null> {
  const pack = await prisma.welcomePack.findUnique({
    where: { id },
    include: { client: true, policy: { include: { product: true } } },
  });
  if (!pack) return null;
  const { client, policy } = pack;
  const product = policy.product;
  const sale = await prisma.sale.findFirst({
    where: { clientId: client.id, productId: product.id },
    orderBy: { createdAt: "desc" },
    include: { dependants: true },
  });
  return { client, policy, product, dependants: sale?.dependants ?? [] };
}

function renderWelcomePackPdf(doc: PDFKit.PDFDocument, data: WelcomePackPdfData) {
  const { client, policy, product, dependants } = data;
  paragraph(doc, `Dear ${client.title ? client.title + " " : ""}${client.firstName} ${client.lastName}`);
  paragraph(
    doc,
    `Congratulations on joining ${product.name}, offered to you by Vital Legal Services. LifeSaver was created by a team of passionate legal professionals, to protect and enforce the legal and human rights of the average South African. This unique family legal and labour advice and assistance programme offers authentic, valuable, everyday needed, inexpensive legal protection, via membership benefits and preferred legal services.`
  );
  paragraph(
    doc,
    "Herewith, please find your welcome package from Vital Legal Services, an Authorised Financial Services Provider FSP40817. Vital Legal Services is an independent Group Lifestyle Benefit Consultancy and Administrator, and will administer your LifeSaver membership."
  );

  sectionHeading(doc, "Your Details");
  keyValueTable(doc, [
    ["Full name", `${client.title ?? ""} ${client.firstName} ${client.lastName}`.trim()],
    ["ID number", client.idNumber],
    ["Cellphone", client.cellphone],
    ["Email", client.email ?? "—"],
    ["Address", [client.address1, client.address2, client.address3, client.addressCode].filter(Boolean).join(", ") || "—"],
    ["Province", client.province ? client.province.replace(/_/g, " ") : "—"],
  ]);

  sectionHeading(doc, "Your Policy");
  keyValueTable(doc, [
    ["Policy number", policy.policyNumber],
    ["Product", product.name],
    ["Status", policy.status],
    ["Monthly premium", formatRand(policy.premiumAmount.toString())],
    ["Start date", formatDate(policy.startDate)],
  ]);

  if (dependants.length > 0) {
    sectionHeading(doc, "Covered Dependants");
    keyValueTable(
      doc,
      dependants.map((d): [string, string] => [
        d.name,
        `${d.relationship ?? "Dependant"}${d.dateOfBirth ? " — born " + d.dateOfBirth : ""}`,
      ])
    );
  }

  sectionHeading(doc, "Enclosed You Will Find");
  paragraph(doc, "•  LifeSaver Information Brochure\n•  Record of Advice and Disclosure\n•  Statutory Notice\n•  This Welcome Letter");

  sectionHeading(doc, "Important Information");
  paragraph(
    doc,
    `NB! Please take note that all members are unique and valued at LifeSaver. Please make sure you have your ID number (${client.idNumber}) at hand when making use of any of the benefits under your membership — your ID number is your membership number.`
  );
  paragraph(
    doc,
    "Your premium is collected monthly by debit order or PERSAL deduction as arranged at the point of sale. Please ensure sufficient funds are available on your collection date to keep your cover active."
  );
  paragraph(
    doc,
    "You have a 31-day cooling-off period from the start date of your policy during which you may cancel and receive a full refund of premiums paid, provided no claim has been made."
  );
  paragraph(
    doc,
    `For further enquiries or more information, please do not hesitate to contact our Client Services Department on Tel No: ${COMPANY.phone} or email us at ${COMPANY.email}.`
  );
  paragraph(doc, `Kind regards,\n\n${COMPANY.signatory}\nAdministration Manager`);
}

function renderPremiumIncreasePdf(doc: PDFKit.PDFDocument, change: any) {
  const { policy } = change;
  const client = policy.client;
  const product = policy.product;
  const oldAmt = Number(change.oldAmount);
  const newAmt = Number(change.newAmount);
  const pct = oldAmt > 0 ? (((newAmt - oldAmt) / oldAmt) * 100).toFixed(1) : null;

  paragraph(doc, `Dear ${client.title ? client.title + " " : ""}${client.firstName} ${client.lastName},`);
  paragraph(
    doc,
    `We are writing to inform you of an adjustment to the monthly premium on your ${product.name} policy (${policy.policyNumber}), effective ${formatDate(change.effectiveDate)}.`
  );

  sectionHeading(doc, "Premium Change Details");
  keyValueTable(doc, [
    ["Policy number", policy.policyNumber],
    ["Product", product.name],
    ["Current monthly premium", formatRand(oldAmt)],
    ["New monthly premium", formatRand(newAmt)],
    ...(pct ? ([["Change", `${newAmt >= oldAmt ? "+" : ""}${pct}%`]] as [string, string][]) : []),
    ["Effective date", formatDate(change.effectiveDate)],
    ...(change.reason ? ([["Reason", change.reason]] as [string, string][]) : []),
  ]);

  sectionHeading(doc, "What This Means For You");
  paragraph(
    doc,
    `THEREFORE, your ${product.name} premium will increase from ${formatRand(oldAmt)} per month to ${formatRand(newAmt)} per month as from ${formatDate(change.effectiveDate)}. No action is required from you — your debit order or PERSAL deduction will be updated automatically.`
  );
  paragraph(
    doc,
    `It has become necessary to apply this premium adjustment in order to successfully continue to provide our services and the benefits under your policy, as underwritten by ${COMPANY.underwriter}. Should you wish to make enquiries, or have questions regarding this premium increase, please do not hesitate to contact our offices on ${COMPANY.phone} or ${COMPANY.email}.`
  );
  paragraph(doc, `Kind Regards,\n\n${COMPANY.signatory}\n${COMPANY.signatoryRole}`);
}

// ─── Sync-table (FoxPro) fallbacks — list endpoints expose sync IDs when
// sync tables exist, so document routes must resolve the same records ───────

type SyncWelcomePackData = {
  firstName: string | null;
  lastName: string | null;
  phone: string | null;
  productName: string;
  idNumber: string | null;
  sentDate: Date | null;
};

async function loadSyncWelcomePackData(id: number): Promise<SyncWelcomePackData | null> {
  const rows = await prisma.$queryRawUnsafe<any[]>(
    `SELECT p."MobileNumber" as phone, p."ProductEndPoint" as endpoint, p."Date" as sent_date,
            sd."FirstName" as first_name, sd."LastName" as last_name,
            sd."ProductName" as product_name, sd."IDNumber" as id_number
     FROM sync_welcome_pack_history p
     LEFT JOIN sync_sales_data sd ON sd."CellPhone" = '0' || SUBSTRING(p."MobileNumber", 3)
     WHERE p._sync_id = $1
     LIMIT 1`,
    id
  );
  // Tri-state contract: null = no sync row exists (caller may fall back to a
  // native record); a returned row may still have phone: null, which callers
  // MUST treat as a validation failure — never as a trigger for fallback.
  const r = rows[0];
  if (!r) return null;
  return {
    firstName: r.first_name ?? null,
    lastName: r.last_name ?? null,
    phone: r.phone ?? null,
    productName: r.product_name ?? r.endpoint ?? "your Lifesaver product",
    idNumber: r.id_number ?? null,
    sentDate: r.sent_date ? new Date(r.sent_date) : null,
  };
}

function renderSyncWelcomePackPdf(doc: PDFKit.PDFDocument, d: SyncWelcomePackData) {
  const name = [d.firstName, d.lastName].filter(Boolean).join(" ") || "Valued Client";
  paragraph(doc, `Dear ${name}`);
  paragraph(
    doc,
    `Congratulations on joining ${d.productName}, offered to you by Vital Legal Services. LifeSaver was created by a team of passionate legal professionals, to protect and enforce the legal and human rights of the average South African. This unique family legal and labour advice and assistance programme offers authentic, valuable, everyday needed, inexpensive legal protection, via membership benefits and preferred legal services.`
  );
  paragraph(
    doc,
    "Herewith, please find your welcome package from Vital Legal Services, an Authorised Financial Services Provider FSP40817. Vital Legal Services is an independent Group Lifestyle Benefit Consultancy and Administrator, and will administer your LifeSaver membership."
  );

  sectionHeading(doc, "Your Details");
  keyValueTable(doc, [
    ["Full name", name],
    ...(d.idNumber ? ([["ID number", d.idNumber]] as [string, string][]) : []),
    ["Cellphone", d.phone ?? "—"],
    ["Product", d.productName],
    ...(d.sentDate ? ([["Welcome pack sent", formatDate(d.sentDate)]] as [string, string][]) : []),
  ]);

  sectionHeading(doc, "Enclosed You Will Find");
  paragraph(doc, "•  LifeSaver Information Brochure\n•  Record of Advice and Disclosure\n•  Statutory Notice\n•  This Welcome Letter");

  sectionHeading(doc, "Important Information");
  paragraph(
    doc,
    `NB! Please take note that all members are unique and valued at LifeSaver. Please make sure you have your ID number${d.idNumber ? ` (${d.idNumber})` : ""} at hand when making use of any of the benefits under your membership — your ID number is your membership number.`
  );
  paragraph(
    doc,
    "Your premium is collected monthly by debit order or PERSAL deduction as arranged at the point of sale. Please ensure sufficient funds are available on your collection date to keep your cover active."
  );
  paragraph(
    doc,
    `For further enquiries or more information, please do not hesitate to contact our Client Services Department on Tel No: ${COMPANY.phone} or email us at ${COMPANY.email}.`
  );
  paragraph(doc, `Kind regards,\n\n${COMPANY.signatory}\nAdministration Manager`);
}

type SyncPremiumChangeData = {
  firstName: string | null;
  lastName: string | null;
  phone: string | null;
  productName: string;
  memberId: string | null;
  oldAmount: number;
  newAmount: number;
  effectiveDate: Date | null;
};

async function loadSyncPremiumChangeData(id: number): Promise<SyncPremiumChangeData | null> {
  const rows = await prisma.$queryRawUnsafe<any[]>(
    `SELECT pu."MemberId" as member_id, pu."ProductName" as product_name,
            CASE WHEN pu."PremiumValue"::text ~ '^[0-9]+$' THEN pu."PremiumValue"::numeric / 100 ELSE 0 END as new_amount,
            COALESCE((SELECT CASE WHEN sp."Amount" ~ '^[0-9]+(\\.[0-9]+)?$' THEN sp."Amount"::numeric ELSE NULL END
              FROM sync_sagepay_transactions sp WHERE sp."IdNumber" = pu."MemberId" AND sp."Amount" IS NOT NULL AND sp."Amount" != '' LIMIT 1),
              CASE WHEN pu."PremiumValue"::text ~ '^[0-9]+$' AND pu."PremiumValue"::integer > 0 THEN ROUND((pu."PremiumValue"::numeric / 100) * 0.88, 2) ELSE 0 END
            ) as old_amount,
            COALESCE(pu."DateInserted"::text, pu._synced_at::text) as effective_date,
            sd."FirstName" as first_name, sd."LastName" as last_name, sd."CellPhone" as phone
     FROM sync_premium_updates pu
     LEFT JOIN sync_sales_data sd ON sd."IDNumber" = pu."MemberId"
     WHERE pu._sync_id = $1
     LIMIT 1`,
    id
  );
  const r = rows[0];
  if (!r) return null;
  return {
    firstName: r.first_name ?? null,
    lastName: r.last_name ?? null,
    phone: r.phone ?? null,
    productName: r.product_name ?? "your Lifesaver product",
    memberId: r.member_id ?? null,
    oldAmount: Number(r.old_amount ?? 0),
    newAmount: Number(r.new_amount ?? 0),
    effectiveDate: r.effective_date ? new Date(r.effective_date) : null,
  };
}

function renderSyncPremiumIncreasePdf(doc: PDFKit.PDFDocument, d: SyncPremiumChangeData) {
  const name = [d.firstName, d.lastName].filter(Boolean).join(" ") || "Valued Client";
  const pct = d.oldAmount > 0 ? (((d.newAmount - d.oldAmount) / d.oldAmount) * 100).toFixed(1) : null;

  paragraph(doc, `Dear ${name},`);
  paragraph(
    doc,
    `We are writing to inform you of an adjustment to the monthly premium on your ${d.productName} membership, effective ${formatDate(d.effectiveDate)}.`
  );

  sectionHeading(doc, "Premium Change Details");
  keyValueTable(doc, [
    ...(d.memberId ? ([["Member ID", d.memberId]] as [string, string][]) : []),
    ["Product", d.productName],
    ["Current monthly premium", formatRand(d.oldAmount)],
    ["New monthly premium", formatRand(d.newAmount)],
    ...(pct ? ([["Change", `${d.newAmount >= d.oldAmount ? "+" : ""}${pct}%`]] as [string, string][]) : []),
    ["Effective date", formatDate(d.effectiveDate)],
  ]);

  sectionHeading(doc, "What This Means For You");
  paragraph(
    doc,
    `THEREFORE, your ${d.productName} premium will increase from ${formatRand(d.oldAmount)} per month to ${formatRand(d.newAmount)} per month as from ${formatDate(d.effectiveDate)}. No action is required from you — your debit order or PERSAL deduction will be updated automatically.`
  );
  paragraph(
    doc,
    `It has become necessary to apply this premium adjustment in order to successfully continue to provide our services and the benefits under your policy, as underwritten by ${COMPANY.underwriter}. Should you wish to make enquiries, or have questions regarding this premium increase, please do not hesitate to contact our offices on ${COMPANY.phone} or ${COMPANY.email}.`
  );
  paragraph(doc, `Kind Regards,\n\n${COMPANY.signatory}\n${COMPANY.signatoryRole}`);
}

type SyncInterimClient = {
  title: string | null;
  firstName: string | null;
  lastName: string | null;
  cellphone: string | null;
  idNumber: string | null;
};

async function loadSyncInterimClient(id: number): Promise<SyncInterimClient | null> {
  const rows = await prisma.$queryRawUnsafe<any[]>(
    `SELECT "Title" as title, "FirstName" as first_name, "LastName" as last_name,
            "CellPhone" as cellphone, "IDNumber" as id_number
     FROM sync_sales_data WHERE _sync_id = $1 LIMIT 1`,
    id
  );
  const r = rows[0];
  if (!r) return null;
  return {
    title: r.title ?? null,
    firstName: r.first_name ?? null,
    lastName: r.last_name ?? null,
    cellphone: r.cellphone ?? null,
    idNumber: r.id_number ?? null,
  };
}

function renderInterimCommsPdf(doc: PDFKit.PDFDocument, client: any, body: string) {
  paragraph(doc, `Dear ${client.title ? client.title + " " : ""}${client.firstName} ${client.lastName},`);
  for (const para of body.split(/\n{2,}|\r\n{2,}/)) {
    const text = para.trim();
    if (text) paragraph(doc, text);
  }
  paragraph(
    doc,
    `If you have any questions about this communication, please contact our Client Services Department on Tel No: ${COMPANY.phone} or email us at ${COMPANY.email}.`
  );
  paragraph(doc, `Kind regards,\n\n${COMPANY.signatory}\n${COMPANY.signatoryRole}`);
}

const router = Router();

// All routes require authentication
router.use(authenticate);

// ─── GET /api/documents/welcome-pack ──────────────────────────────────────

router.get("/welcome-pack", async (req: AuthRequest, res: Response) => {
  try {
    const page = Math.max(1, parseInt(req.query.page as string) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 20));
    const skip = (page - 1) * limit;

    const syncAvailable = await hasSyncTables();

    if (syncAvailable) {
      const [rows, countRow] = await Promise.all([
        prisma.$queryRawUnsafe<any[]>(
          `WITH paged AS (
             SELECT _sync_id, _synced_at, "MobileNumber", "ProductEndPoint", "SmartbillState", "Date",
                    '0' || SUBSTRING("MobileNumber", 3) AS local_phone
             FROM sync_welcome_pack_history
             ORDER BY "Date" DESC NULLS LAST LIMIT $1 OFFSET $2
           )
           SELECT p._sync_id::integer as id, sd._sync_id::integer as "clientId",
             COALESCE(CONCAT(sd."FirstName", ' ', sd."LastName"), p."MobileNumber") as "clientName",
             0 as "productId",
             COALESCE(p."ProductEndPoint", sd."ProductName", 'Unknown') as "productName",
             CASE WHEN p."SmartbillState" ILIKE '%sign%' THEN 'signed'
                  WHEN p."SmartbillState" ILIKE '%view%' OR p."SmartbillState" ILIKE '%open%' THEN 'viewed' ELSE 'sent' END as status,
             p."Date" as "sentAt", NULL::timestamptz as "viewedAt", NULL::timestamptz as "signedAt",
             NULL::text as "downloadUrl", p._synced_at as "createdAt"
           FROM paged p LEFT JOIN sync_sales_data sd ON sd."CellPhone" = p.local_phone`,
          limit, skip
        ),
        prisma.$queryRawUnsafe<[{ n: bigint }]>(`SELECT COUNT(*) as n FROM sync_welcome_pack_history`),
      ]);
      const total = Number(countRow[0].n);
      return res.json({ success: true, data: { documents: rows, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } } });
    }

    // Native Prisma path — use minimal select to avoid schema mismatch
    const [docs, total] = await Promise.all([
      prisma.welcomePack.findMany({
        skip, take: limit,
        orderBy: { createdAt: "desc" },
        select: { id: true, clientId: true, status: true, sentAt: true, viewedAt: true, signedAt: true, createdAt: true,
          client: { select: { firstName: true, lastName: true } } },
      }),
      prisma.welcomePack.count(),
    ]);
    const rows = (docs as any[]).map((d) => ({
      id: d.id,
      clientId: d.clientId,
      clientName: d.client ? `${d.client.firstName} ${d.client.lastName}` : "Unknown",
      productId: 0,
      productName: "Unknown",
      status: d.status?.toLowerCase() ?? "sent",
      sentAt: d.sentAt, viewedAt: d.viewedAt, signedAt: d.signedAt,
      downloadUrl: null, createdAt: d.createdAt,
    }));
    res.json({ success: true, data: { documents: rows, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } } });
  } catch (error) {
    console.error("List documents error:", error);
    res.status(500).json({ success: false, error: "An unexpected error occurred." });
  }
});

// ─── POST /api/documents/welcome-pack ──────────────────────────────────────

router.post("/welcome-pack", async (req: AuthRequest, res: Response) => {
  try {
    const validation = createWelcomePackSchema.safeParse(req.body);

    if (!validation.success) {
      res.status(400).json({
        success: false,
        error: "Validation failed",
        details: validation.error.flatten().fieldErrors,
      });
      return;
    }

    const { clientId, policyId, templateName, type } = validation.data;

    // Verify client and policy exist and are linked
    const policy = await prisma.policy.findUnique({
      where: { id: policyId },
      include: {
        client: { select: { id: true, firstName: true, lastName: true } },
        product: { select: { id: true, name: true } },
      },
    });

    if (!policy) {
      res.status(404).json({ success: false, error: "Policy not found." });
      return;
    }

    if (policy.clientId !== clientId) {
      res.status(400).json({
        success: false,
        error: "The policy does not belong to the specified client.",
      });
      return;
    }

    const welcomePack = await prisma.welcomePack.create({
      data: {
        clientId,
        policyId,
        type: type || "HTML",
        templateName: templateName || "default",
        sentAt: new Date(),
        status: "SENT",
      },
      include: {
        client: { select: { id: true, firstName: true, lastName: true } },
        policy: {
          select: {
            id: true,
            policyNumber: true,
            product: { select: { id: true, name: true } },
          },
        },
      },
    });

    await prisma.auditLog.create({
      data: {
        userId: String(req.ambassador!.id),
        action: "CREATE",
        entity: "WelcomePack",
        entityId: String(welcomePack.id),
        details: { clientId, policyId, templateName },
        ipAddress: req.ip ?? null,
      },
    });

    res.status(201).json({ success: true, data: welcomePack });
  } catch (error) {
    console.error("Generate welcome pack error:", error);
    res.status(500).json({
      success: false,
      error: "An unexpected error occurred.",
    });
  }
});

// ─── GET /api/documents/welcome-pack/:id ───────────────────────────────────

router.get("/welcome-pack/:id", async (req: AuthRequest, res: Response) => {
  try {
    const id = parseInt(req.params.id);

    if (isNaN(id)) {
      res.status(400).json({ success: false, error: "Invalid welcome pack ID." });
      return;
    }

    const welcomePack = await prisma.welcomePack.findUnique({
      where: { id },
      include: {
        client: true,
        policy: {
          include: {
            product: true,
          },
        },
        documentViews: {
          orderBy: { viewedAt: "desc" },
          take: 10,
        },
        eSignatures: {
          orderBy: { signedAt: "desc" },
          take: 5,
        },
      },
    });

    if (!welcomePack) {
      res.status(404).json({ success: false, error: "Welcome pack not found." });
      return;
    }

    // Return the welcome pack data (in a real system, this could render HTML)
    res.json({ success: true, data: welcomePack });
  } catch (error) {
    console.error("Get welcome pack error:", error);
    res.status(500).json({
      success: false,
      error: "An unexpected error occurred.",
    });
  }
});

// ─── GET /api/documents/welcome-pack/:id/pdf ───────────────────────────────

router.get("/welcome-pack/:id/pdf", async (req: AuthRequest, res: Response) => {
  try {
    if (!requireBackOffice(req, res)) return;
    const id = parseId(req.params.id);
    if (id === null) {
      res.status(400).json({ success: false, error: "Invalid welcome pack ID." });
      return;
    }

    // Try the sync source first (list serves sync IDs when tables exist), then native
    const syncData = (await hasSyncTables()) ? await loadSyncWelcomePackData(id) : null;
    if (syncData) {
      const doc = startPdf(
        res,
        { title: "Welcome Pack — New Client", reference: syncData.idNumber ?? undefined },
        `WelcomePack_${safeFilePart(syncData.lastName ?? String(id))}.pdf`
      );
      renderSyncWelcomePackPdf(doc, syncData);
      finishPdf(doc);
      return;
    }

    const data = await loadWelcomePackPdfData(id);
    if (!data) {
      res.status(404).json({ success: false, error: "Welcome pack not found." });
      return;
    }

    const doc = startPdf(
      res,
      { title: "Welcome Pack — New Client", reference: data.policy.policyNumber },
      `WelcomePack_${safeFilePart(data.policy.policyNumber)}.pdf`
    );
    renderWelcomePackPdf(doc, data);
    finishPdf(doc);
  } catch (error) {
    console.error("Welcome pack PDF error:", error);
    if (!res.headersSent) {
      res.status(500).json({ success: false, error: "An unexpected error occurred." });
    } else {
      res.end();
    }
  }
});

// ─── GET /api/documents/premium-increase/:id/pdf ───────────────────────────

router.get("/premium-increase/:id/pdf", async (req: AuthRequest, res: Response) => {
  try {
    if (!requireBackOffice(req, res)) return;
    const id = parseId(req.params.id);
    if (id === null) {
      res.status(400).json({ success: false, error: "Invalid premium change ID." });
      return;
    }

    // Source resolution: an explicit ?source=native|sync (set by the merged
    // list, whose IDs can collide across sources) pins the lookup; otherwise
    // keep the legacy sync-first behavior, then native fallback.
    const source = req.query.source === "native" ? "native" : req.query.source === "sync" ? "sync" : "auto";
    const syncData =
      source !== "native" && (await hasSyncTables()) ? await loadSyncPremiumChangeData(id) : null;
    if (syncData) {
      const doc = startPdf(
        res,
        { title: "Premium Adjustment Notice", reference: syncData.memberId ?? undefined },
        `PremiumIncrease_${safeFilePart(syncData.memberId ?? String(id))}.pdf`
      );
      renderSyncPremiumIncreasePdf(doc, syncData);
      finishPdf(doc);
      return;
    }
    if (source === "sync") {
      res.status(404).json({ success: false, error: "Premium change not found." });
      return;
    }

    const change = await prisma.premiumChange.findUnique({
      where: { id },
      include: {
        policy: { include: { client: true, product: true } },
      },
    });

    if (!change) {
      res.status(404).json({ success: false, error: "Premium change not found." });
      return;
    }

    const doc = startPdf(
      res,
      { title: "Premium Adjustment Notice", reference: change.policy.policyNumber },
      `PremiumIncrease_${safeFilePart(change.policy.policyNumber)}.pdf`
    );
    renderPremiumIncreasePdf(doc, change);
    finishPdf(doc);
  } catch (error) {
    console.error("Premium increase PDF error:", error);
    if (!res.headersSent) {
      res.status(500).json({ success: false, error: "An unexpected error occurred." });
    } else {
      res.end();
    }
  }
});

// ─── POST /api/documents/premium-increase/batch ─────────────────────────────
// Product-wide premium update: creates a PremiumChange per affected (active)
// policy and streams one combined PDF with a letter per policy. Policies are
// loaded in chunks and the PDF is streamed, so large counts do not time out.

const BATCH_CHUNK = 200;

router.post("/premium-increase/batch", async (req: AuthRequest, res: Response) => {
  try {
    if (!requireBackOffice(req, res)) return;

    const { productId: rawProductId, newAmount: rawNewAmount, effectiveDate: rawDate, reason: rawReason } = req.body ?? {};
    const productId = parseId(rawProductId);
    const newAmount = Number(rawNewAmount);
    const effectiveDate = typeof rawDate === "string" ? new Date(rawDate) : null;
    const reason = typeof rawReason === "string" && rawReason.trim() ? rawReason.trim().slice(0, 500) : null;

    if (productId === null || !Number.isFinite(newAmount) || newAmount <= 0 || !effectiveDate || isNaN(effectiveDate.getTime())) {
      res.status(400).json({
        success: false,
        error: "productId (positive integer), newAmount (positive number) and effectiveDate (date) are required.",
      });
      return;
    }

    const product = await prisma.product.findUnique({ where: { id: productId } });
    if (!product) {
      res.status(404).json({ success: false, error: "Product not found." });
      return;
    }

    const affected = await prisma.policy.count({ where: { productId, status: "ACTIVE" } });
    if (affected === 0) {
      res.status(400).json({ success: false, error: "This product has no active policies to generate letters for." });
      return;
    }

    // Audit before streaming (we cannot send JSON after headers are out)
    await prisma.auditLog.create({
      data: {
        userId: String(req.ambassador!.id),
        action: "GENERATE_BATCH_LETTERS",
        entity: "PremiumChange",
        entityId: `product-${productId}`,
        details: { productId, productName: product.name, newAmount, effectiveDate: effectiveDate.toISOString(), affected },
        ipAddress: req.ip ?? null,
      },
    });

    const meta = { title: "Premium Adjustment Notice", reference: product.name };
    const doc = startPdf(res, meta, `PremiumIncrease_${safeFilePart(product.code)}_all.pdf`);

    let cursor: number | undefined;
    let first = true;
    let created = 0;
    let reused = 0;

    // Chunked cursor pagination keeps memory flat for large policy counts
    for (;;) {
      const policies = await prisma.policy.findMany({
        where: { productId, status: "ACTIVE" },
        include: { client: true, product: true },
        orderBy: { id: "asc" },
        take: BATCH_CHUNK,
        ...(cursor !== undefined ? { cursor: { id: cursor }, skip: 1 } : {}),
      });
      if (policies.length === 0) break;
      cursor = policies[policies.length - 1].id;

      for (const policy of policies) {
        // Reuse an existing pending change rather than stacking duplicates
        let change = await prisma.premiumChange.findFirst({
          where: { policyId: policy.id, status: "PENDING" },
        });
        if (change) {
          reused++;
        } else {
          change = await prisma.premiumChange.create({
            data: {
              policyId: policy.id,
              oldAmount: policy.premiumAmount,
              newAmount,
              reason,
              effectiveDate,
            },
          });
          created++;
        }

        if (!first) addLetterPage(doc, { ...meta, reference: policy.policyNumber });
        first = false;
        renderPremiumIncreasePdf(doc, { ...change, policy });
      }
    }

    finishPdf(doc);
    console.log(`Batch premium letters: product=${productId} affected=${affected} created=${created} reused=${reused}`);
  } catch (error) {
    console.error("Batch premium letters error:", error);
    if (!res.headersSent) {
      res.status(500).json({ success: false, error: "An unexpected error occurred." });
    } else {
      res.destroy();
    }
  }
});

// ─── GET /api/documents/premium-increase/letters.pdf ────────────────────────
// Combined PDF of every premium change letter currently listed — uses the
// FoxPro sync source when sync tables exist, otherwise native records.

router.get("/premium-increase/letters.pdf", async (req: AuthRequest, res: Response) => {
  try {
    if (!requireBackOffice(req, res)) return;

    const meta = { title: "Premium Adjustment Notice" };
    const syncAvailable = await hasSyncTables();

    // Aggregate BOTH sources: sync (FoxPro) rows when the tables exist, plus
    // native PremiumChange records (e.g. created by the batch endpoint) — so
    // batch-created letters remain retrievable in sync-enabled environments.
    const syncCount = syncAvailable
      ? Number(
          (
            await prisma.$queryRawUnsafe<[{ n: bigint }]>(
              `SELECT COUNT(*) as n FROM sync_premium_updates WHERE "PremiumValue"::text ~ '^[0-9]+$' AND "PremiumValue"::integer > 0`
            )
          )[0].n
        )
      : 0;
    const nativeCount = await prisma.premiumChange.count();

    if (syncCount + nativeCount === 0) {
      res.status(400).json({ success: false, error: "There are no premium change records to generate letters for." });
      return;
    }

    const doc = startPdf(res, meta, "PremiumIncrease_all.pdf");
    let first = true;

    if (syncCount > 0) {
      let cursor = 0;
      for (;;) {
        const ids = await prisma.$queryRawUnsafe<{ id: number }[]>(
          `SELECT _sync_id::integer as id FROM sync_premium_updates
           WHERE _sync_id > $1 AND "PremiumValue"::text ~ '^[0-9]+$' AND "PremiumValue"::integer > 0
           ORDER BY _sync_id ASC LIMIT $2`,
          cursor, BATCH_CHUNK
        );
        if (ids.length === 0) break;
        cursor = ids[ids.length - 1].id;
        for (const { id } of ids) {
          const d = await loadSyncPremiumChangeData(id);
          if (!d) continue;
          if (!first) addLetterPage(doc, { ...meta, reference: d.memberId ?? undefined });
          first = false;
          renderSyncPremiumIncreasePdf(doc, d);
        }
      }
    }

    if (nativeCount > 0) {
      let cursor: number | undefined;
      for (;;) {
        const changes = await prisma.premiumChange.findMany({
          include: { policy: { include: { client: true, product: true } } },
          orderBy: { id: "asc" },
          take: BATCH_CHUNK,
          ...(cursor !== undefined ? { cursor: { id: cursor }, skip: 1 } : {}),
        });
        if (changes.length === 0) break;
        cursor = changes[changes.length - 1].id;
        for (const change of changes) {
          if (!first) addLetterPage(doc, { ...meta, reference: change.policy.policyNumber });
          first = false;
          renderPremiumIncreasePdf(doc, change);
        }
      }
    }

    finishPdf(doc);
  } catch (error) {
    console.error("Combined premium letters error:", error);
    if (!res.headersSent) {
      res.status(500).json({ success: false, error: "An unexpected error occurred." });
    } else {
      res.destroy();
    }
  }
});

// ─── POST /api/documents/interim-comms/pdf ─────────────────────────────────

router.post("/interim-comms/pdf", async (req: AuthRequest, res: Response) => {
  try {
    if (!requireBackOffice(req, res)) return;
    const { clientId: rawClientId, subject: rawSubject, body: rawBody } = req.body ?? {};

    const clientId = parseId(rawClientId);
    const subject = typeof rawSubject === "string" ? rawSubject.trim() : "";
    const body = typeof rawBody === "string" ? rawBody.trim() : "";

    if (clientId === null || !subject || !body) {
      res.status(400).json({
        success: false,
        error: "clientId (positive integer), subject (string) and body (string) are required.",
      });
      return;
    }
    if (subject.length > 200 || body.length > 10000) {
      res.status(400).json({ success: false, error: "Subject or body is too long." });
      return;
    }

    // Try the sync source first (clients list serves sync IDs when tables exist), then native
    const syncClient = (await hasSyncTables()) ? await loadSyncInterimClient(clientId) : null;
    if (syncClient) {
      await prisma.auditLog.create({
        data: {
          userId: String(req.ambassador!.id),
          action: "GENERATE_PDF",
          entity: "SyncInterimComms",
          entityId: String(clientId),
          details: { clientId, subject },
          ipAddress: req.ip ?? null,
        },
      });

      const doc = startPdf(
        res,
        { title: subject, reference: syncClient.idNumber ?? undefined },
        `InterimComms_${safeFilePart(syncClient.lastName ?? String(clientId))}_${clientId}.pdf`
      );
      renderInterimCommsPdf(doc, syncClient, body);
      finishPdf(doc);
      return;
    }

    const client = await prisma.client.findUnique({
      where: { id: clientId },
      include: {
        policies: {
          where: { status: "ACTIVE" },
          include: { product: true },
          orderBy: { startDate: "desc" },
          take: 1,
        },
      },
    });

    if (!client) {
      res.status(404).json({ success: false, error: "Client not found." });
      return;
    }

    const policy = client.policies[0];

    // Perform fallible DB work before opening the response stream
    await prisma.auditLog.create({
      data: {
        userId: String(req.ambassador!.id),
        action: "GENERATE_PDF",
        entity: "InterimComms",
        entityId: String(client.id),
        details: { clientId, subject },
        ipAddress: req.ip ?? null,
      },
    });

    const doc = startPdf(
      res,
      { title: subject, reference: policy?.policyNumber },
      `InterimComms_${safeFilePart(client.lastName)}_${client.id}.pdf`
    );
    renderInterimCommsPdf(doc, client, body);
    finishPdf(doc);
  } catch (error) {
    console.error("Interim comms PDF error:", error);
    if (!res.headersSent) {
      res.status(500).json({ success: false, error: "An unexpected error occurred." });
    } else {
      res.end();
    }
  }
});

// ─── WhatsApp sending ───────────────────────────────────────────────────────

async function recordWhatsAppSend(
  req: AuthRequest,
  entity: string,
  entityId: number | string,
  clientId: number,
  phone: string,
  sent: boolean,
  error?: string
) {
  try {
    await prisma.auditLog.create({
      data: {
        userId: String(req.ambassador!.id),
        action: sent ? "SEND_WHATSAPP" : "SEND_WHATSAPP_FAILED",
        entity,
        entityId: String(entityId).slice(0, 100),
        details: { clientId, phone, ...(error ? { error } : {}) },
        ipAddress: req.ip ?? null,
      },
    });
  } catch (auditErr) {
    // Never let audit-log persistence mask the primary result
    console.error("Failed to record WhatsApp send audit event:", auditErr);
  }
}

// POST /api/documents/welcome-pack/:id/send-whatsapp
router.post("/welcome-pack/:id/send-whatsapp", async (req: AuthRequest, res: Response) => {
  try {
    if (!requireBackOffice(req, res)) return;
    const id = parseId(req.params.id);
    if (id === null) {
      await recordWhatsAppSend(req, "WelcomePack", String(req.params.id ?? ""), 0, "", false, "Invalid welcome pack ID.");
      res.status(400).json({ success: false, error: "Invalid welcome pack ID." });
      return;
    }

    // The list endpoint serves sync IDs when sync tables exist, so try the
    // sync source first, then fall back to a native record with that ID.
    const syncData = (await hasSyncTables()) ? await loadSyncWelcomePackData(id) : null;
    if (syncData) {
      if (!syncData.phone) {
        await recordWhatsAppSend(req, "SyncWelcomePack", id, 0, "", false, "No cellphone number on record for this welcome pack.");
        res.status(400).json({ success: false, error: "This welcome pack has no cellphone number on record." });
        return;
      }
      const { doc, done } = startPdfBuffer({ title: "Welcome Pack — New Client", reference: syncData.idNumber ?? undefined });
      renderSyncWelcomePackPdf(doc, syncData);
      finishPdf(doc);
      const pdf = await done;

      const result = await sendUltraMsgDocument(
        syncData.phone,
        `WelcomePack_${safeFilePart(syncData.lastName ?? String(id))}.pdf`,
        pdf,
        `Hi ${syncData.firstName ?? "there"}, please find your Lifesaver welcome pack attached.`
      );

      await recordWhatsAppSend(req, "SyncWelcomePack", id, 0, syncData.phone, result.sent, result.error);

      if (!result.sent) {
        res.status(result.configured ? 502 : 503).json({ success: false, error: result.error ?? "WhatsApp send failed." });
        return;
      }
      res.json({ success: true, data: { sent: true, phone: result.phone } });
      return;
    }

    const data = await loadWelcomePackPdfData(id);
    if (!data) {
      await recordWhatsAppSend(req, "WelcomePack", id, 0, "", false, "Welcome pack not found.");
      res.status(404).json({ success: false, error: "Welcome pack not found." });
      return;
    }
    if (!data.client.cellphone) {
      await recordWhatsAppSend(req, "WelcomePack", id, data.client.id, "", false, "No cellphone number on record.");
      res.status(400).json({ success: false, error: "This client has no cellphone number on record." });
      return;
    }

    const { doc, done } = startPdfBuffer({ title: "Welcome Pack — New Client", reference: data.policy.policyNumber });
    renderWelcomePackPdf(doc, data);
    finishPdf(doc);
    const pdf = await done;

    const result = await sendUltraMsgDocument(
      data.client.cellphone,
      `WelcomePack_${safeFilePart(data.policy.policyNumber)}.pdf`,
      pdf,
      `Hi ${data.client.firstName}, please find your Lifesaver welcome pack for policy ${data.policy.policyNumber} attached.`
    );

    await recordWhatsAppSend(req, "WelcomePack", id, data.client.id, data.client.cellphone, result.sent, result.error);

    if (!result.sent) {
      res.status(result.configured ? 502 : 503).json({ success: false, error: result.error ?? "WhatsApp send failed." });
      return;
    }

    // Mark the pack as sent now
    await prisma.welcomePack.update({ where: { id }, data: { status: "SENT", sentAt: new Date() } });

    res.json({ success: true, data: { sent: true, phone: result.phone } });
  } catch (error) {
    console.error("Welcome pack WhatsApp send error:", error);
    await recordWhatsAppSend(req, "WelcomePack", String(req.params.id ?? ""), 0, "", false, "Unexpected server error.");
    if (!res.headersSent) res.status(500).json({ success: false, error: "An unexpected error occurred." });
  }
});

// POST /api/documents/premium-increase/:id/send-whatsapp
router.post("/premium-increase/:id/send-whatsapp", async (req: AuthRequest, res: Response) => {
  try {
    if (!requireBackOffice(req, res)) return;
    const id = parseId(req.params.id);
    if (id === null) {
      await recordWhatsAppSend(req, "PremiumChange", String(req.params.id ?? ""), 0, "", false, "Invalid premium change ID.");
      res.status(400).json({ success: false, error: "Invalid premium change ID." });
      return;
    }

    // Source resolution: an explicit ?source=native|sync (set by the merged
    // list, whose IDs can collide across sources) pins the lookup; otherwise
    // keep the legacy sync-first behavior, then native fallback.
    const source = req.query.source === "native" ? "native" : req.query.source === "sync" ? "sync" : "auto";
    const syncData =
      source !== "native" && (await hasSyncTables()) ? await loadSyncPremiumChangeData(id) : null;
    if (syncData) {
      if (!syncData.phone) {
        await recordWhatsAppSend(req, "SyncPremiumChange", id, 0, "", false, "No cellphone number found for this member in the synced data.");
        res.status(400).json({ success: false, error: "No cellphone number found for this member in the synced data." });
        return;
      }

      const { doc, done } = startPdfBuffer({ title: "Premium Adjustment Notice", reference: syncData.memberId ?? undefined });
      renderSyncPremiumIncreasePdf(doc, syncData);
      finishPdf(doc);
      const pdf = await done;

      const result = await sendUltraMsgDocument(
        syncData.phone,
        `PremiumIncrease_${safeFilePart(syncData.memberId ?? String(id))}.pdf`,
        pdf,
        `Hi ${syncData.firstName ?? "there"}, please find an important notice about your premium attached.`
      );

      await recordWhatsAppSend(req, "SyncPremiumChange", id, 0, syncData.phone, result.sent, result.error);

      if (!result.sent) {
        res.status(result.configured ? 502 : 503).json({ success: false, error: result.error ?? "WhatsApp send failed." });
        return;
      }
      res.json({ success: true, data: { sent: true, phone: result.phone } });
      return;
    }
    if (source === "sync") {
      await recordWhatsAppSend(req, "SyncPremiumChange", id, 0, "", false, "Premium change not found.");
      res.status(404).json({ success: false, error: "Premium change not found." });
      return;
    }

    const change = await prisma.premiumChange.findUnique({
      where: { id },
      include: { policy: { include: { client: true, product: true } } },
    });
    if (!change) {
      await recordWhatsAppSend(req, "PremiumChange", id, 0, "", false, "Premium change not found.");
      res.status(404).json({ success: false, error: "Premium change not found." });
      return;
    }
    const client = change.policy.client;
    if (!client.cellphone) {
      await recordWhatsAppSend(req, "PremiumChange", id, client.id, "", false, "No cellphone number on record.");
      res.status(400).json({ success: false, error: "This client has no cellphone number on record." });
      return;
    }

    const { doc, done } = startPdfBuffer({ title: "Premium Adjustment Notice", reference: change.policy.policyNumber });
    renderPremiumIncreasePdf(doc, change);
    finishPdf(doc);
    const pdf = await done;

    const result = await sendUltraMsgDocument(
      client.cellphone,
      `PremiumIncrease_${safeFilePart(change.policy.policyNumber)}.pdf`,
      pdf,
      `Hi ${client.firstName}, please find an important notice about the premium on your policy ${change.policy.policyNumber} attached.`
    );

    await recordWhatsAppSend(req, "PremiumChange", id, client.id, client.cellphone, result.sent, result.error);

    if (!result.sent) {
      res.status(result.configured ? 502 : 503).json({ success: false, error: result.error ?? "WhatsApp send failed." });
      return;
    }

    res.json({ success: true, data: { sent: true, phone: result.phone } });
  } catch (error) {
    console.error("Premium increase WhatsApp send error:", error);
    await recordWhatsAppSend(req, "PremiumChange", String(req.params.id ?? ""), 0, "", false, "Unexpected server error.");
    if (!res.headersSent) res.status(500).json({ success: false, error: "An unexpected error occurred." });
  }
});

// POST /api/documents/interim-comms/send-whatsapp
router.post("/interim-comms/send-whatsapp", async (req: AuthRequest, res: Response) => {
  try {
    if (!requireBackOffice(req, res)) return;
    const { clientId: rawClientId, subject: rawSubject, body: rawBody } = req.body ?? {};

    const clientId = parseId(rawClientId);
    const subject = typeof rawSubject === "string" ? rawSubject.trim() : "";
    const body = typeof rawBody === "string" ? rawBody.trim() : "";

    if (clientId === null || !subject || !body) {
      await recordWhatsAppSend(req, "InterimComms", String(rawClientId ?? ""), 0, "", false, "Invalid payload: clientId, subject and body are required.");
      res.status(400).json({
        success: false,
        error: "clientId (positive integer), subject (string) and body (string) are required.",
      });
      return;
    }
    if (subject.length > 200 || body.length > 10000) {
      await recordWhatsAppSend(req, "InterimComms", clientId, clientId, "", false, "Invalid payload: subject or body too long.");
      res.status(400).json({ success: false, error: "Subject or body is too long." });
      return;
    }

    // The clients list serves sync IDs when sync tables exist, so try the
    // sync source first, then fall back to a native client with that ID.
    const syncClient = (await hasSyncTables()) ? await loadSyncInterimClient(clientId) : null;
    if (syncClient) {
      if (!syncClient.cellphone) {
        await recordWhatsAppSend(req, "SyncInterimComms", clientId, clientId, "", false, "No cellphone number on record.");
        res.status(400).json({ success: false, error: "This client has no cellphone number on record." });
        return;
      }

      const { doc, done } = startPdfBuffer({ title: subject, reference: syncClient.idNumber ?? undefined });
      renderInterimCommsPdf(doc, syncClient, body);
      finishPdf(doc);
      const pdf = await done;

      const result = await sendUltraMsgDocument(
        syncClient.cellphone,
        `InterimComms_${safeFilePart(syncClient.lastName ?? String(clientId))}_${clientId}.pdf`,
        pdf,
        `Hi ${syncClient.firstName ?? "there"}, please find a letter from Lifesaver attached: ${subject}`
      );

      await recordWhatsAppSend(req, "SyncInterimComms", clientId, clientId, syncClient.cellphone, result.sent, result.error);

      if (!result.sent) {
        res.status(result.configured ? 502 : 503).json({ success: false, error: result.error ?? "WhatsApp send failed." });
        return;
      }
      res.json({ success: true, data: { sent: true, phone: result.phone } });
      return;
    }

    const client = await prisma.client.findUnique({
      where: { id: clientId },
      include: {
        policies: {
          where: { status: "ACTIVE" },
          include: { product: true },
          orderBy: { startDate: "desc" },
          take: 1,
        },
      },
    });
    if (!client) {
      await recordWhatsAppSend(req, "InterimComms", clientId, clientId, "", false, "Client not found.");
      res.status(404).json({ success: false, error: "Client not found." });
      return;
    }
    if (!client.cellphone) {
      await recordWhatsAppSend(req, "InterimComms", clientId, client.id, "", false, "No cellphone number on record.");
      res.status(400).json({ success: false, error: "This client has no cellphone number on record." });
      return;
    }

    const { doc, done } = startPdfBuffer({ title: subject, reference: client.policies[0]?.policyNumber });
    renderInterimCommsPdf(doc, client, body);
    finishPdf(doc);
    const pdf = await done;

    const result = await sendUltraMsgDocument(
      client.cellphone,
      `InterimComms_${safeFilePart(client.lastName)}_${client.id}.pdf`,
      pdf,
      `Hi ${client.firstName}, please find a letter from Lifesaver attached: ${subject}`
    );

    await recordWhatsAppSend(req, "InterimComms", client.id, client.id, client.cellphone, result.sent, result.error);

    if (!result.sent) {
      res.status(result.configured ? 502 : 503).json({ success: false, error: result.error ?? "WhatsApp send failed." });
      return;
    }

    res.json({ success: true, data: { sent: true, phone: result.phone } });
  } catch (error) {
    console.error("Interim comms WhatsApp send error:", error);
    await recordWhatsAppSend(req, "InterimComms", String((req.body ?? {}).clientId ?? ""), 0, "", false, "Unexpected server error.");
    if (!res.headersSent) res.status(500).json({ success: false, error: "An unexpected error occurred." });
  }
});

// ─── POST /api/documents/welcome-pack/:id/view ────────────────────────────

router.post("/welcome-pack/:id/view", async (req: AuthRequest, res: Response) => {
  try {
    const id = parseInt(req.params.id);

    if (isNaN(id)) {
      res.status(400).json({ success: false, error: "Invalid welcome pack ID." });
      return;
    }

    const welcomePack = await prisma.welcomePack.findUnique({ where: { id } });

    if (!welcomePack) {
      res.status(404).json({ success: false, error: "Welcome pack not found." });
      return;
    }

    const ipAddress = req.ip || req.socket.remoteAddress || "unknown";

    // Record the view
    const view = await prisma.documentView.create({
      data: {
        welcomePackId: id,
        clientId: welcomePack.clientId,
        ipAddress: ipAddress.substring(0, 45),
      },
    });

    // Update welcome pack status if first view
    if (welcomePack.status === "SENT") {
      await prisma.welcomePack.update({
        where: { id },
        data: {
          status: "VIEWED",
          viewedAt: new Date(),
        },
      });
    }

    res.status(201).json({ success: true, data: view });
  } catch (error) {
    console.error("Record document view error:", error);
    res.status(500).json({
      success: false,
      error: "An unexpected error occurred.",
    });
  }
});

// ─── POST /api/documents/welcome-pack/:id/sign ────────────────────────────

router.post("/welcome-pack/:id/sign", async (req: AuthRequest, res: Response) => {
  try {
    const id = parseInt(req.params.id);

    if (isNaN(id)) {
      res.status(400).json({ success: false, error: "Invalid welcome pack ID." });
      return;
    }

    const welcomePack = await prisma.welcomePack.findUnique({ where: { id } });

    if (!welcomePack) {
      res.status(404).json({ success: false, error: "Welcome pack not found." });
      return;
    }

    const ipAddress = req.ip || req.socket.remoteAddress || "unknown";

    const signature = await prisma.eSignature.create({
      data: {
        welcomePackId: id,
        clientId: welcomePack.clientId,
        ipAddress: ipAddress.substring(0, 45),
      },
    });

    // Update welcome pack status
    await prisma.welcomePack.update({
      where: { id },
      data: {
        status: "SIGNED",
        signedAt: new Date(),
      },
    });

    await prisma.auditLog.create({
      data: {
        userId: String(req.ambassador!.id),
        action: "SIGN",
        entity: "WelcomePack",
        entityId: String(id),
        details: { clientId: welcomePack.clientId, ipAddress },
        ipAddress: ipAddress.substring(0, 45),
      },
    });

    res.status(201).json({ success: true, data: signature });
  } catch (error) {
    console.error("Record e-signature error:", error);
    res.status(500).json({
      success: false,
      error: "An unexpected error occurred.",
    });
  }
});

// ─── POST /api/documents/welcome-pack/:id/callback ─────────────────────────

router.post("/welcome-pack/:id/callback", async (req: AuthRequest, res: Response) => {
  try {
    const id = parseInt(req.params.id);

    if (isNaN(id)) {
      res.status(400).json({ success: false, error: "Invalid welcome pack ID." });
      return;
    }

    const validation = requestCallbackSchema.safeParse(req.body);

    if (!validation.success) {
      res.status(400).json({
        success: false,
        error: "Validation failed",
        details: validation.error.flatten().fieldErrors,
      });
      return;
    }

    const welcomePack = await prisma.welcomePack.findUnique({ where: { id } });

    if (!welcomePack) {
      res.status(404).json({ success: false, error: "Welcome pack not found." });
      return;
    }

    const callback = await prisma.callbackRequest.create({
      data: {
        clientId: welcomePack.clientId,
        requestedBy: validation.data.requestedBy || String(req.ambassador!.id),
        staffEmail: validation.data.staffEmail ?? null,
        notes: validation.data.notes ?? null,
      },
    });

    res.status(201).json({ success: true, data: callback });
  } catch (error) {
    console.error("Request callback error:", error);
    res.status(500).json({
      success: false,
      error: "An unexpected error occurred.",
    });
  }
});

export default router;
