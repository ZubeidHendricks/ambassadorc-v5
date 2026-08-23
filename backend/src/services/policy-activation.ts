import { PolicyStatus, Prisma, PrismaClient } from "@prisma/client";
import { creditActiveSale, reverseActiveSaleCredit } from "./activation-remuneration";

type Db = PrismaClient | Prisma.TransactionClient;

export const POLICY_STATUS_TRANSITIONS: Record<PolicyStatus, PolicyStatus[]> = {
  PENDING: ["ACTIVE", "CANCELLED"],
  ACTIVE: ["LAPSED", "CANCELLED"],
  LAPSED: ["ACTIVE", "CANCELLED"],
  CANCELLED: [],
};

export async function transitionLinkedPolicyStatus(
  db: Db,
  policyId: number,
  nextStatus: PolicyStatus,
) {
  const existing = await db.policy.findUnique({ where: { id: policyId } });
  if (!existing) throw new Error(`Policy ${policyId} was not found.`);
  if (
    nextStatus !== existing.status
    && !POLICY_STATUS_TRANSITIONS[existing.status].includes(nextStatus)
  ) {
    throw new Error(`Policy status cannot change from ${existing.status} to ${nextStatus}.`);
  }
  if (nextStatus === existing.status) return { policy: existing, previousStatus: existing.status };

  const policy = await db.policy.update({
    where: { id: policyId },
    data: {
      status: nextStatus,
      endDate: ["CANCELLED", "LAPSED"].includes(nextStatus)
        ? new Date()
        : nextStatus === "ACTIVE"
          ? null
          : undefined,
    },
  });

  if (existing.saleId) {
    if (nextStatus === "ACTIVE") {
      const sale = await db.sale.findUnique({
        where: { id: existing.saleId },
        select: { status: true, referralId: true },
      });
      if (!sale || !["QA_APPROVED", "CANCELLED", "ACTIVE"].includes(sale.status)) {
        throw new Error("The linked sale is not ready for policy activation.");
      }
      await db.sale.update({ where: { id: existing.saleId }, data: { status: "ACTIVE" } });
      const result = await creditActiveSale(db, existing.saleId);
      if (!result.credited && result.reason !== "UNMATCHED_ATTRIBUTION") {
        throw new Error(`The linked sale could not be credited: ${result.reason}.`);
      }
      if (sale.referralId) {
        await db.referral.update({
          where: { id: sale.referralId },
          data: { status: "CONVERTED" },
        });
      }
    } else if (existing.status === "ACTIVE" && ["LAPSED", "CANCELLED"].includes(nextStatus)) {
      await db.sale.update({ where: { id: existing.saleId }, data: { status: "CANCELLED" } });
      await reverseActiveSaleCredit(db, existing.saleId);
    }
  }

  return { policy, previousStatus: existing.status };
}