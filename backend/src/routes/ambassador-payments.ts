import { Router, Request, Response } from "express";
import prisma from "../lib/prisma";
import { authenticate, AuthRequest } from "../middleware/auth";
import { buildFnbRecipientsCsv, validateRecipient } from "../services/fnb-recipients";
import {
  lockActivationLedgerPeriod,
  nextSastPeriodMonth,
  reconcileActiveSales,
  sastPeriodLabel,
  sastPeriodMonth,
} from "../services/activation-remuneration";

const router = Router();
router.use(authenticate);

function requireAdmin(req: Request, res: Response): boolean {
  const user = (req as AuthRequest).ambassador;
  if (!user || user.role !== "ADMIN") {
    res.status(403).json({ success: false, error: "Admin access required." });
    return false;
  }
  return true;
}

function parsePeriod(value: unknown): Date {
  const text = typeof value === "string" ? value : new Date().toISOString().slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(text)) throw new Error("period must use YYYY-MM format.");
  const [year, month] = text.split("-").map(Number);
  if (month < 1 || month > 12) throw new Error("period must contain a valid month.");
  return sastPeriodMonth(new Date(Date.UTC(year, month - 1, 15)));
}

function periodEnd(periodMonth: Date): Date {
  return nextSastPeriodMonth(periodMonth);
}

async function operationalRows(periodMonth: Date, search = "") {
  const end = periodEnd(periodMonth);
  const ambassadors = await prisma.ambassador.findMany({
    where: search ? {
      OR: [
        { firstName: { contains: search, mode: "insensitive" } },
        { lastName: { contains: search, mode: "insensitive" } },
        { mobileNo: { contains: search } },
      ],
    } : {},
    select: {
      id: true, firstName: true, lastName: true, mobileNo: true,
      recipientProfile: true,
      referrals: { where: { createdAt: { gte: periodMonth, lt: end } }, select: { id: true } },
      activationEarnings: {
        where: { periodMonth, status: "EARNED" },
        select: { amount: true, dataFee: true, paymentId: true },
      },
      activationBonuses: {
        where: { periodMonth, status: "EARNED" },
        select: { amount: true, paymentId: true },
      },
      ambassadorPayments: {
        where: { activationPeriodMonth: periodMonth, type: "ACTIVATION_LEDGER" },
        orderBy: { createdAt: "desc" },
        select: { id: true, amount: true, status: true, paidAt: true, reference: true, createdAt: true },
      },
    },
    orderBy: [{ lastName: "asc" }, { firstName: "asc" }],
  });
  const unmatchedActiveSales = await prisma.sale.count({
    where: {
      status: "ACTIVE",
      updatedAt: { gte: periodMonth, lt: end },
      OR: [
        { policy: { isNot: { status: "ACTIVE" } } },
        { attributedAmbassadorId: null },
        { referralId: null },
        { leadId: null },
      ],
    },
  });
  return {
    rows: ambassadors.map((a) => {
      const activationEarnings = a.activationEarnings.reduce((sum, e) => sum + Number(e.amount), 0);
      const dataFee = a.activationEarnings.reduce((sum, e) => sum + Number(e.dataFee), 0);
      const bonus = a.activationBonuses.reduce((sum, b) => sum + Number(b.amount), 0);
      const paidAmount = a.ambassadorPayments.filter((p) => p.status === "PAID").reduce((s, p) => s + Number(p.amount), 0);
      const pendingAmount = a.ambassadorPayments.filter((p) => p.status === "PENDING").reduce((s, p) => s + Number(p.amount), 0);
      const errors = validateRecipient(a as any);
      return {
        ambassadorId: a.id,
        name: a.firstName,
        surname: a.lastName,
        mobileNo: a.mobileNo,
        period: sastPeriodLabel(periodMonth),
        referralsSubmitted: a.referrals.length,
        activations: a.activationEarnings.length,
        activationEarnings,
        bonus,
        pendingAmount,
        paidAmount,
        totalPayment: activationEarnings + bonus,
        dataFee,
        unmatchedActiveSales: 0,
        recipientProfile: a.recipientProfile,
        recipientProfileComplete: errors.length === 0,
        recipientProfileErrors: errors,
        payments: a.ambassadorPayments.map((p) => ({ ...p, amount: Number(p.amount) })),
      };
    }),
    unmatchedActiveSales,
  };
}

