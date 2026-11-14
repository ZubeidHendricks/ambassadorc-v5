/**
 * Integration API Routes
 *
 * Provides REST endpoints for managing external integration configs,
 * triggering sync operations, and invoking individual services.
 *
 * All routes require authentication (via the auth middleware).
 * Admin-only routes enforce role = ADMIN.
 */

import { Router, Request, Response } from "express";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import prisma from "../lib/prisma.js";
import { avsInput, netcashAvsService } from "../integrations/netcash-avs";
import { assessProviderSale, providerPreflightInput } from "../services/provider-preflight";
import { authenticate } from "../middleware/auth.js";
import {
  qlinkService,
  sagePayService,
  smsPortalService,
  netcashService,
  guardRiskService,
  viciDialerService,
  sendZapierWhatsApp,
  getZapierWaStatus,
  ZAPIER_WA_TEMPLATES,
  sendUltraMsgWhatsApp,
  getUltraMsgStatus,
  buildTemplateBody,
  ULTRAMSG_TEMPLATES,
  fetchUltraMsgMessages,
  testIntegrationConnection,
} from "../integrations/index.js";

const router = Router();

// All integration routes require authentication
router.use(authenticate);

// ── Helper: check admin role ───────────────────────────────────────────────

function requireAdmin(req: Request, res: Response): boolean {
  const user = (req as any).ambassador;
  if (!user || user.role !== "ADMIN") {
    res.status(403).json({ success: false, error: "Admin access required" });
    return false;
  }
  return true;
}

// ── GET /api/integrations — List all integration configs ───────────────────

// Does not export, contact providers, activate policies or send documents.
router.post("/providers/preflight", async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const parsed = providerPreflightInput.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ success: false, error: "Supply two distinct positive integer sale IDs: netcashSaleId and qlinkSaleId." });
  }
  try {
    const { netcashSaleId, qlinkSaleId } = parsed.data;
    const [sales, configs] = await Promise.all([
      prisma.sale.findMany({
        where: { id: { in: [netcashSaleId, qlinkSaleId] } },
        select: { id: true, status: true, collectionMethod: true, department: true,
          persalNumber: true, qualityChecks: { select: { status: true } } },
      }),
      prisma.integrationConfig.findMany({
        where: { name: { in: ["NETCASH", "QLINK"] } },
        select: { name: true, status: true },
      }),
    ]);
    const results = (["NETCASH", "QLINK"] as const).map(provider => {
      const id = provider === "NETCASH" ? netcashSaleId : qlinkSaleId;
      return assessProviderSale(provider, id, sales.find(s => s.id === id) ?? null,
        configs.find(c => c.name === provider)?.status ?? null);
    });
    return res.json({ success: true, data: {
      mode: "READ_ONLY_PREFLIGHT", checkedAt: new Date().toISOString(),
      submissionReady: false, providerContacted: false, results,
    } });
  } catch {
    return res.status(500).json({ success: false, error: "Could not check provider readiness. No submission was attempted." });
  }
});

