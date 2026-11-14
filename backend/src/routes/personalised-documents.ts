import { Router, Response } from "express";
import { authenticate, AuthRequest } from "../middleware/auth";
import prisma from "../lib/prisma";
import { testRecordContext } from "../lib/test-records";
import { domainStatus, emailConfiguration } from "../services/resend-delivery";
import { getUltraMsgStatus } from "../integrations/ultramsg";
import { runInternalWelcomeTest } from "../services/internal-welcome-test";
import { templates, previewDocument, deliverDocument, runDocumentRenderer, DocumentValidationError, DocumentRequest, applicablePremiumChange } from "../services/personalised-documents";

const router = Router();
router.use(authenticate);
router.use((req: AuthRequest, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  if (!["ADMIN", "QA_OFFICER"].includes(req.ambassador?.role ?? "")) {
    res.status(403).json({ success: false, error: "Back-office access is required." }); return;
  }
  testRecordContext.run(true, next);
});
const positive = (x: unknown) => Number.isSafeInteger(Number(x)) && Number(x) > 0 ? Number(x) : 0;
function requestFrom(body: any): DocumentRequest {
  if (!positive(body?.policyId) || typeof body?.templateId !== "string" || (body.changeId != null && !positive(body.changeId)))
    throw new DocumentValidationError(["Select a policy, template and valid premium change when applicable"]);
  return { policyId: positive(body.policyId), templateId: body.templateId,
    ...(body.changeId ? { changeId: positive(body.changeId) } : {}) };
}
function failure(res: Response, e: unknown) {
  if (e instanceof DocumentValidationError) res.status(422).json({ success: false, error: e.message, fields: e.fields });
  else res.status(500).json({ success: false, error: "Document operation failed. If sending was attempted, review the archive before retrying." });
}
function pdfResponse(res: Response, bytes: Buffer) {
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", 'inline; filename="personalised-document.pdf"');
  res.send(bytes);
}
router.get("/templates", (_req, res) => res.json({ success: true, data: templates }));
router.get("/channels", (_req, res) => res.json({ success: true, data: {
  email: emailConfiguration(), whatsapp: { configured: getUltraMsgStatus().configured },
} }));
router.get("/email-status", async (_req, res) => {
  const config = emailConfiguration();
  res.json({ success: true, data: { ...config, ...(config.configured
    ? await domainStatus() : { status: "not_configured", records: [] }) } });
});
router.get("/policies", async (req, res) => {
  try {
    const search = String(req.query.search ?? "").slice(0, 100);
    const policies = await prisma.policy.findMany({
      where: search ? { OR: [{ policyNumber: { contains: search, mode: "insensitive" } },
        { client: { lastName: { contains: search, mode: "insensitive" } } }] } : {},
      take: 50, orderBy: { id: "desc" }, include: { client: { select: { firstName: true, lastName: true, email: true, isTest: true } }, product: { select: { name: true } } },
    });
    res.json({ success: true, data: policies.map(p => ({ id: p.id, policyNumber: p.policyNumber,
      clientName: `${p.client.firstName} ${p.client.lastName}`, productName: p.product.name,
      email: p.client.email, isTest: p.client.isTest })) });
  } catch (e) { failure(res, e); }
});
router.get("/changes", async (req, res) => {
  try {
    const policy = await prisma.policy.findUnique({ where: { id: positive(req.query.policyId) }, select: { id: true, premiumAmount: true } });
    const change = policy ? await applicablePremiumChange(policy) : null;
    const data = change ? [{ id: change.id, oldAmount: change.oldAmount, newAmount: change.newAmount, effectiveDate: change.effectiveDate }] : [];
    res.json({ success: true, data });
  } catch (e) { failure(res, e); }
});
router.post("/preview", async (req, res) => {
  try { pdfResponse(res, await previewDocument(requestFrom(req.body))); } catch (e) { failure(res, e); }
});
router.post("/bulk-preview", async (req, res) => {
  try {
    if (!Array.isArray(req.body?.requests) || req.body.requests.length < 1 || req.body.requests.length > 10)
      throw new DocumentValidationError(["Choose 1–10 policy documents for the bulk sample"]);
    const pdfs: Buffer[] = [], errors: string[] = [];
    for (const [i, input] of req.body.requests.entries()) {
      try { pdfs.push(await previewDocument(requestFrom(input))); }
      catch (e) { errors.push(`Sample ${i + 1}: ${e instanceof DocumentValidationError ? e.fields.join(", ") : "Could not render document"}`); }
    }
    if (errors.length) throw new DocumentValidationError(errors);
    pdfResponse(res, await runDocumentRenderer({ merge: pdfs.map(p => p.toString("base64")) }));
  } catch (e) { failure(res, e); }
});
router.post("/send", async (req: AuthRequest, res) => {
  try {
    const data = await deliverDocument({ ...requestFrom(req.body), password: req.body.password,
      channel: req.body.channel,
      confirm: req.body.confirm, passwordSharedSeparately: req.body.passwordSharedSeparately,
      idempotencyKey: req.body.idempotencyKey }, String(req.ambassador!.id));
    res.json({ success: true, data });
  } catch (e) { failure(res, e); }
});
router.post("/internal-welcome-test", async (req: AuthRequest, res) => {
  if (req.ambassador?.role !== "ADMIN") { res.status(403).json({ success: false, error: "Administrator required" }); return; }
  try {
    const data = await runInternalWelcomeTest(req.ambassador.id, {
      password: req.body.password, confirm: req.body.confirm,
      passwordSharedSeparately: req.body.passwordSharedSeparately,
    });
    res.json({ success: true, data });
  } catch (e) { failure(res, e); }
});
router.get("/archive", async (req, res) => {
  try {
    const policyId = positive(req.query.policyId);
    const data = await prisma.$queryRaw`SELECT id,"templateId","templateVersion","createdAt","sentAt",status,sha256,filename,
      channel,"providerId","deliveryStatus","deliveryUpdatedAt"
      FROM client_document_archives WHERE "policyId"=${policyId} ORDER BY "createdAt" DESC LIMIT 100`;
    res.json({ success: true, data });
  } catch (e) { failure(res, e); }
});
router.get("/archive/:id/pdf", async (req, res) => {
  try {
    const rows: any[] = await prisma.$queryRaw`SELECT pdf,filename FROM client_document_archives WHERE id=${req.params.id}`;
    if (!rows[0]?.pdf) { res.status(404).json({ success: false, error: "No generated copy is available for this attempt." }); return; }
    pdfResponse(res, Buffer.from(rows[0].pdf));
  } catch (e) { failure(res, e); }
});
export default router;