// Legacy rows remain readable alongside a ledger summary.
router.get("/", async (req: AuthRequest, res: Response) => {
  try {
    const ambassadorId = req.ambassador!.id;
    const [payments, earnings, bonuses, paidLedgerPayments, pendingLedgerPayments] = await Promise.all([
      prisma.ambassadorPayment.findMany({
        where: { ambassadorId },
        orderBy: { createdAt: "desc" },
      }),
      prisma.activationEarning.aggregate({
        where: { ambassadorId, status: "EARNED" },
        _sum: { amount: true, dataFee: true },
        _count: true,
      }),
      prisma.activationMonthlyBonus.aggregate({
        where: { ambassadorId, status: "EARNED" },
        _sum: { amount: true },
      }),
      prisma.ambassadorPayment.aggregate({
        where: { ambassadorId, type: "ACTIVATION_LEDGER", status: "PAID" },
        _sum: { amount: true },
      }),
      prisma.ambassadorPayment.aggregate({
        where: { ambassadorId, type: "ACTIVATION_LEDGER", status: "PENDING" },
        _sum: { amount: true },
      }),
    ]);
    const totalPaid = Number(paidLedgerPayments._sum.amount ?? 0);
    const totalPending = Number(pendingLedgerPayments._sum.amount ?? 0);
    const activationEarnings = Number(earnings._sum.amount ?? 0);
    const monthlyBonus = Number(bonuses._sum.amount ?? 0);
    res.json({
      success: true,
      data: {
        payments: payments.map((p) => ({ ...p, amount: Number(p.amount) })),
        summary: {
          activations: earnings._count,
          activationEarnings,
          monthlyBonus,
          dataFee: Number(earnings._sum.dataFee ?? 0),
          totalPaid,
          totalPending,
          totalEarned: activationEarnings + monthlyBonus,
        },
      },
    });
  } catch (error) {
    console.error("List ambassador payments error:", error);
    res.status(500).json({ success: false, error: "An unexpected error occurred." });
  }
});

router.get("/operations", async (req: AuthRequest, res: Response) => {
  if (!requireAdmin(req, res)) return;
  try {
    const period = parsePeriod(req.query.period);
    const result = await operationalRows(period, String(req.query.search ?? "").trim());
    const summary = result.rows.reduce((s, r) => ({
      referralsSubmitted: s.referralsSubmitted + r.referralsSubmitted,
      activations: s.activations + r.activations,
      activationEarnings: s.activationEarnings + r.activationEarnings,
      bonus: s.bonus + r.bonus,
      pendingAmount: s.pendingAmount + r.pendingAmount,
      paidAmount: s.paidAmount + r.paidAmount,
      totalPayment: s.totalPayment + r.totalPayment,
      dataFee: s.dataFee + r.dataFee,
    }), { referralsSubmitted: 0, activations: 0, activationEarnings: 0, bonus: 0, pendingAmount: 0, paidAmount: 0, totalPayment: 0, dataFee: 0 });
    res.json({ success: true, data: { period: sastPeriodLabel(period), rows: result.rows, summary: { ...summary, unmatchedActiveSales: result.unmatchedActiveSales } } });
  } catch (error) {
    res.status(400).json({ success: false, error: error instanceof Error ? error.message : "Invalid request." });
  }
});

router.post("/reconcile", async (req: AuthRequest, res: Response) => {
  if (!requireAdmin(req, res)) return;
  try {
    const period = req.body?.period ? parsePeriod(req.body.period) : undefined;
    const result = await reconcileActiveSales(prisma, period);
    res.json({ success: true, data: result });
  } catch (error) {
    console.error("Activation reconciliation error:", error);
    res.status(500).json({ success: false, error: error instanceof Error ? error.message : "Reconciliation failed." });
  }
});