router.get("/", async (_req: Request, res: Response) => {
  try {
    const configs = await prisma.integrationConfig.findMany({
      select: {
        id: true,
        name: true,
        displayName: true,
        baseUrl: true,
        status: true,
        lastSyncAt: true,
        settings: true,
        createdAt: true,
        updatedAt: true,
        // Deliberately exclude credentials
      },
      orderBy: { name: "asc" },
    });

    res.json({ success: true, data: configs });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── GET /api/integrations/:name — Get specific integration detail ──────────

router.get("/handbook/document", async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  res.setHeader("Cache-Control", "no-store");
  try {
    const html = await readFile(resolve(__dirname, "../../../attached_assets/cortex-team-security-handbook.html"), "utf8");
    return res.json({ success: true, html });
  } catch {
    return res.status(503).json({ success: false, error: "The security handbook is unavailable. Please contact your administrator." });
  }
});

router.get("/:name", async (req: Request, res: Response) => {
  try {
    const config = await prisma.integrationConfig.findUnique({
      where: { name: req.params.name.toUpperCase() },
    });

    if (!config) {
      return res.status(404).json({ success: false, error: "Integration not found" });
    }

    // Strip sensitive credential fields for non-admin
    const user = (req as any).ambassador;
    const safeConfig = {
      ...config,
      credentials: user?.role === "ADMIN" ? config.credentials : "***REDACTED***",
    };

    res.json({ success: true, data: safeConfig });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── PUT /api/integrations/:name — Update integration config (admin) ────────

router.put("/:name", async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  try {
    const name = req.params.name.toUpperCase();
    let { baseUrl, credentials, settings, status } = req.body;
    let netcashSettingsVersion: any;

    const existing = await prisma.integrationConfig.findUnique({ where: { name } });
    if (!existing) {
      return res.status(404).json({ success: false, error: "Integration not found" });
    }

    if (["NETCASH", "QLINK", "SAGEPAY"].includes(name.toUpperCase()) &&
        (credentials !== undefined || settings?.credentials !== undefined)) {
      return res.status(400).json({success:false,error:"Provider credentials must be stored in Replit Secrets, not integration settings."});
    }
    if (name === "NETCASH") {
      // The existing configuration modal nests credentials inside settings.
      const nested = settings?.credentials;
      const submitted = credentials ?? nested;
      if (submitted !== undefined && (!submitted || typeof submitted !== "object" || Array.isArray(submitted)))
        return res.status(400).json({ success: false, error: "Credentials must be an object." });
      // Blank fields mean retain stored values. Credentials are never read back
      // into the setup form, and clearing a field must not erase a working key.
      const supplied = submitted === undefined ? undefined : Object.fromEntries(
        Object.entries(submitted).filter(([, value]) => value !== "")
      );
      const current = existing.credentials as Record<string, unknown>;
      const merged = { ...current, ...(supplied ?? {}) };
      credentials = undefined;
      if ((supplied && Object.keys(supplied).length) || String(status).toUpperCase() === "ACTIVE") {
        await netcashService.validateKeys(merged, true);
        credentials = merged; // Only save after every supplied key returns 001.
      }
      const latest = await prisma.integrationConfig.findUniqueOrThrow({ where: { name } });
      netcashSettingsVersion = latest.settings;
      const { credentials: ignoredCredentials, netcashValidation: ignoredGuard, netcashAvsGuard: ignoredAvsGuard, ...safeSettings } = settings ?? {};
      settings = { ...(latest.settings as Record<string, unknown> ?? {}), ...safeSettings };
      status = status === undefined ? undefined : String(status).toUpperCase();
      if (status !== undefined && !["ACTIVE", "INACTIVE"].includes(status))
        return res.status(400).json({ success: false, error: "Choose ACTIVE or INACTIVE." });
      baseUrl = "https://ws.netcash.co.za/NIWS";
    }
    const updateData = {
        ...(baseUrl !== undefined ? { baseUrl } : {}),
        ...(credentials !== undefined ? { credentials } : {}),
        ...(settings !== undefined ? { settings } : {}),
        ...(status !== undefined ? { status } : {}),
    };
    // A concurrent config save must not erase an AVS request's persistent guard.
    let updated;
    if (name === "NETCASH") {
      const { Prisma } = await import("@prisma/client");
      const claimed = await prisma.integrationConfig.updateMany({
        where: { name, settings: { equals: netcashSettingsVersion ?? Prisma.DbNull } },
        data: updateData,
      });
      if (claimed.count !== 1)
        return res.status(409).json({ success: false, error: "Netcash configuration changed. Refresh before saving." });
      updated = await prisma.integrationConfig.findUniqueOrThrow({ where: { name } });
    } else {
      updated = await prisma.integrationConfig.update({ where: { name }, data: updateData });
    }

    await prisma.auditLog.create({
      data: {
        userId: (req as any).ambassador?.id?.toString(),
        action: "INTEGRATION_CONFIG_UPDATED",
        entity: "IntegrationConfig",
        entityId: name,
        details: { fieldsUpdated: Object.keys(req.body) },
      },
    });

    res.json({ success: true, data: { ...updated, credentials: "***REDACTED***" } });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── POST /api/integrations/:name/test — Test connectivity ──────────────────

router.post("/:name/test", async (req: Request, res: Response) => {
  if (req.params.name.toUpperCase() === "NETCASH" && !requireAdmin(req, res)) return;
  try {
    const result = await testIntegrationConnection(req.params.name);
    res.json({ success: true, data: result });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ─── QLink Routes ──────────────────────────────────────────────────────────

router.post("/qlink/export", async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  try {
    const { policyIds } = req.body;
    if (!Array.isArray(policyIds) || policyIds.length === 0) {
      return res.status(400).json({ success: false, error: "policyIds array is required" });
    }
    const result = await qlinkService.exportBatch(policyIds);
    res.json({ success: true, data: result });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get("/qlink/batches", async (_req: Request, res: Response) => {
  try {
    const batches = await prisma.qLinkBatch.findMany({
      orderBy: { createdAt: "desc" },
      take: 100,
    });
    res.json({ success: true, data: batches });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post("/qlink/member-enquiry", async (req: Request, res: Response) => {
  try {
    const { idNumber } = req.body;
    if (!idNumber) {
      return res.status(400).json({ success: false, error: "idNumber is required" });
    }
    const result = await qlinkService.memberEnquiry(idNumber);
    res.json({ success: true, data: result });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post("/qlink/sync", async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  try {
    const result = await qlinkService.syncPendingBatches();
    res.json({ success: true, data: result });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ─── SagePay Routes ────────────────────────────────────────────────────────

router.post("/sagepay/sync", async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  try {
    const result = await sagePayService.syncTransactions();
    res.json({ success: true, data: result });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post("/sagepay/validate-bank", async (req: Request, res: Response) => {
  try {
    const { accountNumber, branchCode, accountType } = req.body;
    if (!accountNumber || !branchCode || !accountType) {
      return res
        .status(400)
        .json({ success: false, error: "accountNumber, branchCode, and accountType are required" });
    }
    const result = await sagePayService.validateBankAccount(accountNumber, branchCode, accountType);
    res.json({ success: true, data: result });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get("/sagepay/banks", async (_req: Request, res: Response) => {
  try {
    const banks = await sagePayService.getBankList();
    res.json({ success: true, data: banks });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post("/sagepay/callback", async (req: Request, res: Response) => {
  // Webhook endpoint -- no auth required for payment gateway callbacks
  try {
    await sagePayService.processCallback(req.body);
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ─── SMS Portal Routes ─────────────────────────────────────────────────────

router.post("/sms/send", async (req: Request, res: Response) => {
  try {
    const { destination, content, template, vars } = req.body;

    if (template && destination) {
      await smsPortalService.sendFromTemplate(template, destination, vars ?? {});
      return res.json({ success: true, data: { sent: true } });
    }

    if (!destination || !content) {
      return res.status(400).json({ success: false, error: "destination and content are required" });
    }

    const result = await smsPortalService.sendSms(destination, content);
    res.json({ success: true, data: result });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post("/sms/bulk", async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  try {
    const { messages } = req.body;
    if (!Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({ success: false, error: "messages array is required" });
    }
    const result = await smsPortalService.sendBulkSms(messages);
    res.json({ success: true, data: result });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ─── Netcash Routes ────────────────────────────────────────────────────────

router.get("/netcash/avs/preflight", async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  try {
    res.json({ success: true, data: await netcashAvsService.preflight() });
  } catch {
    res.status(500).json({ success: false, error: "Unable to load AVS readiness." });
  }
});

router.post("/netcash/avs", async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const parsed = avsInput.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ success: false, error: "Complete valid AVS details and every authorisation confirmation.",
      details: parsed.error.issues.map(i => `${i.path.join(".")}: ${i.message}`) });
  }
  try {
    const result = await netcashAvsService.verify(parsed.data, String((req as any).ambassador.id));
    res.json({ success: true, data: result });
  } catch (err: any) {
    res.status(409).json({ success: false, error: err.message });
  }
});

router.post("/netcash/validate-bank", async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  try {
    const { accountNumber, branchCode, accountType } = req.body;
    if (!accountNumber || !branchCode || !accountType) {
      return res
        .status(400)
        .json({ success: false, error: "accountNumber, branchCode, and accountType are required" });
    }
    const result = await netcashService.validateBankAccount(accountNumber, branchCode, accountType);
    res.json({ success: true, data: result });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post("/netcash/validate-id", async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  try {
    const { idNumber } = req.body;
    if (!idNumber) {
      return res.status(400).json({ success: false, error: "idNumber is required" });
    }
    const result = await netcashService.validateIdNumber(idNumber);
    res.json({ success: true, data: result });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get("/netcash/banks", async (_req: Request, res: Response) => {
  if (!requireAdmin(_req, res)) return;
  try {
    const banks = await netcashService.getBankList();
    res.json({ success: true, data: banks });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ─── Guard Risk Routes ─────────────────────────────────────────────────────

router.post("/guardrisk/export", async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  try {
    const { policyIds } = req.body;
    if (!Array.isArray(policyIds) || policyIds.length === 0) {
      return res.status(400).json({ success: false, error: "policyIds array is required" });
    }
    const filePath = await guardRiskService.generateExportCsv(policyIds);
    const uploadResult = await guardRiskService.uploadToSftp(filePath);
    res.json({ success: true, data: { filePath, uploaded: uploadResult.success } });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post("/guardrisk/process-pending", async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  try {
    const result = await guardRiskService.processExports();
    res.json({ success: true, data: result });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ─── ViciDialer Routes ─────────────────────────────────────────────────────

router.post("/vicidialer/upload", async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;
  try {
    const { leads } = req.body;
    if (!Array.isArray(leads) || leads.length === 0) {
      return res.status(400).json({ success: false, error: "leads array is required" });
    }
    const result = await viciDialerService.uploadLeads(leads);
    res.json({ success: true, data: result });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post("/vicidialer/add-lead", async (req: Request, res: Response) => {
  try {
    const { firstName, lastName, phoneNumber } = req.body;
    if (!firstName || !lastName || !phoneNumber) {
      return res
        .status(400)
        .json({ success: false, error: "firstName, lastName, and phoneNumber are required" });
    }
    const result = await viciDialerService.addLead(req.body);
    res.json({ success: true, data: result });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ─── Zapier WhatsApp Routes ────────────────────────────────────────────────

router.get("/zapier/whatsapp/templates", (_req: Request, res: Response) => {
  const status = getZapierWaStatus();
  res.json({ success: true, data: { templates: ZAPIER_WA_TEMPLATES, status } });
});

router.post("/zapier/whatsapp/send", async (req: Request, res: Response) => {
  try {
    const { phone, template, name } = req.body;

    if (!phone || !template) {
      return res
        .status(400)
        .json({ success: false, error: "phone and template are required" });
    }

    const validTemplates = ["ambassador_invite", "referrals_received", "member_signup"];
    if (!validTemplates.includes(template)) {
      return res.status(400).json({
        success: false,
        error: `template must be one of: ${validTemplates.join(", ")}`,
      });
    }

    const result = await sendZapierWhatsApp({ phone, template, name });

    if (!result.webhookConfigured) {
      return res.status(503).json({
        success: false,
        error: `Zapier webhook not configured for template '${template}'. Set the ${result.template.toUpperCase()} env var.`,
        data: result,
      });
    }

    res.json({ success: true, data: result });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ─── UltraMsg WhatsApp Routes ──────────────────────────────────────────────

router.get("/ultramsg/status", (_req: Request, res: Response) => {
  const status = getUltraMsgStatus();
  res.json({ success: true, data: { ...status, templates: ULTRAMSG_TEMPLATES } });
});

router.get("/ultramsg/preview/:template", (req: Request, res: Response) => {
  const { template } = req.params;
  const { name } = req.query;
  const validTemplates = ["ambassador_invite", "referrals_received", "member_signup"];
  if (!validTemplates.includes(template)) {
    return res.status(400).json({ success: false, error: "Invalid template" });
  }
  const body = buildTemplateBody(
    template as any,
    name ? String(name) : undefined
  );
  res.json({ success: true, data: { template, body } });
});

router.post("/ultramsg/send", async (req: Request, res: Response) => {
  try {
    const { phone, template, name } = req.body;

    if (!phone || !template) {
      return res
        .status(400)
        .json({ success: false, error: "phone and template are required" });
    }

    const validTemplates = ["ambassador_invite", "referrals_received", "member_signup"];
    if (!validTemplates.includes(template)) {
      return res.status(400).json({
        success: false,
        error: `template must be one of: ${validTemplates.join(", ")}`,
      });
    }

    const result = await sendUltraMsgWhatsApp(phone, template as any, name);

    if (!result.configured) {
      return res.status(503).json({
        success: false,
        error: "UltraMsg not configured. Set ULTRAMSG_INSTANCE_ID and ULTRAMSG_TOKEN environment variables.",
        data: result,
      });
    }

    res.json({ success: true, data: result });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ─── UltraMsg Message History ──────────────────────────────────────────────

router.get("/ultramsg/messages", async (req: Request, res: Response) => {
  try {
    const status = (req.query.status as string) || "sent";
    const page = parseInt(String(req.query.page ?? "1"), 10);
    const limit = Math.min(parseInt(String(req.query.limit ?? "100"), 10), 200);

    const validStatuses = ["all", "queue", "sent", "unsent", "invalid", "expired"];
    const safeStatus = validStatuses.includes(status) ? status as any : "sent";

    const messages = await fetchUltraMsgMessages(safeStatus, page, limit);
    res.json({ success: true, data: messages });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ─── File Export History ───────────────────────────────────────────────────

router.get("/files", async (req: Request, res: Response) => {
  try {
    const { importType, status, direction } = req.query;

    const where: any = {};
    if (importType) where.importType = String(importType).toUpperCase();
    if (status) where.status = String(status).toUpperCase();
    if (direction) where.direction = String(direction).toUpperCase();

    const files = await prisma.fileExport.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: 200,
    });

    res.json({ success: true, data: files });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
