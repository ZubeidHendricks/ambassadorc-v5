import "dotenv/config";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import prisma from "../src/lib/prisma";
import { ProviderService } from "../src/providers/service";
const service=new ProviderService();
const ids: string[]=[];
const month=new Date(Date.now()+40*86400000).toISOString().slice(0,7).replace("-","");
const draft=async(provider:"NETCASH"|"QLINK")=>{
  const input={provider,reference:"TEST"+randomUUID().replace(/-/g,"").slice(0,20).toUpperCase(),amountCents:15900,salaryMonth:month};
  const row=await service.draft(input);ids.push(row.id);return {input,row};
};
test.after(async()=>{
  await prisma.providerEvent.deleteMany({where:{submissionId:{in:ids}}});
  await prisma.providerSubmission.deleteMany({where:{id:{in:ids}}});
  await prisma.$disconnect();
});
test("durable idempotency: same draft reuses record, different amount rejected",async()=>{
  const {input,row}=await draft("QLINK");
  assert.equal((await service.draft(input)).id,row.id);
  await assert.rejects(service.draft({...input,amountCents:16000}),/Idempotency conflict/);
});
test("concurrent submission claims produce exactly one request/response",async()=>{
  const {row}=await draft("NETCASH");
  await Promise.all(Array.from({length:8},()=>service.submit(row.id,"mock","accepted")));
  const found=await service.get(row.id);
  assert.equal(found.submission.status,"accepted");
  assert.equal(found.events.filter(e=>e.kind==="request").length,1);
  assert.equal(found.events.filter(e=>e.kind==="response").length,1);
});
test("timeout survives service restart: retry looks up unknown outcome without sending twice",async()=>{
  const {row}=await draft("QLINK");
  assert.equal((await service.submit(row.id,"mock","timeout")).status,"unknown");
  const restarted=new ProviderService();
  assert.equal((await restarted.submit(row.id,"mock","accepted")).status,"unknown");
  const found=await restarted.get(row.id);
  assert.equal(found.events.filter(e=>e.kind==="request").length,1);
  assert.equal(found.events.filter(e=>e.kind==="response").length,0);
  assert.equal(found.events.filter(e=>e.kind==="retry_lookup").length,1);
});
test("live route service is blocked before status changes or requests",async()=>{
  const {row}=await draft("NETCASH");
  await assert.rejects(service.submit(row.id,"live"));
  const found=await service.get(row.id);
  assert.equal(found.submission.status,"dry_run");
  assert.equal(found.events.filter(e=>e.kind==="request").length,0);
});
test("reconciliation is idempotent and permits reversal but not rejected-to-collected",async()=>{
  const {row}=await draft("NETCASH");
  await service.submit(row.id,"mock","accepted");
  const csv=`reference,amountCents,status,errorCode\n${row.reference},15900,collected,`;
  await assert.rejects(service.reconcile(row.id,csv.replace("15900","10000")),/exact amount/);
  await service.reconcile(row.id,csv);await service.reconcile(row.id,csv);
  assert.equal((await service.get(row.id)).events.filter(e=>e.kind==="reconciliation").length,1);
  await service.reconcile(row.id,csv.replace("collected,","reversed,R01"));
  assert.equal((await service.get(row.id)).submission.status,"reversed");
  const other=await draft("QLINK");await service.submit(other.row.id,"mock","rejected");
  await assert.rejects(service.reconcile(other.row.id,`reference,amountCents,status,errorCode\n${other.row.reference},15900,collected,`),/Invalid payment-status/);
});
for(const provider of ["NETCASH","QLINK"] as const)for(const outcome of ["accepted","rejected"]) {
  test(`${provider} isolated mock journey ${outcome}`,async()=>{
    const result=await service.journey(provider,outcome);ids.push(result.submission.id);
    assert.equal(result.submission.status,outcome==="accepted"?"collected":"rejected");
    assert.equal(result.stages.length,7);
    assert.equal(result.submission.saleId,null);
    assert.equal(result.submission.policyId,null);
  });
}