router.post("/generate-due", async (req: AuthRequest, res: Response) => {
  if (!requireAdmin(req, res)) return;
  try {
    const period = parsePeriod(req.body?.period);
    await reconcileActiveSales(prisma, period);
    const ambassadors = await prisma.ambassador.findMany({
      where: {
        OR: [
          { activationEarnings: { some: { periodMonth: period, paymentId: null, status: "EARNED" } } },
          { activationBonuses: { some: { periodMonth: period, paymentId: null, status: "EARNED" } } },
        ],
      },
      select: { id: true },
    });
    const payments = [];
    for (const ambassador of ambassadors) {
      const payment = await prisma.$transaction(async (tx) => {
        await lockActivationLedgerPeriod(tx, ambassador.id, period);
        const [earnings, bonus, existing] = await Promise.all([
          tx.activationEarning.findMany({
            where: { ambassadorId: ambassador.id, periodMonth: period, status: "EARNED" },
          }),
          tx.activationMonthlyBonus.findFirst({
            where: { ambassadorId: ambassador.id, periodMonth: period, status: "EARNED" },
          }),
          tx.ambassadorPayment.findUnique({ where: { ambassadorId_activationPeriodMonth: { ambassadorId: ambassador.id, activationPeriodMonth: period } } }),
        ]);
        if (existing?.status === "PAID" && (earnings.some((e) => !e.paymentId) || (bonus && !bonus.paymentId))) {
          throw new Error(`Ambassador ${ambassador.id} has late earnings after the monthly payment was paid; manual review is required.`);
        }
        const amount = earnings.reduce((s, e) => s + Number(e.amount), 0) + Number(bonus?.amount ?? 0);
        if (amount <= 0) return null;
        const created = await tx.ambassadorPayment.upsert({
          where: { ambassadorId_activationPeriodMonth: { ambassadorId: ambassador.id, activationPeriodMonth: period } },
          create: {
            ambassadorId: ambassador.id,
            amount,
            type: "ACTIVATION_LEDGER",
            status: "PENDING",
            activationPeriodMonth: period,
            periodStart: period,
            periodEnd: periodEnd(period),
            reference: `ACT-${ambassador.id}-${sastPeriodLabel(period)}`,
            notes: "Generated from explicitly attributed ACTIVE sales.",
          },
          update: existing?.status === "PAID"
            ? {}
            : {
                amount,
                status: "PENDING",
                paidAt: null,
                reference: `ACT-${ambassador.id}-${sastPeriodLabel(period)}`,
                notes: "Generated from explicitly attributed ACTIVE sales.",
              },
        });
        await tx.activationEarning.updateMany({
          where: { id: { in: earnings.map((e) => e.id) }, paymentId: null, status: "EARNED" },
          data: { paymentId: created.id },
        });
        if (bonus && !bonus.paymentId) {
          await tx.activationMonthlyBonus.updateMany({
            where: { id: bonus.id, status: "EARNED" },
            data: { paymentId: created.id },
          });
        }
        return created;
      });
      if (payment) payments.push({ ...payment, amount: Number(payment.amount) });
    }
    res.status(201).json({ success: true, data: { period: sastPeriodLabel(period), payments } });
  } catch (error) {
    console.error("Generate activation payments error:", error);
    res.status(500).json({ success: false, error: error instanceof Error ? error.message : "Payment generation failed." });
  }
});

const recipientFields = [
  "payWalletName", "title", "initials", "middleNames", "idType", "idNumber", "countryOfIssue", "nationality",
  "dateOfBirth", "homeTelephoneCode", "homeTelephoneNumber", "careOfBuilding", "streetAddress", "suburb",
  "areaCode", "country", "ethnicGroup", "gender", "documentationStatus", "accessViaCellphone",
  "accessViaCardAndPin", "residencyStatus", "permitStartDate", "permitEndDate",
] as const;
const dateFields = new Set(["dateOfBirth", "permitStartDate", "permitEndDate"]);

