import prisma from "../lib/prisma";
import { withTestRecords } from "../lib/test-records";
import { domainStatus, emailConfiguration } from "./resend-delivery";
import { deliverDocument, DocumentValidationError, loadDocument, runDocumentRenderer } from "./personalised-documents";
import { welcomePackTemplates } from "./document-email-pack";

// One specifically authorised internal run, not an editable bulk-send facility.
export const internalWelcomeRecipients = [
  { firstName: "Ian", lastName: "Friederang", email: "ian@lifesaver.co.za" },
  { firstName: "Monroe", lastName: "Kunz", email: "monroek@vitallegal.co.za" },
  { firstName: "Nicole", lastName: "Viljoen", email: "nicolev@vitallegal.co.za" },
  { firstName: "Zubeid", lastName: "Hendricks", email: "zubeidhendricks@gmail.com" },
] as const;

export async function runInternalWelcomeTest(actorId: number, input: {
  password: string; confirm: boolean; passwordSharedSeparately: boolean;
}) {
  if (input.confirm !== true || input.passwordSharedSeparately !== true || !/^[\x21-\x7e]{12,40}$/.test(input.password ?? ""))
    throw new DocumentValidationError(["A 12–40 character password and confirmation of separate password sharing are required"]);
  if (!emailConfiguration().configured) throw new DocumentValidationError(["Email is not configured; no records created or sends attempted"]);
  if (!emailConfiguration().webhookConfigured) throw new DocumentValidationError(["Signed delivery webhook is not configured"]);
  if ((await domainStatus()).status !== "verified") throw new DocumentValidationError(["Sender domain verification required"]);
  const admin = await prisma.ambassador.findFirst({ where: { id: actorId, role: "ADMIN", isActive: true } });
  if (!admin) throw new DocumentValidationError(["Active administrator required"]);
  return withTestRecords(async () => {
    const products = await prisma.product.findMany({ where: { isActive: true } });
    const product = products.find(p => p.name.toLowerCase().replace(/[^a-z0-9]/g, "").includes("lifesaver24"));
    if (!product) throw new DocumentValidationError(["LifeSaver24 product not found"]);
    const policies = await prisma.$transaction(async tx => {
      const result = [];
      for (const [index, recipient] of internalWelcomeRecipients.entries()) {
        const policyNumber = `INTERNAL-TEST-LS24-${index + 1}`;
        const existing = await tx.policy.findUnique({ where: { policyNumber }, include: { client: true } });
        if (existing) {
          if (!existing.client.isTest || existing.client.email !== recipient.email ||
              existing.client.firstName !== recipient.firstName || existing.client.lastName !== recipient.lastName)
            throw new DocumentValidationError(["Existing internal test record does not match the authorised recipient"]);
          result.push(existing);
          continue;
        }
        const client = await tx.client.create({ data: {
          ...recipient, isTest: true, title: "Mx", idNumber: `000000000000${index + 1}`,
          cellphone: "0000000000", address1: "Test address", address2: "Test suburb", address3: "Test city", addressCode: "0000",
        } });
        const sale = await tx.sale.create({ data: { clientId: client.id, productId: product.id, agentId: admin.id,
          status: "NEW", source: "INTERNAL_DOCUMENT_TEST", capturedBy: "Internal test",
          tierName: "Basic", premiumAmount: 259, collectionMethod: "PERSAL", persalNumber: "00000000" } });
        result.push(await tx.policy.create({ data: { policyNumber, clientId: client.id, productId: product.id,
          saleId: sale.id, premiumAmount: 259, status: "PENDING", startDate: new Date("2026-01-01T00:00:00Z") } }));
      }
      return result;
    });
    // Preflight every client's complete original pack before sending the first.
    for (const policy of policies) for (const templateId of welcomePackTemplates) {
      const loaded = await loadDocument({ policyId: policy.id, templateId });
      await runDocumentRenderer({ templateId, fields: loaded.fields, password: input.password });
    }
    const outcomes = [];
    let stopped = false;
    for (const [index, policy] of policies.entries()) {
      const recipient = internalWelcomeRecipients[index];
      if (stopped) { outcomes.push({ email: recipient.email, status: "NOT_ATTEMPTED" }); continue; }
      try {
        const outcome = await deliverDocument({ ...input, channel: "email", policyId: policy.id,
          templateId: "welcome-pack-24", idempotencyKey: `internal-ls24-authorised-once-${index + 1}` }, String(actorId));
        outcomes.push({ email: recipient.email, ...outcome });
        if (outcome.status !== "ACCEPTED") stopped = true;
      } catch {
        outcomes.push({ email: recipient.email, status: "BLOCKED_REVIEW_ARCHIVE" });
        stopped = true;
      }
    }
    return outcomes;
  });
}
