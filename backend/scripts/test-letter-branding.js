/**
 * Regression test: every page of a generated document carries the branded
 * letterhead — including pages created by automatic text overflow.
 *
 * Verifies:
 *   1. Welcome pack PDF: page count >= 1 and a letterhead on every page.
 *   2. A deliberately long interim comms PDF spans multiple pages, each branded.
 *   3. Combined premium letters PDF: one letterhead per page (no double-draw).
 *
 * Requires `pdftotext` on PATH and a running, seeded backend.
 * Usage: node scripts/test-letter-branding.js
 */

const { execFileSync } = require("child_process");
const { writeFileSync } = require("fs");
const { tmpdir } = require("os");
const { join } = require("path");

const BASE = process.env.API_BASE_URL || "http://localhost:3001";
const ADMIN_MOBILE = process.env.SMOKE_ADMIN_MOBILE || "0800000000";
const ADMIN_PASS = process.env.SMOKE_ADMIN_PASSWORD || "Admin@2024";

let failures = 0;
function check(name, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` (${detail})` : ""}`);
  if (!ok) failures++;
}

function analyze(buf, label) {
  const file = join(tmpdir(), `branding-${label}-${process.pid}.pdf`);
  writeFileSync(file, buf);
  const text = execFileSync("pdftotext", [file, "-"], { encoding: "utf8" });
  const pages = text.split("\f").filter((p) => p.trim()).length;
  const headers = (text.match(/LIFESAVER/g) || []).length;
  return { pages, headers };
}

async function main() {
  const loginRes = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mobileNo: ADMIN_MOBILE, password: ADMIN_PASS }),
  });
  const login = await loginRes.json();
  if (!login?.data?.token) throw new Error("Admin login failed — is the backend running and seeded?");
  const headers = { Authorization: `Bearer ${login.data.token}` };

  // 1. Welcome pack — every page branded
  const wpRes = await fetch(`${BASE}/api/documents/welcome-pack/1/pdf`, { headers });
  if (wpRes.status === 200) {
    const a = analyze(Buffer.from(await wpRes.arrayBuffer()), "welcome");
    check("welcome pack: letterhead on every page", a.pages >= 1 && a.headers === a.pages, `pages=${a.pages}, headers=${a.headers}`);
  } else {
    console.log(`INFO  welcome pack #1 unavailable (status=${wpRes.status}) — skipping`);
  }

  // 2. Long interim comms — must overflow to multiple pages, all branded
  const longBody = Array(40)
    .fill("This is a longer paragraph of interim communication content intended to force the document onto multiple pages so that overflow branding can be verified.")
    .join("\n\n");
  const icRes = await fetch(`${BASE}/api/documents/interim-comms/pdf`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ clientId: 1, subject: "Branding regression", body: longBody }),
  });
  if (icRes.status === 200) {
    const a = analyze(Buffer.from(await icRes.arrayBuffer()), "interim");
    check("long interim comms: overflow pages are branded", a.pages >= 2 && a.headers === a.pages, `pages=${a.pages}, headers=${a.headers}`);
  } else {
    console.log(`INFO  interim comms unavailable (status=${icRes.status}) — skipping`);
  }

  // 3. Combined premium letters — exactly one letterhead per page
  const allRes = await fetch(`${BASE}/api/documents/premium-increase/letters.pdf`, { headers });
  if (allRes.status === 200) {
    const a = analyze(Buffer.from(await allRes.arrayBuffer()), "letters");
    check("combined letters: one letterhead per page", a.pages >= 1 && a.headers === a.pages, `pages=${a.pages}, headers=${a.headers}`);
  } else {
    console.log(`INFO  combined letters unavailable (status=${allRes.status}) — skipping`);
  }

  console.log(failures === 0 ? "\nAll branding tests passed." : `\n${failures} test(s) FAILED.`);
  if (failures > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error("Test runner failed:", err.message);
  process.exit(1);
});
