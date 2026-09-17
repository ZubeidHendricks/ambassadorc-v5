import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";

if (!["development", "test"].includes(process.env.NODE_ENV || "")) {
  throw new Error("Master-register integration fixtures may run only with NODE_ENV=development or NODE_ENV=test.");
}
process.env.SKIP_SERVER_LISTEN = "true";
process.env.JWT_SECRET = "master-register-integration-jwt-secret";
process.env.BANK_DETAILS_ENCRYPTION_KEY = Buffer.alloc(32, 13).toString("hex");
process.env.MASTER_REGISTER_PYTHON = `${process.cwd()}/../.pythonlibs/bin/python`;

const fixturePassword = process.env.MASTER_REGISTER_FIXTURE_PASSWORD || "test-only-master-register";
const fixtureDir = "/tmp";
const fixtureRun = randomBytes(4).readUInt32BE(0).toString().padStart(10, "0").slice(-7);
const testMobile = `079${fixtureRun}`;
const qaMobile = `078${fixtureRun}`;

function passwordHeader(value: string) {
  return Buffer.from(value, "utf8").toString("base64");
}

async function main() {
  const generated = spawnSync(process.env.MASTER_REGISTER_PYTHON!, ["scripts/create-master-register-fixtures.py"], {
    cwd: process.cwd(), env: process.env, stdio: "pipe",
  });
  assert.equal(generated.status, 0, "synthetic fixture generation failed");

  const prisma = (await import("../src/lib/prisma")).default;
  const { signToken } = await import("../src/lib/jwt");
  const admin = await prisma.ambassador.create({
    data: {
      firstName: "Synthetic", lastName: "Archive Tester", mobileNo: testMobile, passwordHash: "not-used",
      province: "GAUTENG", department: "Test", acceptTerms: true, isActive: true, role: "ADMIN",
    },
  });
  const operationalTables = ["clients", "policies", "sales", "payments", "commissions", "activation_earnings"];
  const operationalBefore = await Promise.all(operationalTables.map((table) => prisma.$queryRawUnsafe<any[]>(`SELECT COUNT(*)::int AS n FROM "${table}"`)));
  const app = (await import("../src/index")).default;
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}/api/master-registers`;
  const token = signToken({ id: admin.id, mobileNo: testMobile, role: "ADMIN" });
  const life = await readFile(`${fixtureDir}/lifesaver24-master-register-synthetic.xlsx`);
  const legal = await readFile(`${fixtureDir}/legal-master-register-synthetic.xlsx`);
  const headers = (type: string, password = fixturePassword, confirmation = false, previewToken?: string) => ({
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "X-Master-Register-Password-B64": passwordHeader(password),
    "X-Master-Register-Type": type,
    "X-Master-Register-Filename": "synthetic.xlsx",
    ...(confirmation ? { "X-Master-Register-Confirmation": "PRESERVE_ALL_ROWS" } : {}),
    ...(previewToken ? { "X-Master-Register-Preview-Token": previewToken } : {}),
  });
  const call = async (url: string, body?: Buffer, init: RequestInit = {}) => {
    const response = await fetch(`${base}${url}`, { ...init, body: body as unknown as BodyInit, headers: { ...(init.headers || {}) } });
    return { status: response.status, json: await response.json() as any };
  };
  try {
    const rejected = await call("/preview", life, { method: "POST", headers: headers("LIFESAVER_24", "wrong-password") });
    assert.equal(rejected.status, 400, "wrong password must not preview");

    const qa = await prisma.ambassador.create({
      data: { firstName: "Synthetic", lastName: "QA", mobileNo: qaMobile, passwordHash: "not-used", province: "GAUTENG", department: "Test", acceptTerms: true, isActive: true, role: "QA_OFFICER" },
    });
    const qaToken = signToken({ id: qa.id, mobileNo: qa.mobileNo, role: "QA_OFFICER" });
    const roleRejected = await fetch(`${base}/preview`, { method: "POST", body: life, headers: { ...headers("LIFESAVER_24"), Authorization: `Bearer ${qaToken}` } });
    assert.equal(roleRejected.status, 403, "non-admin role must be rejected before import");
    await prisma.ambassador.delete({ where: { id: qa.id } });

    const previewLife = await call("/preview", life, { method: "POST", headers: headers("LIFESAVER_24") });
    assert.equal(previewLife.status, 200);
    assert.equal(previewLife.json.data.dataRows, 2778);
    assert.ok(previewLife.json.data.retainedRows >= 2781, "headers and hidden styled row must be retained");
    assert.ok(previewLife.json.data.warningCount >= 4, "missing agent, malformed ID and duplicate IDs are warnings");

    const missingPreview = await call("/commit", life, { method: "POST", headers: headers("LIFESAVER_24", fixturePassword, true) });
    assert.equal(missingPreview.status, 400, "commit must require a signed preview token");
    const commitLife = await call("/commit", life, { method: "POST", headers: headers("LIFESAVER_24", fixturePassword, true, previewLife.json.data.previewToken) });
    assert.equal(commitLife.status, 201);
    assert.equal(commitLife.json.data.dataRows, 2778);
    const duplicate = await call("/commit", life, { method: "POST", headers: headers("LIFESAVER_24", fixturePassword, true, previewLife.json.data.previewToken) });
    assert.equal(duplicate.status, 200);
    assert.equal(duplicate.json.data.duplicate, true, "repeated upload is idempotent");

    const previewLegal = await call("/preview", legal, { method: "POST", headers: headers("LEGAL") });
    assert.equal(previewLegal.status, 200, previewLegal.json.error || "Legal preview failed");
    const commitLegal = await call("/commit", legal, { method: "POST", headers: headers("LEGAL", fixturePassword, true, previewLegal.json.data.previewToken) });
    assert.equal(commitLegal.status, 201);
    assert.equal(commitLegal.json.data.dataRows, 6939);
    const history = await call("/imports", undefined, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(history.status, 200);
    const committedIds = new Set([commitLife.json.data.id, commitLegal.json.data.id]);
    assert.equal(history.json.data.imports.filter((item: any) => committedIds.has(item.id)).reduce((total: number, item: any) => total + item.dataRows, 0), 9717, "expected LifeSaver 24 and Legal source-row counts must both be preserved");
    const conflictingPreview = await call("/preview", life, { method: "POST", headers: headers("LEGAL") });
    assert.equal(conflictingPreview.status, 200);
    const conflict = await call("/commit", life, { method: "POST", headers: headers("LEGAL", fixturePassword, true, conflictingPreview.json.data.previewToken) });
    assert.equal(conflict.status, 409, "same workbook under another archive type must be an explicit conflict");

    const listing = await call("/rows?search=Person0&registerType=LIFESAVER_24&page=1&limit=25", undefined, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(listing.status, 200);
    assert.ok(listing.json.data.records.length > 0, "committed records are searchable");
    const detail = await call(`/rows/${listing.json.data.records[0].id}`, undefined, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(detail.status, 200);
    assert.ok(detail.json.data.rawPayload.cells.some((cell: any) => cell.numberFormat === "0000000000000"), "formatted zero-prefixed identifiers are retained");
    assert.ok(detail.json.data.rawPayload.cells.some((cell: any) => cell.value === "=99.5"), "original formula is retained");
    assert.ok(detail.json.data.rawPayload.cells.some((cell: any) => cell.hyperlink?.target === "https://example.invalid/synthetic-source"), "original hyperlinks are retained");
    assert.equal(detail.json.data.sourceSheet, "Active");

    const operationalAfter = await Promise.all(operationalTables.map((table) => prisma.$queryRawUnsafe<any[]>(`SELECT COUNT(*)::int AS n FROM "${table}"`)));
    assert.deepEqual(operationalAfter.map((r) => r[0].n), operationalBefore.map((r) => r[0].n), "historical import must not mutate operational tables");
    console.log("master-register integration tests passed");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await prisma.$executeRawUnsafe(`DELETE FROM "historical_register_imports" WHERE "importedBy"=$1`, admin.id);
    await prisma.auditLog.deleteMany({ where: { userId: String(admin.id), action: "HISTORICAL_REGISTER_IMPORT" } });
    await prisma.ambassador.delete({ where: { id: admin.id } });
    await prisma.$disconnect();
  }
}

void main();