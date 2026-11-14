import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import path from "node:path";
import { existsSync } from "node:fs";
import prisma from "../lib/prisma";
import { sendPremiumNoticeDocument } from "./premium-notice-transport";
import { getUltraMsgStatus } from "../integrations/ultramsg";
import { domainStatus, emailConfiguration, sendDocumentEmail } from "./resend-delivery";
import { reconcileEmailEvents } from "../routes/resend-webhook";
import { deliverWelcomePack } from "./document-email-pack";

export const templates = [
  { id: "welcome-legal", label: "LifeSaver Legal welcome", available: false, reason: "Nicole's standard Legal welcome letter is pending." },
  { id: "welcome-psa", label: "LifeSaver Legal PSA welcome", available: true },
  { id: "welcome-24", label: "LifeSaver24 welcome", available: true },
  { id: "schedule-24", label: "LifeSaver24 benefits / advice / statutory notice", available: true },
  { id: "wording-24", label: "LifeSaver24 policy wording", available: true },
  { id: "vas-24", label: "Vitallegal VAS for LifeSaver24", available: true },
  { id: "welcome-pack-24", label: "Full LifeSaver24 welcome pack (email only)", available: true },
  { id: "disclosure-psa", label: "LifeSaver Legal PSA disclosure / advice", available: true },
  { id: "increase-legal", label: "LifeSaver Legal increase — historical source, sends blocked", available: true },
];
// Bump whenever mappings, wording or original sources change.
export const TEMPLATE_VERSION = "nicole-original-layout-2026-11-14.2";
export class DocumentValidationError extends Error {
  constructor(public fields: string[]) {
    super(`Document blocked. Missing or invalid: ${fields.join("; ")}.`);
  }
}
export type DocumentRequest = { policyId: number; templateId: string; changeId?: number };
function validateChangeScope(request: DocumentRequest) {
  if (request.templateId !== "increase-legal" && request.changeId !== undefined)
    throw new DocumentValidationError(["Premium change IDs are only permitted for premium-increase letters"]);
}

