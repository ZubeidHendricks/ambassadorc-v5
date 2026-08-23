import { Router, Response } from "express";
import prisma from "../lib/prisma";
import { authenticate, AuthRequest } from "../middleware/auth";
import { sastPeriodMonth } from "../services/activation-remuneration";

const router = Router();
const SAST_OFFSET_MS = 2 * 60 * 60 * 1000;

router.use(authenticate);

type MonthlyLedgerRow = {
  month: number;
  year: number;
  referralCount: number;
  activationCount: number;
  activationEarnings: number;
  monthlyBonus: number;
  dataFee: number;
  totalEarnings: number;
};

function sastMonthParts(value: Date) {
  const local = new Date(value.getTime() + SAST_OFFSET_MS);
  return { year: local.getUTCFullYear(), month: local.getUTCMonth() + 1 };
}

async function loadDashboardLedger(ambassadorId: number) {
  const [referrals, earnings, bonuses, totalLeads, recentPayments] = await Promise.all([
    prisma.referral.findMany({
      where: { ambassadorId },
      select: { createdAt: true, status: true },
    }),
    prisma.activationEarning.findMany({
      where: { ambassadorId, status: "EARNED" },
      select: { amount: true, dataFee: true, periodMonth: true },
    }),
    prisma.activationMonthlyBonus.findMany({
      where: { ambassadorId, status: "EARNED" },
      select: { amount: true, periodMonth: true },
    }),
    prisma.lead.count({ where: { ambassadorId, referralId: { not: null } } }),
    prisma.ambassadorPayment.findMany({
      where: { ambassadorId, type: "ACTIVATION_LEDGER" },
      orderBy: { createdAt: "desc" },
      take: 5,
      select: {
        id: true,
        amount: true,
        type: true,
        status: true,
        reference: true,
        paidAt: true,
        createdAt: true,
      },
    }),
  ]);

  const monthly = new Map<string, MonthlyLedgerRow>();
  const rowFor = (year: number, month: number) => {
    const key = `${year}-${month}`;
    const existing = monthly.get(key);
    if (existing) return existing;
    const row: MonthlyLedgerRow = {
      month,
      year,
      referralCount: 0,
      activationCount: 0,
      activationEarnings: 0,
      monthlyBonus: 0,
      dataFee: 0,
      totalEarnings: 0,
    };
    monthly.set(key, row);
    return row;
  };

  for (const referral of referrals) {
    const { year, month } = sastMonthParts(referral.createdAt);
    rowFor(year, month).referralCount++;
  }
  for (const earning of earnings) {
    const { year, month } = sastMonthParts(earning.periodMonth);
    const row = rowFor(year, month);
    row.activationCount++;
    row.activationEarnings += Number(earning.amount);
    row.dataFee += Number(earning.dataFee);
  }
  for (const bonus of bonuses) {
    const { year, month } = sastMonthParts(bonus.periodMonth);
    rowFor(year, month).monthlyBonus += Number(bonus.amount);
  }
  for (const row of monthly.values()) {
    row.totalEarnings = row.activationEarnings + row.monthlyBonus;
  }

  const currentPeriod = sastPeriodMonth(new Date());
  const currentParts = sastMonthParts(currentPeriod);
  const thisMonth = rowFor(currentParts.year, currentParts.month);
  const activityEarnings = Array.from({ length: 12 }, (_, index) => {
    return monthly.get(`${currentParts.year}-${index + 1}`) ?? {
      month: index + 1,
      year: currentParts.year,
      referralCount: 0,
      activationCount: 0,
      activationEarnings: 0,
      monthlyBonus: 0,
      dataFee: 0,
      totalEarnings: 0,
    };
  });

  return {
    referrals,
    earnings,
    bonuses,
    totalLeads,
    recentPayments,
    thisMonth,
    activityEarnings,
    monthlyStats: Array.from(monthly.values()).sort((a, b) =>
      a.year === b.year ? b.month - a.month : b.year - a.year
    ),
    currentYear: currentParts.year,
  };
}

router.get("/stats", async (req: AuthRequest, res: Response) => {
  try {
    const ledger = await loadDashboardLedger(req.ambassador!.id);
    const activationEarnings = ledger.earnings.reduce((sum, row) => sum + Number(row.amount), 0);
    const monthlyBonus = ledger.bonuses.reduce((sum, row) => sum + Number(row.amount), 0);
    const dataFee = ledger.earnings.reduce((sum, row) => sum + Number(row.dataFee), 0);

    res.json({
      success: true,
      data: {
        totalReferrals: ledger.referrals.length,
        totalLeads: ledger.totalLeads,
        monthlyStats: ledger.monthlyStats,
        thisMonth: ledger.thisMonth,
        yearlyTotal: {
          year: ledger.currentYear,
          referralCount: ledger.activityEarnings.reduce((sum, row) => sum + row.referralCount, 0),
          activationCount: ledger.activityEarnings.reduce((sum, row) => sum + row.activationCount, 0),
        },
        earnings: {
          activationCount: ledger.earnings.length,
          activationEarnings,
          monthlyBonus,
          dataFee,
          totalEarnings: activationEarnings + monthlyBonus,
        },
        activityEarnings: ledger.activityEarnings,
        recentPayments: ledger.recentPayments.map((payment) => ({
          ...payment,
          amount: Number(payment.amount),
        })),
      },
    });
  } catch (error) {
    console.error("Dashboard stats error:", error);
    res.status(500).json({ success: false, error: "An unexpected error occurred." });
  }
});

router.get("/stats/monthly", async (req: AuthRequest, res: Response) => {
  try {
    const ledger = await loadDashboardLedger(req.ambassador!.id);
    res.json({
      success: true,
      data: {
        year: ledger.currentYear,
        months: ledger.activityEarnings.map((row) => ({
          month: row.month,
          year: row.year,
          referrals: { total: row.referralCount },
          activations: {
            total: row.activationCount,
            earnings: row.activationEarnings,
            bonus: row.monthlyBonus,
            dataFee: row.dataFee,
          },
        })),
      },
    });
  } catch (error) {
    console.error("Monthly stats error:", error);
    res.status(500).json({ success: false, error: "An unexpected error occurred." });
  }
});

export default router;