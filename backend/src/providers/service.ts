import { createHash, randomUUID } from "node:crypto";
import prisma from "../lib/prisma";
import { Provider, assertLiveAllowed } from "./config";
import { buildQlink, parseQlink, salaryMonth } from "./qlink-xml";
import { buildNetcashFile, parseLoadReport, parseUploadToken } from "./netcash-file";
import { redact } from "./redact";
import { parseReconciliation } from "./reconciliation";
import { captureMock, approveMockQa, setupMockPolicy, validateMock } from "./mock-case";

const hash = (s: string) => createHash("sha256").update(s).digest("hex");
export interface DraftInput { provider: Provider; reference: string; amountCents: number; salaryMonth: string; saleId?: number; policyId?: number }
export class ProviderService {
  constructor(private db = prisma) {}
  async event(tx: any, id: string, kind: string, payload: unknown, dedupeKey?: string) {
    return tx.providerEvent.create({ data: { id: randomUUID(), submissionId: id, kind,
      payload: redact(payload) as any, dedupeKey } });
  }
  async draft(input: DraftInput) {
    salaryMonth(input.salaryMonth);
    if (!["NETCASH","QLINK"].includes(input.provider) || !/^[A-Z0-9]{1,40}$/.test(input.reference) ||
        !Number.isSafeInteger(input.amountCents) || input.amountCents <= 0 || input.amountCents > 2_000_000_000)
      throw new Error("Invalid draft input");
    const normalized = { ...input, saleId: input.saleId ?? null, policyId: input.policyId ?? null };
    const fingerprint = hash(JSON.stringify(normalized));
    const key = randomUUID().replace(/-/g, "").toUpperCase();
    // Synthetic bank/member fields ONLY. Never pull real member data into the mock provider.
    const request = input.provider === "QLINK"
      ? buildQlink({ trx: 5, user: "MOCKUSER", password: "MOCKPASSWORD", key, month: input.salaryMonth,
          data: { TRANTYPE:"QADD", EMPL_NO:"00000000", SURNAME:"TEST", INITIALS:"T", IDNO:"0000000000000",
            REFERENCE_NO:input.reference, AMOUNT:String(input.amountCents), START_DATE:input.salaryMonth+"01", DEDUCT_TYPE:"3396" } })
      : buildNetcashFile([{ reference:input.reference, name:"MOCK TEST", accountName:"MOCK TEST", accountType:"1",
          branchCode:"000000", accountNumber:"00000000", amountCents:input.amountCents }],
          input.reference, input.salaryMonth+"01", "MOCK-NOT-A-SECRET");
    return this.db.$transaction(async tx => {
      if (input.saleId) {
        const sale = await tx.sale.findUnique({where:{id:input.saleId}});
        if (!sale || sale.status !== "QA_APPROVED") throw new Error("Linked sale must exist and be QA approved");
      }
      if (input.policyId) {
        const policy = await tx.policy.findUnique({where:{id:input.policyId}});
        if (!policy) throw new Error("Linked policy not found");
        if (input.saleId) {
          const sale = await tx.sale.findUnique({where:{id:input.saleId}});
          if (sale?.clientId !== policy.clientId) throw new Error("Sale and policy must belong to the same client");
        }
      }
      const existing = await tx.providerSubmission.findUnique({where:{provider_reference_salaryMonth:{
        provider:input.provider, reference:input.reference, salaryMonth:input.salaryMonth }}});
      if (existing) {
        if (existing.fingerprint !== fingerprint) throw new Error("Idempotency conflict: reference already has different input");
        return existing;
      }
      const row = await tx.providerSubmission.create({data:{...normalized,id:randomUUID(),key,fingerprint,
        request:{format:input.provider === "QLINK" ? "xml" : "tab-delimited", body:redact(request)} as any}});
      await this.event(tx,row.id,"dry_run_built",{request, simulated:true, bankOwnershipVerified:false});
      return row;
    });
  }
  async get(id: string) {
    const submission = await this.db.providerSubmission.findUnique({where:{id}});
    if (!submission) throw new Error("Submission not found");
    const events = await this.db.providerEvent.findMany({where:{submissionId:id},orderBy:{createdAt:"asc"}});
    return {submission,events};
  }
  async approve(id: string, actor: number) {
    return this.db.$transaction(async tx => {
      const result = await tx.providerSubmission.updateMany({where:{id,status:"dry_run"},
        data:{approvedBy:actor,approvedAt:new Date()}});
      if (!result.count) throw new Error("Only a dry-run batch can be approved");
      await this.event(tx,id,"admin_approval",{actor,scope:"this immutable batch only"});
      return tx.providerSubmission.findUniqueOrThrow({where:{id}});
    });
  }
  async submit(id: string, mode: "mock"|"live", outcome = "accepted") {
    if (!["mock","live"].includes(mode) || !["accepted","rejected","timeout"].includes(outcome)) throw new Error("Invalid submission mode or mock outcome");
    const {submission: row} = await this.get(id);
    if (row.saleId && !await this.db.sale.findFirst({ where: { id: row.saleId, client: { isTest: false } } }))
      throw new Error("Linked sale is unavailable or is a test record");
    if (row.policyId && !await this.db.policy.findFirst({ where: { id: row.policyId, client: { isTest: false } } }))
      throw new Error("Linked policy is unavailable or is a test record");
    if (mode === "live") assertLiveAllowed(!!row.approvedBy);
    // Atomic claim, committed BEFORE the transport boundary. Only one caller can claim.
    const claimed = await this.db.$transaction(async tx => {
      const claim = await tx.providerSubmission.updateMany({where:{id,status:"dry_run"},data:{status:"submitted",mode:"mock"}});
      if (!claim.count) return false;
      await this.event(tx,id,"request",{mode:"mock",request:row.request});
      return true;
    });
    if (!claimed) {
      // Outcome lookup only: never resend an in-flight, unknown or terminal instruction.
      const old = await this.get(id);
      await this.event(this.db,id,"retry_lookup",{status:old.submission.status,resent:false});
      return old.submission;
    }
    if (outcome === "timeout") {
      return this.db.$transaction(async tx => {
        await this.event(tx,id,"timeout",{reason:"Simulated connection loss; outcome unknown; automatic resubmission prohibited"});
        return tx.providerSubmission.update({where:{id},data:{status:"unknown",errorCode:"TIMEOUT"}});
      });
    }
    const code = outcome === "rejected" ? "7002" : "0";
    const raw = row.provider === "QLINK"
      ? `<QLINK><HDR><KEY>${row.key}</KEY></HDR><DATA><ERR_CODE>${code}</ERR_CODE></DATA></QLINK>`
      : `###BEGIN\t${row.reference}\t${outcome === "rejected" ? "UNSUCCESSFUL" : "SUCCESSFUL"}\t01:00 PM\tR0.00\t${row.salaryMonth}01\n${outcome === "rejected" ? "###ERROR\tMock rejection\n" : ""}###END\t01:01 PM`;
    const parsed = row.provider === "QLINK" ? parseQlink(raw,row.key) : parseLoadReport(raw);
    return this.db.$transaction(async tx => {
      const fileToken = row.provider === "NETCASH" ? parseUploadToken("20000000.2550236530.0483.2.2").fileToken : null;
      await this.event(tx,id,"response",{simulated:true,raw,parsed,fileToken});
      return tx.providerSubmission.update({where:{id},data:{status:parsed.status,
        errorCode:outcome === "rejected" ? (row.provider === "QLINK" ? "7002" : "MOCK_REJECTED") : null,fileToken}});
    });
  }
  async reconcile(id: string, content: string) {
    const rows = parseReconciliation(content);
    if (rows.length !== 1) throw new Error("Import exactly one matching mock record for this submission");
    const item = rows[0];
    return this.db.$transaction(async tx => {
      const row = await tx.providerSubmission.findUniqueOrThrow({where:{id}});
      if (row.mode !== "mock" || item.reference !== row.reference || item.amountCents !== row.amountCents)
        throw new Error("Reconciliation must match the mock reference and exact amount");
      const dedupeKey = hash(`${id}:${JSON.stringify(item)}`);
      if (await tx.providerEvent.findUnique({where:{dedupeKey}})) return row;
      const allowed = item.status === "collected" ? ["accepted","unknown"] :
        item.status === "reversed" ? ["collected"] : ["accepted","unknown","collected"];
      const changed = await tx.providerSubmission.updateMany({where:{id,status:{in:allowed}},data:{
        status:item.status,errorCode:item.errorCode || null }});
      if (!changed.count) throw new Error("Invalid payment-status transition");
      await this.event(tx,id,"reconciliation",{...item,simulated:true},dedupeKey);
      return tx.providerSubmission.findUniqueOrThrow({where:{id}});
    });
  }
  async journey(provider: Provider, outcome: string) {
    const now = new Date();
    now.setUTCMonth(now.getUTCMonth()+1);
    const month = now.toISOString().slice(0,7).replace("-","");
    const reference = "MOCK"+randomUUID().replace(/-/g,"").slice(0,16).toUpperCase();
    const captured = captureMock(reference,15900);
    const approved = approveMockQa(captured,true);
    const policy = setupMockPolicy(approved);
    const validated = validateMock(policy);
    const draft = await this.draft({provider,reference:validated.reference,
      salaryMonth:month,amountCents:validated.amountCents});
    await this.event(this.db,draft.id,"mock_case",{captured,approved,policy,validated});
    const stages = ["Capture","QA approval","Policy setup","Bank/payroll validation","Submission dry run"].map(stage=>({stage,status:"simulated"}));
    for (const stage of stages) await this.event(this.db,draft.id,"mock_journey_stage",stage);
    await this.submit(draft.id,"mock",outcome);
    stages.push({stage:"Provider response",status:outcome});
    if (outcome === "accepted") {
      await this.reconcile(draft.id,`reference,amountCents,status,errorCode\n${draft.reference},15900,collected,`);
      stages.push({stage:"Payment status and reconciliation",status:"collected (simulated)"});
    } else stages.push({stage:"Reconciliation",status:"blocked: rejected instruction"});
    return {submission:(await this.get(draft.id)).submission,stages,message:"Isolated mock journey; no real sale, policy, payment, or deduction was changed."};
  }
}
export const providers = new ProviderService();