router.put("/recipients/:ambassadorId", async (req: AuthRequest, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const ambassadorId = Number(req.params.ambassadorId);
  if (!Number.isInteger(ambassadorId) || ambassadorId <= 0) return void res.status(400).json({ success: false, error: "Invalid ambassador ID." });
  try {
    const data: Record<string, any> = {};
    for (const field of recipientFields) {
      if (Object.prototype.hasOwnProperty.call(req.body ?? {}, field)) {
        const value = req.body[field];
        if (dateFields.has(field)) {
          const parsed = value ? new Date(value) : null;
          if (parsed && Number.isNaN(parsed.getTime())) return void res.status(400).json({ success: false, error: `${field} must be a valid date.` });
          data[field] = parsed;
        } else {
          data[field] = value == null || value === "" ? null : String(value).trim();
        }
      }
    }
    const exists = await prisma.ambassador.count({ where: { id: ambassadorId } });
    if (!exists) return void res.status(404).json({ success: false, error: "Ambassador not found." });
    const profile = await prisma.fnbRecipientProfile.upsert({
      where: { ambassadorId },
      create: { ambassadorId, ...data },
      update: data,
    });
    const ambassador = await prisma.ambassador.findUnique({ where: { id: ambassadorId }, select: { firstName: true, lastName: true, mobileNo: true, recipientProfile: true } });
    const errors = ambassador ? validateRecipient(ambassador as any) : ["ambassador was not found"];
    res.json({ success: true, data: { profile, complete: errors.length === 0, errors } });
  } catch (error) {
    console.error("Update recipient error:", error);
    res.status(500).json({ success: false, error: "Could not update recipient profile." });
  }
});

router.get("/export-fnb.csv", async (req: AuthRequest, res: Response) => {
  if (!requireAdmin(req, res)) return;
  try {
    const ids = String(req.query.ambassadorIds ?? "").split(",").filter(Boolean).map(Number);
    if (!ids.length || ids.some((id) => !Number.isInteger(id) || id <= 0)) {
      return void res.status(400).json({ success: false, error: "ambassadorIds is required as a comma-separated list of selected ambassador IDs." });
    }
    const ambassadors = await prisma.ambassador.findMany({
      where: { id: { in: ids } },
      select: { id: true, firstName: true, lastName: true, mobileNo: true, recipientProfile: true },
    });
    const missing = ids.filter((id) => !ambassadors.some((a) => a.id === id));
    if (missing.length) return void res.status(400).json({ success: false, error: `Ambassadors not found: ${missing.join(", ")}.` });
    const ordered = ids.map((id) => ambassadors.find((a) => a.id === id)!);
    const csv = buildFnbRecipientsCsv(ordered as any);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="eWallet_Pro_Recipients_${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send(csv);
  } catch (error) {
    res.status(422).json({ success: false, error: error instanceof Error ? error.message : "FNB recipient export failed." });
  }
});

router.get("/all", async (req: AuthRequest, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const payments = await prisma.ambassadorPayment.findMany({ include: { ambassador: { select: { id: true, firstName: true, lastName: true, mobileNo: true } } }, orderBy: { createdAt: "desc" }, take: 200 });
  res.json({ success: true, data: { payments: payments.map((p) => ({ ...p, amount: Number(p.amount) })) } });
});