export async function applicablePremiumChange(policy: { id: number; premiumAmount: unknown }, db = prisma) {
  const latest = await db.premiumChange.findFirst({
    where: { policyId: policy.id, status: "APPROVED" },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  return latest && Number(latest.newAmount) === Number(policy.premiumAmount) ? latest : null;
}
const clean = (value: unknown) => typeof value === "string" ? value.trim() : "";
const date = (value: unknown) => {
  if (!value) return "";
  const d = new Date(value as string);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString("en-ZA", { day: "2-digit", month: "long", year: "numeric", timeZone: "Africa/Johannesburg" });
};
const money = (value: unknown) => Number.isFinite(Number(value)) && Number(value) > 0 ? `R${Number(value).toFixed(2)}` : "";

export function validId(value: string) {
  if (!/^\d{13}$/.test(value)) return false;
  let sum = 0;
  for (let i = 0; i < 13; i++) {
    let n = Number(value[i]);
    if (i % 2 === 1) { n *= 2; if (n > 9) n -= 9; }
    sum += n;
  }
  const month = Number(value.slice(2, 4)), day = Number(value.slice(4, 6));
  return sum % 10 === 0 && month >= 1 && month <= 12 && day >= 1 &&
    day <= new Date(2000 + Number(value.slice(0, 2)), month, 0).getDate();
}

export function mergeFields(policy: any, templateId: string, change?: any, now = new Date()) {
  const problems: string[] = [];
  const template = templates.find(t => t.id === templateId);
  if (!template?.available) throw new DocumentValidationError([template?.reason ?? "Unknown template"]);
  const c = policy.client ?? {}, product = clean(policy.product?.name);
  const normal = product.toLowerCase().replace(/[^a-z0-9]/g, "");
  const is24 = normal.includes("lifesaver24");
  const isLegal = normal.includes("lifesaverlegal");
  const isPsa = normal.includes("psa");
  if (templateId.endsWith("-24") ? !is24 :
      templateId.endsWith("-psa") ? !(isLegal && isPsa) : !isLegal)
    problems.push("Template does not match the policy product");
  const sale = policy.sale;
  if (is24 && !clean(sale?.tierName)) problems.push("LifeSaver24 plan");
  const collection = sale?.collectionMethod === "PERSAL"
    ? (/^\d{4,20}$/.test(clean(sale.persalNumber)) ? `PERSAL ${sale.persalNumber}` : "")
    : sale?.collectionMethod === "DEBIT_ORDER" && date(sale.firstDebitDate)
      ? `Debit order: ${date(sale.firstDebitDate)}` : "";
  const fields: Record<string, string> = {
    title: clean(c.title), firstName: clean(c.firstName), surname: clean(c.lastName),
    idNumber: clean(c.idNumber), policyNumber: clean(policy.policyNumber),
    product: [product, clean(sale?.tierName)].filter(Boolean).join(" / "),
    premium: money(policy.premiumAmount), startDate: date(policy.startDate),
    address1: clean(c.address1), address2: clean(c.address2), address3: clean(c.address3),
    postalCode: clean(c.addressCode), email: clean(c.email), cellphone: clean(c.cellphone),
    letterDate: date(now), collection,
  };
  const labels: Record<string, string> = { title: "Title", firstName: "First name", surname: "Surname",
    idNumber: "ID number", policyNumber: "Policy number", product: "Product / plan", premium: "Monthly premium",
    startDate: "Commencement date", address1: "Postal address", postalCode: "Postal code",
    cellphone: "Cellphone", collection: "Collection method and debit date or PERSAL number" };
  for (const [key, label] of Object.entries(labels)) if (!fields[key]) problems.push(label);
  const internalFakeId = c.isTest === true && /^0{12}[1-4]$/.test(fields.idNumber);
  if (fields.idNumber && !validId(fields.idNumber) && !internalFakeId) problems.push("Valid South African ID number");
  if (fields.cellphone && !/^(?:0|\+?27)\d{9}$/.test(fields.cellphone)) problems.push("Valid South African cellphone");
  if (fields.postalCode && !/^\d{4}$/.test(fields.postalCode)) problems.push("Four-digit postal code");
  if (fields.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fields.email)) problems.push("Valid email address");
  // Original PDF fonts cannot represent arbitrary control or non-Latin characters.
  for (const [key, value] of Object.entries(fields)) {
    if (/[«»]|\{\{|\}\}|[\x00-\x1f]|[^\x20-\xff]/.test(value) || value.length > 240)
      problems.push(`${labels[key] ?? key}: unsupported text or excessive length`);
  }
  if (templateId === "schedule-24") {
    const tier = clean(sale?.tierName).toLowerCase();
    if (!["basic", "plus"].includes(tier)) problems.push("LifeSaver24 Basic or Plus plan");
    if ((tier === "basic" && Number(policy.premiumAmount) !== 259) ||
        (tier === "plus" && Number(policy.premiumAmount) !== 349))
      problems.push("Premium differs from Nicole's supplied benefits schedule; updated source required");
  }
  if (templateId === "disclosure-psa" && Number(policy.premiumAmount) !== 159)
    problems.push("Premium differs from the supplied PSA disclosure; updated source required");
  if (templateId === "increase-legal") {
    if (!change || change.policyId !== policy.id || change.status !== "APPROVED")
      problems.push("Approved premium change for this policy");
    fields.oldPremium = money(change?.oldAmount);
    fields.newPremium = money(change?.newAmount);
    fields.effectiveDate = date(change?.effectiveDate);
    if (!fields.oldPremium) problems.push("Old premium");
    if (!fields.newPremium || Number(change?.newAmount) <= Number(change?.oldAmount)) problems.push("New premium greater than old premium");
    if (!fields.effectiveDate) problems.push("Increase effective date");
    if (change && Number(change.newAmount) !== Number(policy.premiumAmount))
      problems.push("Approved increase no longer matches the current policy premium");
  }
  if (problems.length) throw new DocumentValidationError([...new Set(problems)]);
  fields.initials = fields.firstName.split(/\s+/).map(n => n[0]).join("");
  fields.fullName = `${fields.title} ${fields.firstName} ${fields.surname}`;
  fields.postalAddress = [fields.address1, fields.address2, fields.address3, fields.postalCode].filter(Boolean).join(", ");
  return fields;
}

export async function runDocumentRenderer(payload: object): Promise<Buffer> {
  const root = path.resolve(__dirname, "../../..");
  const interpreter = path.join(root, ".venv/bin/python");
  const script = path.join(root, "backend/scripts/render-client-document.py");
  return new Promise((resolve, reject) => {
    const child = existsSync(interpreter)
      ? spawn(interpreter, [script], { stdio: ["pipe", "pipe", "pipe"] })
      : spawn("uv", ["run", "--no-sync", "python", script], { cwd: root, stdio: ["pipe", "pipe", "pipe"] });
    const chunks: Buffer[] = [];
    let length = 0;
    const timer = setTimeout(() => child.kill("SIGKILL"), 60000);
    child.stdout.on("data", (b: Buffer) => { length += b.length; if (length > 25_000_000) child.kill(); else chunks.push(b); });
    // Consume but never log stderr: no PII may leave this process.
    child.stderr.resume();
    child.stdin.on("error", () => {});
    child.on("error", () => { clearTimeout(timer); reject(new Error("Document renderer is unavailable.")); });
    child.on("close", code => {
      clearTimeout(timer);
      const pdf = Buffer.concat(chunks);
      if (code === 0 && pdf.subarray(0, 5).toString() === "%PDF-") resolve(pdf);
      else reject(new DocumentValidationError(["Template mapping or field length cannot fit the original layout"]));
    });
    child.stdin.end(JSON.stringify(payload));
  });
}

export async function loadDocument(request: DocumentRequest, db = prisma) {
  validateChangeScope(request);
  const policy = await db.policy.findUnique({
    where: { id: request.policyId }, include: { client: true, product: true, sale: true },
  });
  if (!policy) throw new DocumentValidationError(["Policy not found"]);
  const change = request.changeId ? await db.premiumChange.findUnique({ where: { id: request.changeId } }) : undefined;
  if (request.templateId === "increase-legal") {
    const applicable = await applicablePremiumChange(policy, db);
    if (!applicable || applicable.id !== request.changeId)
      throw new DocumentValidationError(["Select the latest approved increase that matches the current policy premium"]);
    throw new DocumentValidationError(["Nicole's 2025 increase letter is historical and cannot be sent for a new increase. An approved campaign is required"]);
  }
  return { policy, change, fields: mergeFields(policy, request.templateId, change) };
}
export async function previewDocument(request: DocumentRequest) {
  if (request.templateId === "welcome-pack-24") {
    const parts = await Promise.all(["welcome-24", "wording-24", "schedule-24", "vas-24"]
      .map(templateId => previewDocument({ ...request, templateId })));
    return runDocumentRenderer({ merge: parts.map(p => p.toString("base64")) });
  }
  const data = await loadDocument(request);
  return runDocumentRenderer({ templateId: request.templateId, version: TEMPLATE_VERSION, fields: data.fields });
}

export async function deliverDocument(request: DocumentRequest & {
  channel?: "email" | "whatsapp";
  password: string; confirm: boolean; passwordSharedSeparately: boolean; idempotencyKey: string;
}, actorId: string, db = prisma, transport = sendPremiumNoticeDocument) {
  validateChangeScope(request);
  const channel = request.channel ?? "whatsapp";
  if (!["email", "whatsapp"].includes(channel)) throw new DocumentValidationError(["Choose email or WhatsApp"]);
  if (request.confirm !== true || request.passwordSharedSeparately !== true)
    throw new DocumentValidationError(["Confirm delivery and sharing the PDF password through a separate agreed channel"]);
  if (typeof request.password !== "string" || !/^[\x21-\x7e]{12,40}$/.test(request.password))
    throw new DocumentValidationError(["A 12–40 character PDF password without spaces"]);
  if (!/^[a-zA-Z0-9-]{16,80}$/.test(request.idempotencyKey))
    throw new DocumentValidationError(["Valid send request identifier"]);
  if (request.templateId === "welcome-pack-24") {
    if (channel !== "email") throw new DocumentValidationError(["The full welcome pack currently requires email"]);
    return deliverWelcomePack(request, actorId, db);
  }
  const id = randomUUID();
  // A durable, unique claim precedes generation and transport; failed/uncertain attempts require review.
  const deliveryKey = `${request.policyId}:${request.templateId}:${request.changeId ?? TEMPLATE_VERSION}${channel === "email" ? ":email" : ""}`;
  const prior: any[] = await db.$queryRaw`SELECT id, status, "policyId", "templateId", "deliveryKey", "templateVersion", sha256
    FROM client_document_archives WHERE "requestKey" = ${request.idempotencyKey}`;
  if (prior.length) {
    if (prior[0].policyId !== request.policyId || prior[0].templateId !== request.templateId ||
        prior[0].deliveryKey !== deliveryKey)
      throw new DocumentValidationError(["Send request identifier belongs to a different document"]);
    return { archiveId: prior[0].id, status: prior[0].status, sha256: prior[0].sha256, templateVersion: prior[0].templateVersion };
  }
  const loaded = await loadDocument(request, db); // No cached preview or caller-supplied client details.
  if (channel === "email") {
    if (!emailConfiguration().configured)
      throw new DocumentValidationError(["Email is not configured; no send attempted"]);
    if (!loaded.policy.client.email) throw new DocumentValidationError(["Client email address"]);
    if ((await domainStatus()).status !== "verified")
      throw new DocumentValidationError(["Resend sender domain verification could not be confirmed; see Integrations"]);
  }
  if (channel === "whatsapp" && loaded.policy.client.isTest)
    throw new DocumentValidationError(["Internal test records may only use email; fake phone numbers must never be contacted"]);
  if (channel === "whatsapp" && transport === sendPremiumNoticeDocument && !getUltraMsgStatus().configured)
    throw new DocumentValidationError(["WhatsApp gateway is not configured; no send attempted"]);
  if (request.templateId === "increase-legal" && ["ACCEPTED", "SENDING", "UNKNOWN"].includes(loaded.change?.noticeStatus ?? ""))
    throw new DocumentValidationError(["This premium notice was already accepted or has an uncertain outcome; reconcile before resending"]);
  const claimed: any[] = await db.$queryRaw`
    INSERT INTO client_document_archives (id, "policyId", "templateId", "templateVersion", "requestKey", "deliveryKey", "actorId", status,channel)
    VALUES (${id}, ${request.policyId}, ${request.templateId}, ${TEMPLATE_VERSION}, ${request.idempotencyKey}, ${deliveryKey}, ${actorId}, 'PREPARING',${channel})
    ON CONFLICT DO NOTHING RETURNING id`;
  if (!claimed.length) throw new DocumentValidationError(["A delivery for this policy and template already exists; review its archive before retrying"]);
  let attempted = false;
  try {
    const pdf = await runDocumentRenderer({ templateId: request.templateId, version: TEMPLATE_VERSION,
      fields: loaded.fields, password: request.password });
    const sha256 = createHash("sha256").update(pdf).digest("hex");
    const filename = `${request.templateId}_${loaded.policy.policyNumber.replace(/[^a-zA-Z0-9_-]/g, "_")}.pdf`;
    // Store exact ENCRYPTED bytes before external side effects, not a regenerated copy.
    await db.$executeRaw`UPDATE client_document_archives SET pdf=${pdf}, sha256=${sha256}, filename=${filename},
      status='SENDING', "attemptedAt"=NOW() WHERE id=${id}`;
    attempted = true;
    const text = "Your personalised LifeSaver document is attached. Use the password provided through the separately agreed channel.";
    const result = channel === "email" ? await sendDocumentEmail({
      to: loaded.policy.client.email!,
      subject: `${loaded.policy.client.isTest ? "[TEST] " : ""}LifeSaver personalised document`,
      text: `${loaded.policy.client.isTest ? "This is an internal test of Cortex document delivery. No action is needed.\n\n" : ""}${text}`,
      attachments: [{ filename, content: pdf }], key: id,
    }) : await transport(loaded.policy.client.cellphone, filename, pdf, text);
    const status = result.sent ? "ACCEPTED" : result.uncertain ? "UNKNOWN" : "FAILED";
    await db.$executeRaw`UPDATE client_document_archives SET status=${status}, "providerId"=${result.providerId},
      "sentAt"=${result.sent ? new Date() : null} WHERE id=${id}`;
    if (channel === "email" && result.providerId) await reconcileEmailEvents(result.providerId, db);
    if (request.changeId && request.templateId === "increase-legal") {
      await db.premiumChange.updateMany({ where: { id: request.changeId, policyId: request.policyId },
        data: { noticeStatus: status, noticeAttemptedAt: new Date(), noticeProviderId: result.providerId,
          noticeError: result.sent ? null : "See personalised Document Archive for this attempt." } });
    }
    return { archiveId: id, status, sha256, templateVersion: TEMPLATE_VERSION };
  } catch (error) {
    await db.$executeRaw`UPDATE client_document_archives SET status=${attempted ? "UNKNOWN" : "FAILED"} WHERE id=${id}`;
    if (error instanceof DocumentValidationError) throw error;
    throw new Error(attempted ? "Delivery outcome uncertain. Review the archive; do not resend." : "Document preparation failed. No delivery was attempted.");
  }
}
