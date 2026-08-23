import { Router, Response } from "express";
import prisma from "../lib/prisma";
import { authenticate, AuthRequest } from "../middleware/auth";

const router = Router();

// All routes require authentication
router.use(authenticate);

function requireAdmin(req: AuthRequest, res: Response): boolean {
  if (req.ambassador?.role !== "ADMIN") {
    res.status(403).json({
      success: false,
      code: "LEGACY_COMMISSION_HISTORY_ADMIN_ONLY",
      error: "Legacy commission history is restricted to administrators.",
    });
    return false;
  }
  return true;
}

// ─── GET /api/commissions ──────────────────────────────────────────────────

router.get("/", async (req: AuthRequest, res: Response) => {
  if (!requireAdmin(req, res)) return;
  try {
    const page = Math.max(1, parseInt(req.query.page as string) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 20));
    const skip = (page - 1) * limit;
    const statusFilter = (req.query.status as string | undefined)?.toLowerCase();

    // Historical native Commission rows remain readable for audit only.
    const where: any = statusFilter
      ? { status: statusFilter === "paid" ? "PAID" : statusFilter === "cancelled" ? "CANCELLED" : "PENDING" }
      : {};
    const [commissions, total] = await Promise.all([
      prisma.commission.findMany({
        where, skip, take: limit,
        orderBy: { createdAt: "desc" },
        include: {
          ambassador: { select: { id: true, firstName: true, lastName: true } },
          sale: { include: { product: { select: { name: true } }, client: { select: { firstName: true, lastName: true } } } },
        },
      }),
      prisma.commission.count({ where }),
    ]);
    const rows = commissions.map((c: any) => ({
      id: c.id,
      agentId: c.ambassadorId,
      agentName: c.ambassador ? `${c.ambassador.firstName} ${c.ambassador.lastName}` : "Unknown",
      saleId: c.saleId,
      clientName: c.sale?.client ? `${c.sale.client.firstName} ${c.sale.client.lastName}` : "Unknown",
      productName: c.sale?.product?.name ?? "Unknown",
      amount: Number(c.amount ?? 0),
      status: c.status?.toLowerCase() ?? "pending",
      paidAt: c.paidAt,
      createdAt: c.createdAt,
    }));
    res.json({
      success: true,
      data: {
        commissions: rows,
        readOnly: true,
        legacy: true,
        pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
      },
    });
  } catch (error) {
    console.error("List commissions error:", error);
    res.status(500).json({ success: false, error: "An unexpected error occurred." });
  }
});

// ─── GET /api/commissions/summary ──────────────────────────────────────────

router.get("/summary", async (req: AuthRequest, res: Response) => {
  if (!requireAdmin(req, res)) return;
  try {
    const [totalRow, pendingRow, paidRow] = await Promise.all([
      prisma.commission.aggregate({ _sum: { amount: true }, _count: true }),
      prisma.commission.aggregate({ where: { status: "PENDING" }, _sum: { amount: true }, _count: true }),
      prisma.commission.aggregate({ where: { status: "PAID" }, _sum: { amount: true }, _count: true }),
    ]);
    res.json({ success: true, data: {
      total:   { amount: Number(totalRow._sum.amount   ?? 0), count: totalRow._count },
      pending: { amount: Number(pendingRow._sum.amount ?? 0), count: pendingRow._count },
      paid:    { amount: Number(paidRow._sum.amount    ?? 0), count: paidRow._count },
      readOnly: true,
      legacy: true,
    }});
  } catch (error) {
    console.error("Commission summary error:", error);
    res.status(500).json({ success: false, error: "An unexpected error occurred." });
  }
});

// ─── PUT /api/commissions/:id/pay ──────────────────────────────────────────

router.put("/:id/pay", async (req: AuthRequest, res: Response) => {
  res.status(410).json({
    success: false,
    code: "LEGACY_COMMISSION_PAYMENTS_CLOSED",
    error:
      "Legacy commission payments are permanently closed. Use Ambassador Payments for activation-ledger payments.",
  });
});

export default router;
