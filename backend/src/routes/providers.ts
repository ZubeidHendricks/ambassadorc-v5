import { Router } from "express";
import { z } from "zod";
import { authenticate, AuthRequest } from "../middleware/auth";
import prisma from "../lib/prisma";
import { providerStatus } from "../providers/config";
import { providers, DraftInput } from "../providers/service";
import { qlinkMaintenance, qlinkLiveStatus } from "../providers/qlink-maintenance";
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
// Q-Link payroll maintenance runs (premium changes and cancellations). QA target only until live is commissioned.
const runId = (req: AuthRequest) => z.string().uuid().parse(req.params.id);
router.get("/qlink-runs",wrap(()=>qlinkMaintenance.list()));
router.get("/qlink-runs/live-status",wrap(async()=>qlinkLiveStatus()));
router.post("/qlink-runs",wrap(req=>{
  const body=z.object({name:z.string().trim().min(1).max(80),salaryMonth:z.string().regex(/^\d{6}$/),
    content:z.string().min(1).max(2_000_000).optional(),workbookBase64:z.string().min(1).max(7_000_000).optional(),
    inflation:z.boolean().optional()}).strict()
    .refine(b=>!!b.content!==!!b.workbookBase64,"Send either a CSV or an Excel workbook").parse(req.body);
  return qlinkMaintenance.createRuns({...(body as {name:string;salaryMonth:string;content?:string;workbookBase64?:string;inflation?:boolean}),createdBy:req.ambassador!.id});
}));
router.get("/qlink-runs/:id",wrap(req=>qlinkMaintenance.get(runId(req))));
router.delete("/qlink-runs/:id",wrap(req=>qlinkMaintenance.remove(runId(req))));
router.post("/qlink-runs/:id/approve",wrap(req=>qlinkMaintenance.approve(runId(req),req.ambassador!.id,
  z.object({target:z.enum(["QA","LIVE"]).default("QA")}).strict().parse(req.body ?? {}).target)));
router.post("/qlink-runs/:id/send",wrap(req=>qlinkMaintenance.start(runId(req))));
router.post("/qlink-runs/items/:id/resolve",wrap(req=>{
  const body=z.object({outcome:z.enum(["accepted","rejected"]),note:z.string().trim().min(3).max(300)}).strict().parse(req.body);
  return qlinkMaintenance.resolve(runId(req),req.ambassador!.id,body.outcome,body.note);
}));
router.get("/qlink-runs/:id/results.csv",async (req: AuthRequest,res)=>{
  try {
    const {filename,csv}=await qlinkMaintenance.resultsCsv(runId(req));
    res.setHeader("Content-Type","text/csv; charset=utf-8");
    res.setHeader("Content-Disposition",`attachment; filename="${filename}"`);
    res.send(csv);
  } catch(err: any) {res.status(400).json({success:false,error:err.message||"Could not build results"});}
});
export default router;