router.put("/:id/mark-paid", async (req: AuthRequest, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return void res.status(400).json({ success: false, error: "Invalid payment ID." });
  try {
    const payment = await prisma.$transaction(async (tx) => {
      const identity = await tx.ambassadorPayment.findUnique({
        where: { id },
        select: {
          ambassadorId: true,
          activationPeriodMonth: true,
          type: true,
        },
      });
      if (!identity) throw Object.assign(new Error("Payment not found."), { statusCode: 404 });
      if (identity.type === "ACTIVATION_LEDGER") {
        if (!identity.activationPeriodMonth) {
          throw Object.assign(new Error("The activation payment period is missing."), { statusCode: 409 });
        }
        await lockActivationLedgerPeriod(tx, identity.ambassadorId, identity.activationPeriodMonth);
      }
      const existing = await tx.ambassadorPayment.findUnique({
        where: { id },
        include: {
          activationEarnings: {
            where: { status: "EARNED" },
            select: {
              amount: true,
              sale: { select: { status: true, policy: { select: { status: true } } } },
            },
          },
          activationBonuses: {
            where: { status: "EARNED" },
            select: { id: true, amount: true },
          },
        },
      });
      if (!existing) throw Object.assign(new Error("Payment not found."), { statusCode: 404 });
      if (existing.status === "PAID") return existing;
      if (existing.status !== "PENDING") {
        throw Object.assign(new Error("Only pending payments can be marked paid."), { statusCode: 409 });
      }
      if (Number(existing.amount) <= 0) {
        throw Object.assign(new Error("A zero-value payment cannot be marked paid."), { statusCode: 409 });
      }
      if (existing.type === "ACTIVATION_LEDGER") {
        if (
          existing.activationEarnings.length + existing.activationBonuses.length === 0
          || existing.activationEarnings.some(
            (earning) => earning.sale.status !== "ACTIVE" || earning.sale.policy?.status !== "ACTIVE",
          )
        ) {
          throw Object.assign(
            new Error("The payment contains ineligible or inactive sale earnings and must be reconciled first."),
            { statusCode: 409 },
          );
        }
        const linkedAmount =
          existing.activationEarnings.reduce((sum, earning) => sum + Number(earning.amount), 0)
          + existing.activationBonuses.reduce((sum, bonus) => sum + Number(bonus.amount), 0);
        if (Math.abs(linkedAmount - Number(existing.amount)) > 0.005) {
          throw Object.assign(
            new Error("The payment amount does not match its eligible activation ledger rows. Regenerate it before marking paid."),
            { statusCode: 409 },
          );
        }
        if (!existing.activationPeriodMonth) {
          throw Object.assign(new Error("The activation payment period is missing."), { statusCode: 409 });
        }
        const [unassignedEarnings, unassignedBonuses] = await Promise.all([
          tx.activationEarning.count({
            where: {
              ambassadorId: existing.ambassadorId,
              periodMonth: existing.activationPeriodMonth,
              status: "EARNED",
              paymentId: null,
            },
          }),
          tx.activationMonthlyBonus.count({
            where: {
              ambassadorId: existing.ambassadorId,
              periodMonth: existing.activationPeriodMonth,
              status: "EARNED",
              paymentId: null,
            },
          }),
        ]);
        if (unassignedEarnings + unassignedBonuses > 0) {
          throw Object.assign(
            new Error("New eligible ledger rows are not included in this payment. Regenerate it before marking paid."),
            { statusCode: 409 },
          );
        }
      }
      const result = await tx.ambassadorPayment.updateMany({
        where: { id, status: "PENDING", amount: { gt: 0 } },
        data: { status: "PAID", paidAt: new Date() },
      });
      if (result.count !== 1) {
        throw Object.assign(
          new Error("Payment status changed before it could be marked paid. Refresh and try again."),
          { statusCode: 409 },
        );
      }
      return tx.ambassadorPayment.findUniqueOrThrow({ where: { id } });
    });
    res.json({ success: true, data: { ...payment, amount: Number(payment.amount) } });
  } catch (error) {
    const statusCode = error instanceof Error && "statusCode" in error
      ? Number((error as Error & { statusCode: number }).statusCode)
      : 500;
    res.status(statusCode).json({
      success: false,
      error: statusCode === 500 || !(error instanceof Error) ? "Could not mark payment paid." : error.message,
    });
  }
});

router.put("/:id/import-paid", async (req: AuthRequest, res: Response) => {
  if (!requireAdmin(req, res)) return;
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return void res.status(400).json({ success: false, error: "Invalid payment ID." });
  try {
    res.status(410).json({
      success: false,
      error: "Paid-file imports are retired. Review the generated activation ledger and use Mark paid.",
    });
  } catch {
    res.status(500).json({ success: false, error: "Could not import payment as paid." });
  }
});

export default router;