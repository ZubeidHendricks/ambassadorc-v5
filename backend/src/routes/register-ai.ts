import { Router, Response } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import prisma from "../lib/prisma";
import { authenticate, AuthRequest } from "../middleware/auth";
import { askRegisterAi, getRegisterAiStatus, RegisterAiMode, RegisterAiSynthesisError } from "../services/register-ai/service";

const router = Router();
const askSchema = z.object({ question: z.string().trim().min(3).max(1200), mode: z.enum(["AUTO", "REGISTER_ANALYST", "RECORD_RESEARCHER", "DATA_QUALITY"]).default("AUTO") }).strict();

async function requireFreshAdmin(req: AuthRequest, res: Response): Promise<number | null> {
  const id = req.ambassador?.id;
  if (!Number.isSafeInteger(id) || id! < 1) { res.status(401).json({ success: false, error: "Authentication required." }); return null; }
  const user = await prisma.ambassador.findUnique({ where: { id }, select: { id: true, role: true, isActive: true } });
  if (!user?.isActive) { res.status(401).json({ success: false, error: "Your account is inactive or no longer exists." }); return null; }
  if (user.role !== "ADMIN") { res.status(403).json({ success: false, error: "Only administrators may ask historical register agents." }); return null; }
  return user.id;
}

router.use(authenticate);
router.use(rateLimit({ windowMs: 15 * 60_000, max: process.env.NODE_ENV === "production" ? 20 : 200, standardHeaders: true, legacyHeaders: false, message: { success: false, error: "Too many Register AI requests. Please try again later." } }));

router.get("/status", async (req: AuthRequest, res: Response) => {
  try {
    if (!(await requireFreshAdmin(req, res))) return;
    res.json({ success: true, data: getRegisterAiStatus() });
  } catch { res.status(503).json({ success: false, error: "Unable to verify your account." }); }
});

router.post("/ask", async (req: AuthRequest, res: Response) => {
  const startedAt = Date.now();
  let auditMode = "UNKNOWN";
  try {
    const adminId = await requireFreshAdmin(req, res);
    if (!adminId) return;
    const input = askSchema.parse(req.body);
    auditMode = input.mode;
    const status = getRegisterAiStatus();
    if (!status.configured) { res.status(503).json({ success: false, error: status.message }); return; }
    const answer = await askRegisterAi(input.question, input.mode as RegisterAiMode);
    // A second fresh role check prevents a role change during model/retrieval time
    // from releasing historical information.
    if (!(await requireFreshAdmin(req, res))) return;
    await prisma.auditLog.create({ data: { userId: String(adminId), action: "HISTORICAL_REGISTER_AI_ASK", entity: "HistoricalRegister", entityId: "aggregate", details: { mode: input.mode, intent: answer.plan.intent, metric: answer.plan.metric, durationMs: Date.now() - startedAt, resultCount: answer.provenance.dataRowsMatched }, ipAddress: req.ip || null } });
    res.json({ success: true, data: answer });
  } catch (error) {
    if (error instanceof RegisterAiSynthesisError) {
      // The error response contains computed archive facts, so it gets the same
      // fresh-role gate as a normal successful response.
      try {
        const adminId = await requireFreshAdmin(req, res);
        if (!adminId) return;
        await prisma.auditLog.create({ data: { userId: String(adminId), action: "HISTORICAL_REGISTER_AI_SYNTHESIS_FAILED", entity: "HistoricalRegister", entityId: "aggregate", details: { mode: auditMode, intent: error.grounded.plan.intent, metric: error.grounded.plan.metric, durationMs: Date.now() - startedAt, resultCount: error.grounded.provenance.dataRowsMatched }, ipAddress: req.ip || null } });
      } catch {
        res.status(503).json({ success: false, error: "Unable to record the Register AI request; historical facts were not released." });
        return;
      }
      res.status(error.statusCode).json({ success: false, error: error.message, data: error.grounded });
      return;
    }
    const statusCode = error instanceof z.ZodError ? 400 : (error as Error & { statusCode?: number })?.statusCode || 422;
    res.status(statusCode).json({ success: false, error: error instanceof Error ? error.message : "Historical register AI could not complete this request." });
  }
});

export default router;