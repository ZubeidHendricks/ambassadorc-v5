import { randomUUID, createHash } from "node:crypto";
import prisma from "../lib/prisma";
import { DocumentValidationError, DocumentRequest, loadDocument, runDocumentRenderer, TEMPLATE_VERSION } from "./personalised-documents";
import { domainStatus, emailConfiguration, sendDocumentEmail } from "./resend-delivery";
import { reconcileEmailEvents } from "../routes/resend-webhook";

export const welcomePackTemplates = ["welcome-24", "wording-24", "schedule-24", "vas-24"];
export async function deliverWelcomePack(request: DocumentRequest & { password: string; idempotencyKey: string },
  actorId: string, db = prisma, email = sendDocumentEmail,
  preflight = async () => emailConfiguration().configured && (await domainStatus()).status === "verified") {
  const deliveryKey = `${request.policyId}:welcome-pack-24:${TEMPLATE_VERSION}:email`;
  const prior: any[] = await db.$queryRaw`SELECT id,status,"policyId","deliveryKey" FROM document_email_packs WHERE "requestKey"=${request.idempotencyKey}`;
  if (prior.length) {
    if (prior[0].deliveryKey !== deliveryKey) throw new DocumentValidationError(["Send identifier belongs to another pack"]);
    return { archiveId: prior[0].id, status: prior[0].status, sha256: null, templateVersion: TEMPLATE_VERSION };
  }
  if (!await preflight()) throw new DocumentValidationError(["Email is not configured or the sender domain is not verified"]);
  // All four documents validated before any durable claim or external send.
  const documents = [];
  for (const templateId of welcomePackTemplates) documents.push({
    templateId, ...await loadDocument({ policyId: request.policyId, templateId }, db),
  });
  const client = documents[0].policy.client;
  if (!client.email) throw new DocumentValidationError(["Client email address"]);
  const id = randomUUID();
  const archiveIds = documents.map(() => randomUUID());
  try {
    await db.$transaction(async tx => {
      await tx.$executeRaw`INSERT INTO document_email_packs (id,"policyId","deliveryKey","requestKey",status)
        VALUES (${id},${request.policyId},${deliveryKey},${request.idempotencyKey},'PREPARING')`;
      for (const [index, doc] of documents.entries()) {
        // Same keys as a single-document email: packs cannot bypass earlier sends.
        const key = `${request.policyId}:${doc.templateId}:${TEMPLATE_VERSION}:email`;
        await tx.$executeRaw`INSERT INTO client_document_archives
          (id,"policyId","templateId","templateVersion","requestKey","deliveryKey","actorId",status,channel)
          VALUES (${archiveIds[index]},${request.policyId},${doc.templateId},${TEMPLATE_VERSION},
          ${`${id}-${index}`},${key},${actorId},'PREPARING','email')`;
      }
    });
  } catch { throw new DocumentValidationError(["This pack or one of its documents already has an attempt; review the archive instead of resending"]); }
  let attempted = false;
  try {
    const attachments = [];
    for (const [index, doc] of documents.entries()) {
      const pdf = await runDocumentRenderer({ templateId: doc.templateId, fields: doc.fields, password: request.password });
      const filename = `${doc.templateId}_${doc.policy.policyNumber.replace(/[^a-zA-Z0-9_-]/g, "_")}.pdf`;
      const sha = createHash("sha256").update(pdf).digest("hex");
      await db.$executeRaw`UPDATE client_document_archives SET pdf=${pdf},filename=${filename},sha256=${sha} WHERE id=${archiveIds[index]}`;
      attachments.push({ filename, content: pdf });
    }
    // No external call until every exact encrypted attachment is durably archived.
    await db.$executeRaw`UPDATE client_document_archives SET status='SENDING',"attemptedAt"=NOW() WHERE id=ANY(${archiveIds}::text[])`;
    await db.$executeRaw`UPDATE document_email_packs SET status='SENDING' WHERE id=${id}`;
    attempted = true;
    const result = await email({ to: client.email,
      subject: `${client.isTest ? "[TEST] " : ""}LifeSaver24 welcome pack`,
      text: `${client.isTest ? "This is an internal test of Cortex document delivery. No action is needed.\n\n" : ""}Your personalised LifeSaver24 welcome pack is attached. Use the password provided through the separate agreed channel.`,
      attachments, key: id });
    const status = result.sent ? "ACCEPTED" : result.uncertain ? "UNKNOWN" : "FAILED";
    await db.$transaction(async tx => {
      await tx.$executeRaw`UPDATE document_email_packs SET status=${status},"providerId"=${result.providerId} WHERE id=${id}`;
      await tx.$executeRaw`UPDATE client_document_archives SET status=${status},"providerId"=${result.providerId},
        "sentAt"=${result.sent ? new Date() : null} WHERE id=ANY(${archiveIds}::text[])`;
    });
    if (result.providerId) await reconcileEmailEvents(result.providerId, db);
    return { archiveId: id, status, sha256: null, templateVersion: TEMPLATE_VERSION };
  } catch {
    const status = attempted ? "UNKNOWN" : "FAILED";
    await db.$executeRaw`UPDATE document_email_packs SET status=${status} WHERE id=${id}`;
    await db.$executeRaw`UPDATE client_document_archives SET status=${status} WHERE id=ANY(${archiveIds}::text[])`;
    throw new Error(attempted ? "Outcome uncertain; review archive, do not resend." : "Pack preparation failed. Nothing was sent.");
  }
}
