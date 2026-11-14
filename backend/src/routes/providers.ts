import { Router } from "express";
import { z } from "zod";
import { authenticate, AuthRequest } from "../middleware/auth";
import prisma from "../lib/prisma";
import { providerStatus } from "../providers/config";
import { providers, DraftInput } from "../providers/service";
const router = Router();
router.use(authenticate);
// Check current DB role, not just the role of an old signed token.
router.use(async (req: AuthRequest,res,next) => {
  try {
    const user = await prisma.ambassador.findUnique({where:{id:req.ambassador!.id},select:{role:true,isActive:true}});
    if (!user?.isActive || user.role !== "ADMIN") {res.status(403).json({success:false,error:"Active admin access required"});return;}
    next();
  } catch {res.status(503).json({success:false,error:"Unable to verify admin access"});}
});
const wrap = (fn: (req: AuthRequest) => Promise<unknown>) => async (req: AuthRequest,res: any) => {
  try {res.json({success:true,data:await fn(req)});}
  catch(err: any) {
    const error = err instanceof z.ZodError ? err.issues.map(i=>i.message).join("; ") :
      err.code === "P2021" ? "Provider tables missing: apply the additive development migration" :
      err.code === "P2002" ? "Duplicate submission or reconciliation detected; reload the existing record" :
      err.message || "Provider operation failed";
    res.status(400).json({success:false,error});
  }
};
const provider = z.enum(["NETCASH","QLINK"]);
router.get("/status",wrap(async()=>providerStatus()));
router.get("/submissions",wrap(async()=>prisma.providerSubmission.findMany({orderBy:{createdAt:"desc"},take:100})));
router.get("/submissions/:id",wrap(req=>providers.get(z.string().uuid().parse(req.params.id))));
router.post("/dry-run",wrap(req=>providers.draft(z.object({
  provider,reference:z.string().regex(/^[A-Z0-9]{1,40}$/),amountCents:z.number().int().positive().max(2_000_000_000),
  salaryMonth:z.string(),saleId:z.number().int().positive().optional(),policyId:z.number().int().positive().optional(),
}).strict().parse(req.body) as DraftInput)));
router.post("/submissions/:id/approve",wrap(req=>providers.approve(z.string().uuid().parse(req.params.id),req.ambassador!.id)));
router.post("/submissions/:id/submit",wrap(req=>{
  const body=z.object({mode:z.enum(["mock","live"]),outcome:z.enum(["accepted","rejected","timeout"]).default("accepted")}).strict().parse(req.body);
  return providers.submit(z.string().uuid().parse(req.params.id),body.mode,body.outcome);
}));
router.post("/submissions/:id/reconcile",wrap(req=>providers.reconcile(z.string().uuid().parse(req.params.id),
  z.object({content:z.string().max(9000)}).strict().parse(req.body).content)));
router.post("/mock-journey",wrap(req=>{
  const body=z.object({provider,outcome:z.enum(["accepted","rejected"])}).strict().parse(req.body);
  return providers.journey(body.provider,body.outcome);
}));
export default router;
