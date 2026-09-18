import { Router, Response } from "express";
import { z } from "zod";
import { authenticate, AuthRequest } from "../middleware/auth";
import { requireFreshAdmin } from "../services/require-fresh-admin";
import { previewPromotion, promoteRegisters, promotionStatus } from "../services/register-promotion";

const router = Router();
const commitSchema = z.object({
  confirmation: z.literal("IMPORT_UNVERIFIED_RECORDS"),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();

router.use((_req, res, next) => { res.setHeader("Cache-Control", "no-store, private"); next(); });
router.use(authenticate);

router.get("/preview", async (req: AuthRequest, res: Response) => {
  try {
    if (!(await requireFreshAdmin(req, res, "Only active administrators may promote historical registers."))) return;
    const data = await previewPromotion();
    if (!(await requireFreshAdmin(req, res, "Only active administrators may promote historical registers."))) return;
    res.json({ success: true, data });
  } catch (error) { respondError(res, error); }
});

router.post("/commit", async (req: AuthRequest, res: Response) => {
  try {
    const adminId = await requireFreshAdmin(req, res, "Only active administrators may promote historical registers.");
    if (!adminId) return;
    const input = commitSchema.parse(req.body);
    const data = await promoteRegisters(adminId, input.fingerprint);
    res.json({ success: true, data });
  } catch (error) { respondError(res, error); }
});

router.get("/status", async (req: AuthRequest, res: Response) => {
  try {
    if (!(await requireFreshAdmin(req, res, "Only active administrators may promote historical registers."))) return;
    res.json({ success: true, data: await promotionStatus() });
  } catch (error) { respondError(res, error); }
});

function respondError(res: Response, error: unknown) {
  if (error instanceof z.ZodError) {
    res.status(400).json({ success: false, error: "Confirmation and a valid preview fingerprint are required." });
    return;
  }
  const status = (error as { statusCode?: number })?.statusCode === 409 ? 409 : 422;
  const safe = error instanceof Error && /archive|preview|administrator|required|promotion scan/i.test(error.message);
  res.status(status).json({ success: false, error: safe ? error.message : "Historical register promotion could not complete." });
}

export default router;