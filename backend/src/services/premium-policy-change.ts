import { Prisma, PrismaClient } from "@prisma/client";
import { startPdfBuffer, finishPdf } from "../lib/pdf";
import { renderPremiumIncreasePdf } from "../lib/premium-notice-pdf";
import { sendPremiumNoticeDocument } from "./premium-notice-transport";

export class PremiumPolicyError extends Error {
  constructor(public statusCode: number, message: string) { super(message); }
}

type Database = Pick<PrismaClient, "$transaction">;

async function lockPolicy(tx: Prisma.TransactionClient, policyId: number) {
  // The policy row serializes requests and approvals for the same policy.
  await tx.$queryRaw`SELECT id FROM policies WHERE id = ${policyId} FOR UPDATE`;
  const policy = await tx.policy.findUnique({ where: { id: policyId } });
  if (!policy) throw new PremiumPolicyError(404, "Native policy not found.");
  if (policy.status !== "ACTIVE") throw new PremiumPolicyError(409, "Only ACTIVE native policies can have their premium changed.");
  return policy;
}

export async function requestPolicyPremiumChange(db: Database, input: {
  policyId: number; expectedAmount: number; newAmount: number; reason: string;
  effectiveDate: string; actorId: number; ipAddress: string | null;
}) {
  return db.$transaction(async (tx) => {
    const policy = await lockPolicy(tx, input.policyId);
    if (!policy.premiumAmount.equals(input.expectedAmount))
      throw new PremiumPolicyError(409, "Policy premium has changed. Refresh and review the current amount.");
    if (policy.premiumAmount.equals(input.newAmount))
      throw new PremiumPolicyError(400, "New premium must differ from the current premium.");
    const pending = await tx.premiumChange.findFirst({ where: { policyId: input.policyId, status: "PENDING" } });
    if (pending) throw new PremiumPolicyError(409, "There is already a pending premium change for this policy.");
    const change = await tx.premiumChange.create({
      data: { policyId: input.policyId, oldAmount: policy.premiumAmount, newAmount: input.newAmount,
        reason: input.reason, effectiveDate: new Date(`${input.effectiveDate}T00:00:00.000Z`) },
    });
    await tx.auditLog.create({ data: {
      userId: String(input.actorId), action: "REQUEST", entity: "PremiumChange",
      entityId: String(change.id), details: { policyId: input.policyId, oldAmount: policy.premiumAmount.toString(), newAmount: input.newAmount },
      ipAddress: input.ipAddress,
    } });
    return change;
  });
}

export async function decidePolicyPremiumChange(db: Database, input: {
  id: number; status: "APPROVED" | "REJECTED"; actorId: number; ipAddress: string | null;
  confirmed: boolean; now?: Date;
}) {
  if (input.status === "APPROVED" && !input.confirmed)
    throw new PremiumPolicyError(400, "Explicit approval and statutory notice confirmation is required.");
  return db.$transaction(async (tx) => {
    // Read policy ID, then lock policy first (same order as request) before re-reading status.
    const initial = await tx.premiumChange.findUnique({ where: { id: input.id } });
    if (!initial) throw new PremiumPolicyError(404, "Premium change request not found.");
    const policy = await lockPolicy(tx, initial.policyId);
    const existing = await tx.premiumChange.findUnique({ where: { id: input.id } });
    if (!existing || existing.status !== "PENDING")
      throw new PremiumPolicyError(409, "This premium change request has already been processed.");
    if (input.status === "APPROVED") {
      const today = (input.now ?? new Date()).toISOString().slice(0, 10);
      if (existing.effectiveDate.toISOString().slice(0, 10) > today)
        throw new PremiumPolicyError(409, "Effective date is in the future. Leave pending and approve manually on or after that date; no scheduler is configured.");
      if (!policy.premiumAmount.equals(existing.oldAmount))
        throw new PremiumPolicyError(409, "Policy premium changed since this request. Reject it and create a new request using the current amount.");
      await tx.policy.update({ where: { id: policy.id }, data: { premiumAmount: existing.newAmount } });
    }
    const changed = await tx.premiumChange.updateMany({
      where: { id: input.id, status: "PENDING" },
      data: { status: input.status, approvedBy: String(input.actorId) },
    });
    if (changed.count !== 1) throw new PremiumPolicyError(409, "This request was already processed.");
    await tx.auditLog.create({ data: {
      userId: String(input.actorId), action: input.status === "APPROVED" ? "APPROVE" : "REJECT",
      entity: "PremiumChange", entityId: String(input.id),
      details: { policyId: policy.id, oldAmount: existing.oldAmount.toString(), newAmount: existing.newAmount.toString() },
      ipAddress: input.ipAddress,
    } });
    return tx.premiumChange.findUniqueOrThrow({ where: { id: input.id } });
  });
}

type NoticeDb = Pick<PrismaClient, "premiumChange">;
// Injecting transport allows a no-network unit test. Never infer delivery from acceptance.
export async function dispatchPremiumNotice(
  db: NoticeDb, id: number, send: typeof sendPremiumNoticeDocument = sendPremiumNoticeDocument,
) {
  const claim = await db.premiumChange.updateMany({
    where: { id, status: "APPROVED", noticeStatus: { in: ["NOT_SENT", "FAILED"] } },
    data: { noticeStatus: "SENDING", noticeAttemptedAt: new Date(), noticeError: null },
  });
  if (claim.count !== 1)
    throw new PremiumPolicyError(409, "Notice is already accepted, in progress, or has an uncertain outcome. Do not resend without reconciling the provider.");
  let status = "FAILED";
  let error: string | null = null;
  let providerId: string | null = null;
  try {
    const change = await db.premiumChange.findUniqueOrThrow({
      where: { id }, include: { policy: { include: { client: true, product: true } } },
    });
    const client = change.policy.client;
    if (!client.cellphone) error = "Client has no cellphone number. Add a valid number, then retry.";
    else {
      const { doc, done } = startPdfBuffer({ title: "Premium Adjustment Notice", reference: change.policy.policyNumber });
      renderPremiumIncreasePdf(doc, change);
      finishPdf(doc);
      const pdf = await done;
      const result = await send(client.cellphone,
        `PremiumIncrease_${change.policy.policyNumber.replace(/[^a-zA-Z0-9_-]/g, "_")}.pdf`, pdf,
        `Hi ${client.firstName}, please find an important notice about the premium on your policy ${change.policy.policyNumber} attached.`);
      if (result.sent) { status = "ACCEPTED"; providerId = result.providerId ?? null; }
      else if (!result.configured) error = "WhatsApp gateway is not configured. Notice not sent; retry after configuration.";
      else if (!result.uncertain) error = result.error ?? "Gateway declined the notice request. Review configuration and retry.";
      else {
        // A transport error may mean the provider received the request: never automatically retry it.
        status = "UNKNOWN";
        error = "Gateway did not confirm acceptance. Reconcile with provider before any new attempt.";
      }
    }
  } catch {
    // Rendering/DB failure may happen before sending, but conservatively treat the result as uncertain.
    status = "UNKNOWN";
    error = "Notice outcome uncertain. Reconcile before attempting to resend.";
  }
  await db.premiumChange.updateMany({
    where: { id, noticeStatus: "SENDING" },
    data: { noticeStatus: status, noticeError: error, noticeProviderId: providerId },
  });
  return db.premiumChange.findUniqueOrThrow({ where: { id } });
}