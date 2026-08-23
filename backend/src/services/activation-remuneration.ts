import { Prisma, PrismaClient } from "@prisma/client";

export const ACTIVATION_EARNING_RANDS = 100;
export const ACTIVATION_DATA_FEE_RANDS = 5;
export const MONTHLY_BONUS_RANDS = 1000;
export const MONTHLY_BONUS_THRESHOLD = 11;

type Db = PrismaClient | Prisma.TransactionClient;

export async function lockActivationLedgerPeriod(
  db: Db,
  ambassadorId: number,
  periodMonth: Date,
) {
  const local = new Date(periodMonth.getTime() + 2 * 60 * 60 * 1000);
  const monthIndex = local.getUTCFullYear() * 12 + local.getUTCMonth();
  const lockKey = (BigInt(ambassadorId) << 32n) + BigInt(monthIndex);
  await db.$queryRaw`SELECT pg_advisory_xact_lock(${lockKey})::text AS "locked"`;
}

/** Calendar month boundaries are South African local time (UTC+2, no DST). */
export function sastPeriodMonth(value: Date): Date {
  const local = new Date(value.getTime() + 2 * 60 * 60 * 1000);
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1) - 2 * 60 * 60 * 1000);
}

export function nextSastPeriodMonth(periodMonth: Date): Date {
  const local = new Date(periodMonth.getTime() + 2 * 60 * 60 * 1000);
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth() + 1, 1) - 2 * 60 * 60 * 1000);
}

