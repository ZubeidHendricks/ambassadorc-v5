import "dotenv/config";
import test from "node:test";
import assert from "node:assert/strict";
import prisma from "../src/lib/prisma";
import { QlinkMaintenanceService, validSaId } from "../src/providers/qlink-maintenance";
process.env.QLINK_XML_USER ||= "TESTUSER"; process.env.QLINK_XML_PASSWORD ||= "TESTPASS";
const month = new Date(Date.now() + 40 * 86400000).toISOString().slice(0, 7).replace("-", "");
const runs: string[] = [];
let calls = 0;
const urls: string[] = []; const users: string[] = [];
// Fake Q-Link: first line accepted, second line connection drops, third line rejected.
const fake = (() => async (_url: any, init: any) => {
  calls++; urls.push(String(_url)); users.push(/<USER>(\w+)<\/USER>/.exec(init.body)![1]);
  const key = /<KEY>(\w+)<\/KEY>/.exec(init.body)![1];
  if (/99990002/.test(init.body)) throw new Error("socket hang up");
  const code = /99990003/.test(init.body) ? "7002" : "0";
  return new Response(`<QLINK><HDR><KEY>${key}</KEY></HDR><DATA><ERR_CODE>${code}</ERR_CODE><APP_CODE>01</APP_CODE><WEB_FUNCTION_LOG_ID>555</WEB_FUNCTION_LOG_ID></DATA></QLINK>`);
}) as any;
const svc = new QlinkMaintenanceService(prisma, fake);
const file = `employee_number,reference,surname,initials,id_number,change,current_premium,new_premium
99990001,ZZTEST1,TEST,T,8911110000000,increase,249,259
99990002,ZZTEST2,TEST,T,8911110000000,increase,249,259
99990003,ZZTEST3,TEST,T,8911110000000,cancel,249,
99990004,ZZTEST4,,,,increase,249,259`;
test.after(async () => {
  await prisma.qlinkMaintenanceItem.deleteMany({ where: { runId: { in: runs } } });
  await prisma.qlinkMaintenanceRun.deleteMany({ where: { id: { in: runs } } });
  await prisma.premiumUpdate.deleteMany({ where: { memberId: { in: ["99990011", "99990012"] } } });
  await prisma.$disconnect();
});
test("run lifecycle: approve, send once, unclear lines are never resent", async () => {
  const [{ run, items }] = await svc.createRuns({ name: "TEST RUN", salaryMonth: month, content: file, createdBy: 1 });
  runs.push(run.id);
  assert.deepEqual(items.map(i => i.status), ["ready", "ready", "ready", "invalid"]);
  assert.ok(items[0].idNo.endsWith("*******"));
  await assert.rejects(svc.start(run.id), /Approve/);
  await assert.rejects(svc.approve(run.id, 1, "LIVE"), /blocked|locked/);
  await svc.approve(run.id, 1, "QA");
  await svc.sendAll(run.id);
  const after = (await svc.get(run.id)).items.map(i => [i.status, i.errorCode, i.qlinkLogId]);
  assert.deepEqual(after, [["accepted", null, "555"], ["unknown", "TRANSPORT", null], ["rejected", "7002", "555"], ["invalid", null, null]]);
  assert.equal(calls, 3);
  await svc.sendAll(run.id);
  assert.equal(calls, 3, "no line may be sent twice");
  assert.ok(urls.every(u => u.includes("govtest.")), "test runs go to the test server");
  // Test-server runs never block the same list from being loaded again (e.g. for live).
  const [second] = await svc.createRuns({ name: "AGAIN", salaryMonth: month, content: file, createdBy: 1 });
  runs.push(second.run.id);
  assert.deepEqual(second.items.map(i => i.status), ["ready", "ready", "ready", "invalid"]);
  const unknown = (await svc.get(run.id)).items[1];
  await svc.resolve(unknown.id, 1, "rejected", "Not on portal");
  assert.equal((await svc.get(run.id)).run.status, "completed");
});
test("payrolls not confirmed with Q-Link stay on hold", async () => {
  const { run } = await svc.createRun({ name: "BMA", salaryMonth: month, payroll: "94", createdBy: 1,
    rows: [["employee_number","reference","surname","initials","id_number","change","new_premium"],["99990005","ZZTEST5","TEST","T","8911110000000","increase","259"]] });
  runs.push(run.id);
  assert.equal(run.payroll, "94");
  await assert.rejects(svc.approve(run.id, 1, "QA"), /Payroll 94 is on hold/);
});

test("live runs: locked until switched on; then live URL and login, real IDs only, never twice", async () => {
  const id = (() => { for (let n = 0; ; n++) { const c = "800101500" + String(n).padStart(3, "0") + "8"; if (validSaId(c)) return c; for (let d = 0; d < 10; d++) { const x = c.slice(0, 12) + d; if (validSaId(x)) return x; } } })();
  const live = `employee_number,reference,surname,initials,id_number,change,new_premium
99990011,ZZLIVE1,SMITH,J,${id},increase,259
99990012,ZZLIVE2,SMITH,J,8911110000000,increase,259`;
  const saved = { ...process.env };
  try {
    delete process.env.QLINK_LIVE_SENDING_ENABLED;
    process.env.QLINK_LIVE_XML_USER = "LIVEUSER"; process.env.QLINK_LIVE_XML_PASSWORD = "LIVEPASS";
    const [{ run }] = await svc.createRuns({ name: "LIVE", salaryMonth: month, content: live, createdBy: 1 });
    runs.push(run.id);
    await assert.rejects(svc.approve(run.id, 1, "LIVE"), /locked/);
    process.env.QLINK_LIVE_SENDING_ENABLED = "true";
    const approved = await svc.approve(run.id, 1, "LIVE");
    assert.equal(approved.run.target, "LIVE");
    assert.deepEqual(approved.items.map(i => i.status), ["ready", "invalid"]);
    assert.match(approved.items[1].errorMessage!, /check digit/);
    const before = calls;
    await svc.sendAll(run.id);
    assert.equal(calls, before + 1);
    assert.ok(urls.at(-1)!.startsWith("https://gov.qlink.co.za/")); assert.equal(users.at(-1), "LIVEUSER");
    // The same line in another live run for the same month is set aside at approval.
    const [{ run: again }] = await svc.createRuns({ name: "LIVE2", salaryMonth: month, content: live, createdBy: 1 });
    runs.push(again.id);
    assert.equal((await svc.get(again.id)).items[0].status, "invalid");
  } finally {
    for (const k of ["QLINK_LIVE_SENDING_ENABLED", "QLINK_LIVE_XML_USER", "QLINK_LIVE_XML_PASSWORD"]) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
});
