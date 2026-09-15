/**
 * Drive the historical master-register import through the running API.
 *
 * This deliberately goes over HTTP rather than writing rows directly: the
 * route owns the preview/commit handshake, the per-row encryption, the
 * advisory lock that makes a re-run idempotent, and the audit-log entry.
 * Reimplementing any of that in a script would let the two drift apart.
 *
 * The API must be running against the *same* database and the same
 * BANK_DETAILS_ENCRYPTION_KEY that the deployed app uses, otherwise the
 * archived rows are written with a key production cannot decrypt.
 *
 *   API_BASE=http://localhost:3001 ADMIN_MOBILE=... ADMIN_PASSWORD=... \
 *   LIFESAVER24_PASSWORD=... LEGAL_PASSWORD=... \
 *   node scripts/import-master-registers.mjs
 */
import { readFile } from "node:fs/promises";
import path from "node:path";

const API_BASE = process.env.API_BASE || "http://localhost:3001";
const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

const REGISTERS = [
  {
    registerType: "LIFESAVER_24",
    file: process.env.LIFESAVER24_FILE,
    password: process.env.LIFESAVER24_PASSWORD,
  },
  {
    registerType: "LEGAL",
    file: process.env.LEGAL_FILE,
    password: process.env.LEGAL_PASSWORD,
  },
];

async function login() {
  const res = await fetch(`${API_BASE}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      mobileNo: process.env.ADMIN_MOBILE,
      password: process.env.ADMIN_PASSWORD,
    }),
  });
  const body = await res.json();
  if (!res.ok || !body.success) throw new Error(`Login failed: ${body.error || res.status}`);
  if (body.data.ambassador.role !== "ADMIN") throw new Error("That account is not an administrator.");
  return body.data.token;
}

function registerHeaders(token, { registerType, password, file }) {
  return {
    authorization: `Bearer ${token}`,
    "content-type": XLSX_TYPE,
    "x-master-register-type": registerType,
    "x-master-register-password-b64": Buffer.from(password, "utf8").toString("base64"),
    "x-master-register-filename": encodeURIComponent(path.basename(file)),
  };
}

async function importRegister(token, register) {
  const content = await readFile(register.file);
  const headers = registerHeaders(token, register);

  const previewRes = await fetch(`${API_BASE}/api/master-registers/preview`, {
    method: "POST", headers, body: content,
  });
  const preview = await previewRes.json();
  if (!previewRes.ok || !preview.success) {
    throw new Error(`Preview failed for ${register.registerType}: ${preview.error || previewRes.status}`);
  }

  const { retainedRows, dataRows, warningCount, sheets, previewToken } = preview.data;
  console.log(`\n${register.registerType} — preview`);
  console.log(`  sheets:        ${sheets.map((s) => `${s.name}(${s.dataRows} data)`).join(", ")}`);
  console.log(`  retained rows: ${retainedRows}  data rows: ${dataRows}  warnings: ${warningCount}`);

  if (process.env.PREVIEW_ONLY === "1") {
    console.log("  PREVIEW_ONLY=1 — not committing.");
    return;
  }

  const commitRes = await fetch(`${API_BASE}/api/master-registers/commit`, {
    method: "POST",
    headers: {
      ...headers,
      "x-master-register-confirmation": "PRESERVE_ALL_ROWS",
      "x-master-register-preview-token": previewToken,
    },
    body: content,
  });
  const commit = await commitRes.json();
  if (!commitRes.ok || !commit.success) {
    throw new Error(`Commit failed for ${register.registerType}: ${commit.error || commitRes.status}`);
  }
  console.log(`  ${commit.data.duplicate ? "Already archived" : "Committed"} — import id ${commit.data.id}`);
}

async function main() {
  for (const register of REGISTERS) {
    if (!register.file) throw new Error(`Missing file path for ${register.registerType}.`);
    if (!register.password) throw new Error(`Missing workbook password for ${register.registerType}.`);
  }
  const token = await login();
  console.log("Authenticated as administrator.");
  for (const register of REGISTERS) await importRegister(token, register);
  console.log("\nDone.");
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
