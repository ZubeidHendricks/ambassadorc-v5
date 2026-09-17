import { Router, Response } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import prisma from "../lib/prisma";
import { authenticate, AuthRequest } from "../middleware/auth";
import { askRegisterAi, assertRegisterConversationAvailable, clearRegisterConversation, clearRegisterConversationsForAdmin, getRegisterAiStatus } from "../services/register-ai/service";

const router = Router();
const askSchema = z.object({
  question: z.string().trim().min(3).max(1200),
  mode: z.enum(["AUTO", "REGISTER_ANALYST", "RECORD_RESEARCHER", "DATA_QUALITY"]).default("AUTO"),
  conversationId: z.string().uuid().optional(),
}).strict();
async function requireFreshAdmin(req: AuthRequest, res: Response): Promise<number | null> {
  const id = req.ambassador?.id;
  if (!Number.isSafeInteger(id) || id! < 1) { res.status(401).json({ success: false, error: "Authentication required." }); return null; }
  const user = await prisma.ambassador.findUnique({ where: { id }, select: { id: true, role: true, isActive: true } });
  if (!user?.isActive || user.role !== "ADMIN") {
    clearRegisterConversationsForAdmin(id!);
    res.status(user?.isActive ? 403 : 401).json({ success: false, error: "Only active administrators may access historical register conversations." });
    return null;
  }
  return user.id;
}
router.use((_req, res, next) => { res.set("Cache-Control", "no-store, private"); next(); });
router.use(authenticate);
router.use(rateLimit({ windowMs: 15 * 60_000, max: process.env.NODE_ENV === "production" ? 40 : 200, standardHeaders: true, legacyHeaders: false, message: { success: false, error: "Too many Register AI requests. Please try again later." } }));

router.get("/status", async (req: AuthRequest, res: Response) => {
  try {
    if (!(await requireFreshAdmin(req, res))) return;
    res.json({ success: true, data: getRegisterAiStatus() });
  } catch { res.status(503).json({ success: false, error: "Unable to verify your account." }); }
});
router.delete("/conversations/:id", async (req: AuthRequest, res: Response) => {
  try {
    const adminId = await requireFreshAdmin(req, res);
    if (!adminId) return;
    clearRegisterConversation(adminId, z.string().uuid().parse(req.params.id));
    res.json({ success: true, data: { cleared: true } });
  } catch (error) { respondError(res, error); }
});
router.post("/ask", async (req: AuthRequest, res: Response) => {
  const startedAt = Date.now();
  try {
    const adminId = await requireFreshAdmin(req, res);
    if (!adminId) return;
    const input = askSchema.parse(req.body);
    const turn = await askRegisterAi(input.question, input.mode, adminId, input.conversationId);
    if (!(await requireFreshAdmin(req, res))) return;
    // Only operational metadata is audited; no questions, customer identifiers,
    // source labels, conversation IDs or model responses enter persistent logs.
    await prisma.auditLog.create({
      data: {
        userId: String(adminId), action: "HISTORICAL_REGISTER_AI_ASK", entity: "HistoricalRegister", entityId: "aggregate",
        details: { mode: input.mode, metric: turn.result?.plan.metric || "clarification", status: turn.status, durationMs: Date.now() - startedAt, resultCount: turn.result?.provenance.dataRowsMatched ?? 0 },
        ipAddress: req.ip || null,
      },
    });
    // Audit I/O can take time too: facts, charts AND clarification context are
    // released only after a fresh database-backed active-admin check.
    if (!(await requireFreshAdmin(req, res))) return;
    assertRegisterConversationAvailable(adminId, turn.conversationId);
    res.json({ success: true, data: turn });
  } catch (error) {
    // Error messages can contain locally generated scope/month descriptions.
    try { if (!(await requireFreshAdmin(req, res))) return; }
    catch { res.status(503).json({ success: false, error: "Unable to verify your account; historical results were not released." }); return; }
    respondError(res, error);
  }
});
function respondError(res: Response, error: unknown) {
  const statusCode = error instanceof z.ZodError ? 400 : (error as { statusCode?: number })?.statusCode || 422;
  // Never reflect SQL/provider response bodies from infrastructure exceptions.
  const known = error instanceof Error && !/prisma|query.*invocation|SELECT\s|database|connect\s|ECONN/i.test(error.message);
  res.status(statusCode).json({
    success: false,
    retryable: (error as { retryable?: boolean })?.retryable !== false,
    error: error instanceof z.ZodError ? "The archive request is invalid." : known ? error.message : "Historical register analysis could not complete. No partial results were released.",
  });
}
export default router;