export function sastPeriodLabel(periodMonth: Date): string {
  const local = new Date(periodMonth.getTime() + 2 * 60 * 60 * 1000);
  return `${local.getUTCFullYear()}-${String(local.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function remunerationForActivations(activations: number) {
  const activationEarnings = activations * ACTIVATION_EARNING_RANDS;
  const bonus = activations >= MONTHLY_BONUS_THRESHOLD ? MONTHLY_BONUS_RANDS : 0;
  return {
    activations,
    activationEarnings,
    bonus,
    totalPayment: activationEarnings + bonus,
    dataFee: activations * ACTIVATION_DATA_FEE_RANDS,
  };
}

export async function creditActiveSale(db: Db, saleId: number, activatedAt?: Date) {
  const sale = await db.sale.findUnique({
    where: { id: saleId },
    select: {
      id: true,
      status: true,
      referralId: true,
      leadId: true,
      attributedAmbassadorId: true,
      updatedAt: true,
      policy: { select: { status: true } },
      referral: { select: { ambassadorId: true } },
    },
  });
  if (!sale) throw new Error(`Sale ${saleId} was not found.`);
  if (sale.status !== "ACTIVE") return { credited: false, reason: "SALE_NOT_ACTIVE" as const };
  if (sale.policy?.status !== "ACTIVE") return { credited: false, reason: "POLICY_NOT_ACTIVE" as const };
  if (!sale.referralId || !sale.attributedAmbassadorId || !sale.referral) {
    return { credited: false, reason: "UNMATCHED_ATTRIBUTION" as const };
  }
  if (sale.referral.ambassadorId !== sale.attributedAmbassadorId) {
    throw new Error(`Sale ${saleId} has inconsistent referral attribution.`);
  }

  const effectiveActivation = activatedAt ?? sale.updatedAt;
  const periodMonth = sastPeriodMonth(effectiveActivation);
  await lockActivationLedgerPeriod(db, sale.attributedAmbassadorId, periodMonth);
  const existingEarning = await db.activationEarning.findUnique({
    where: { saleId },
    select: { status: true },
  });
  const earning = await db.activationEarning.upsert({
    where: { saleId },
    create: {
      saleId,
      referralId: sale.referralId,
      leadId: sale.leadId,
      ambassadorId: sale.attributedAmbassadorId,
      amount: ACTIVATION_EARNING_RANDS,
      dataFee: ACTIVATION_DATA_FEE_RANDS,
      activatedAt: effectiveActivation,
      periodMonth,
      status: "EARNED",
    },
    update: existingEarning?.status === "REVERSED"
      ? {
          referralId: sale.referralId,
          leadId: sale.leadId,
          ambassadorId: sale.attributedAmbassadorId,
          amount: ACTIVATION_EARNING_RANDS,
          dataFee: ACTIVATION_DATA_FEE_RANDS,
          activatedAt: effectiveActivation,
          periodMonth,
          paymentId: null,
          status: "EARNED",
          reversedAt: null,
          reversalReason: null,
        }
      : {},
  });
  const count = await db.activationEarning.count({
    where: { ambassadorId: earning.ambassadorId, periodMonth: earning.periodMonth, status: "EARNED" },
  });
  if (count >= MONTHLY_BONUS_THRESHOLD) {
    const existingBonus = await db.activationMonthlyBonus.findUnique({
      where: {
        ambassadorId_periodMonth: {
          ambassadorId: earning.ambassadorId,
          periodMonth: earning.periodMonth,
        },
      },
      select: { status: true },
    });
    await db.activationMonthlyBonus.upsert({
      where: { ambassadorId_periodMonth: { ambassadorId: earning.ambassadorId, periodMonth: earning.periodMonth } },
      create: {
        ambassadorId: earning.ambassadorId,
        periodMonth: earning.periodMonth,
        amount: MONTHLY_BONUS_RANDS,
        status: "EARNED",
      },
      update: existingBonus?.status === "REVERSED"
        ? {
            amount: MONTHLY_BONUS_RANDS,
            paymentId: null,
            status: "EARNED",
            reversedAt: null,
            reversalReason: null,
          }
        : {},
    });
  }
  return { credited: true, earning };
}

export async function reverseActiveSaleCredit(db: Db, saleId: number) {
  const identity = await db.activationEarning.findUnique({
    where: { saleId },
    select: { ambassadorId: true, periodMonth: true },
  });
  if (!identity) return { reversed: false, reason: "NO_EARNING" as const };
  await lockActivationLedgerPeriod(db, identity.ambassadorId, identity.periodMonth);
  const earning = await db.activationEarning.findUnique({
    where: { saleId },
    include: {
      payment: { select: { id: true, status: true } },
    },
  });
  if (!earning) return { reversed: false, reason: "NO_EARNING" as const };
  if (earning.status === "REVERSED") {
    return { reversed: false, reason: "ALREADY_REVERSED" as const };
  }
  if (earning.payment?.status === "PAID") {
    throw new Error(`Sale ${saleId} already belongs to a paid ambassador payment; manual reversal is required.`);
  }

  const bonus = await db.activationMonthlyBonus.findUnique({
    where: {
      ambassadorId_periodMonth: {
        ambassadorId: earning.ambassadorId,
        periodMonth: earning.periodMonth,
      },
    },
    include: {
      payment: { select: { id: true, status: true } },
    },
  });
  const remainingActivationCount = await db.activationEarning.count({
    where: {
      ambassadorId: earning.ambassadorId,
      periodMonth: earning.periodMonth,
      status: "EARNED",
      id: { not: earning.id },
    },
  });
  const removeBonus = Boolean(bonus && remainingActivationCount < MONTHLY_BONUS_THRESHOLD);
  if (removeBonus && bonus?.payment?.status === "PAID") {
    throw new Error(`Sale ${saleId} would invalidate a paid monthly bonus; manual reversal is required.`);
  }

  const paymentIds = new Set<number>();
  if (earning.paymentId) paymentIds.add(earning.paymentId);
  if (removeBonus && bonus?.paymentId) paymentIds.add(bonus.paymentId);

  const reversedAt = new Date();
  await db.activationEarning.update({
    where: { id: earning.id },
    data: {
      status: "REVERSED",
      reversedAt,
      reversalReason: "Linked policy is no longer active.",
    },
  });
  if (removeBonus && bonus) {
    await db.activationMonthlyBonus.update({
      where: { id: bonus.id },
      data: {
        status: "REVERSED",
        reversedAt,
        reversalReason: "Monthly active-policy count fell below 11.",
      },
    });
  }

  for (const paymentId of paymentIds) {
    const [earnings, bonuses] = await Promise.all([
      db.activationEarning.aggregate({ where: { paymentId, status: "EARNED" }, _sum: { amount: true } }),
      db.activationMonthlyBonus.aggregate({ where: { paymentId, status: "EARNED" }, _sum: { amount: true } }),
    ]);
    const amount = Number(earnings._sum.amount ?? 0) + Number(bonuses._sum.amount ?? 0);
    const updated = await db.ambassadorPayment.updateMany({
      where: { id: paymentId, status: "PENDING" },
      data: amount > 0
        ? { amount }
        : {
            amount: 0,
            status: "CANCELLED",
            notes: "Cancelled automatically because no eligible attributed activations remain.",
          },
    });
    if (updated.count !== 1) {
      throw new Error(`Ambassador payment ${paymentId} changed while the activation was being reversed; retry or review manually.`);
    }
  }

  return { reversed: true, removedBonus: removeBonus };
}

export async function reconcileActiveSales(prisma: PrismaClient, periodMonth?: Date) {
  const where: Prisma.SaleWhereInput = {
    status: "ACTIVE",
    policy: { is: { status: "ACTIVE" } },
    OR: [
      { activationEarning: { is: null } },
      { activationEarning: { is: { status: "REVERSED" } } },
    ],
  };
  if (periodMonth) {
    const end = nextSastPeriodMonth(periodMonth);
    where.updatedAt = { gte: periodMonth, lt: end };
  }
  const sales = await prisma.sale.findMany({ where, select: { id: true } });
  let credited = 0;
  let unmatched = 0;
  for (const sale of sales) {
    const result = await prisma.$transaction((tx) => creditActiveSale(tx, sale.id));
    if (result.credited) credited++;
    else if (result.reason === "UNMATCHED_ATTRIBUTION") unmatched++;
  }
  return { scanned: sales.length, credited, unmatched };
}
