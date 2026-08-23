import { Router, Response } from "express";
import prisma from "../lib/prisma";
import { authenticate, AuthRequest } from "../middleware/auth";
import { sastPeriodMonth } from "../services/activation-remuneration";

const router = Router();

router.use(authenticate);

// ─── GET /api/leaderboard ───────────────────────────────────────────────────

router.get("/", async (req: AuthRequest, res: Response) => {
  try {
    const period = (req.query.period as string | undefined) ?? "all_time";
    const now = new Date();
    const activityStart =
      period === "this_week"
        ? new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000)
        : period === "this_month"
          ? sastPeriodMonth(now)
          : undefined;

    const ambassadors = await prisma.ambassador.findMany({
      where: { isActive: true, role: "AMBASSADOR" },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        tier: true,
        referrals: {
          where: activityStart ? { createdAt: { gte: activityStart } } : undefined,
          select: { id: true },
        },
        activationEarnings: {
          where: {
            status: "EARNED",
            ...(activityStart ? { activatedAt: { gte: activityStart } } : {}),
          },
          select: { amount: true },
        },
        activationBonuses: {
          where: {
            status: "EARNED",
            ...(activityStart
              ? period === "this_week"
                ? { createdAt: { gte: activityStart } }
                : { periodMonth: { gte: activityStart } }
              : {}),
          },
          select: { amount: true },
        },
      },
      take: 50,
    });

    const ranked = ambassadors
      .map((a) => {
        const activationEarnings = a.activationEarnings.reduce(
          (sum, earning) => sum + Number(earning.amount),
          0
        );
        const monthlyBonuses = a.activationBonuses.reduce(
          (sum, bonus) => sum + Number(bonus.amount),
          0
        );
        return {
          name: `${a.firstName} ${a.lastName}`,
          referrals: a.referrals.length,
          activations: a.activationEarnings.length,
          earnings: activationEarnings + monthlyBonuses,
          tier: a.tier ?? "Bronze",
          trend: "same" as const,
        };
      })
      .sort((a, b) => b.activations - a.activations || b.earnings - a.earnings)
      .map((a, i) => ({ ...a, rank: i + 1 }));

    res.json({ success: true, data: ranked });
  } catch (error) {
    console.error("Leaderboard error:", error);
    res.status(500).json({ success: false, error: "An unexpected error occurred." });
  }
});

export default router;
