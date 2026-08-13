import { Router, Response } from "express";
import prisma from "../lib/prisma";
import {
  createWelcomePackSchema,
  recordSignatureSchema,
  requestCallbackSchema,
} from "../lib/validators";
import { authenticate, AuthRequest } from "../middleware/auth";
import { hasSyncTables } from "../lib/syncCheck";
import { startPdf, finishPdf, sectionHeading, keyValueTable, paragraph, formatRand, formatDate } from "../lib/pdf";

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

    const pack = await prisma.welcomePack.findUnique({
      where: { id },
      include: {
        client: true,
        policy: { include: { product: true } },
      },
    });

    if (!pack) {
      res.status(404).json({ success: false, error: "Welcome pack not found." });
      return;
    }

    const { client, policy } = pack;
    const product = policy.product;

    // Dependants captured on the most recent sale for this client + product
    const sale = await prisma.sale.findFirst({
      where: { clientId: client.id, productId: product.id },
      orderBy: { createdAt: "desc" },
      include: { dependants: true },
    });

    const doc = startPdf(
      res,
      { title: "Welcome Pack — New Client", reference: policy.policyNumber },
      `WelcomePack_${safeFilePart(policy.policyNumber)}.pdf`
    );

    paragraph(
      doc,
      `Dear ${client.title ? client.title + " " : ""}${client.firstName} ${client.lastName},`
    );
    paragraph(
      doc,
      `Welcome to Lifesaver! Thank you for choosing ${product.name}. This welcome pack confirms the details of your new policy. Please review the information below and contact us if anything needs to be corrected.`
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

    if (sale && sale.dependants.length > 0) {
      sectionHeading(doc, "Covered Dependants");
      keyValueTable(
        doc,
        sale.dependants.map((d): [string, string] => [
          d.name,
          `${d.relationship ?? "Dependant"}${d.dateOfBirth ? " — born " + d.dateOfBirth : ""}`,
        ])
      );
    }

    sectionHeading(doc, "Important Information");
    paragraph(
      doc,
      "Your premium is collected monthly by debit order or PERSAL deduction as arranged at the point of sale. Please ensure sufficient funds are available on your collection date to keep your cover active."
    );
    paragraph(
      doc,
      "If your premium is not received for two consecutive months, your policy may lapse. You may reinstate a lapsed policy by contacting our support team."
    );
    paragraph(
      doc,
      "You have a 31-day cooling-off period from the start date of your policy during which you may cancel and receive a full refund of premiums paid, provided no claim has been made."
    );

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

    const { policy } = change;
    const client = policy.client;
    const product = policy.product;
    const oldAmt = Number(change.oldAmount);
    const newAmt = Number(change.newAmount);
    const pct = oldAmt > 0 ? (((newAmt - oldAmt) / oldAmt) * 100).toFixed(1) : null;

    const doc = startPdf(
      res,
      { title: "Premium Adjustment Notice", reference: policy.policyNumber },
      `PremiumIncrease_${safeFilePart(policy.policyNumber)}.pdf`
    );

    paragraph(
      doc,
      `Dear ${client.title ? client.title + " " : ""}${client.firstName} ${client.lastName},`
    );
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
      `From ${formatDate(change.effectiveDate)}, your monthly collection will be ${formatRand(newAmt)}. No action is required from you — your debit order or PERSAL deduction will be updated automatically.`
    );
    paragraph(
      doc,
      "This adjustment ensures your cover keeps pace with rising costs so that your benefits remain adequate for you and your family. If you have any questions or would like to review your cover options, please contact our support team."
    );
    paragraph(doc, "Thank you for your continued trust in Lifesaver.");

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

    paragraph(
      doc,
      `Dear ${client.title ? client.title + " " : ""}${client.firstName} ${client.lastName},`
    );
    for (const para of body.split(/\n{2,}|\r\n{2,}/)) {
      const text = para.trim();
      if (text) paragraph(doc, text);
    }
    paragraph(doc, "If you have any questions about this communication, please contact our support team.");
    paragraph(doc, "Kind regards,\nThe Lifesaver Team");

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
