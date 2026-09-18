import { Router, Response } from "express";
import { z } from "zod";
import { authenticate, AuthRequest } from "../middleware/auth";
import { requireFreshAdmin } from "../services/require-fresh-admin";
import { applyConfirmedCorrections, correctionStatus } from "../services/register-corrections";

const router = Router();
const applySchema = z.object({
  confirmation: z.literal("APPLY_CONFIRMED_REGISTER_CORRECTIONS"),
}).strict();

router.use((_req, res, next) => { res.setHeader("Cache-Control", "no-store, private"); next(); });
router.use(authenticate);

router.get("/", async (req: AuthRequest, res: Response) => {
  try {
    if (!(await requireFreshAdmin(req, res, "Only active administrators may view verified register corrections."))) return;
    res.json({ success: true, data: await correctionStatus() });
  } catch {
    res.status(422).json({ success: false, error: "Verified register corrections could not be loaded." });
  }
});

router.post("/apply", async (req: AuthRequest, res: Response) => {
  try {
    const adminId = await requireFreshAdmin(req, res, "Only active administrators may apply verified register corrections.");
    if (!adminId) return;
    applySchema.parse(req.body);
    res.json({ success: true, data: await applyConfirmedCorrections(adminId) });
  } catch (error) {
    if (error instanceof z.ZodError) {
      res.status(400).json({ success: false, error: "Explicit confirmation is required." });
      return;
    }
    const safe = error instanceof Error && /administrator|correction bundle|duplicate pair|passport row/i.test(error.message);
    res.status(422).json({ success: false, error: safe ? error.message : "Verified register corrections could not be applied." });
  }
});

export default router;