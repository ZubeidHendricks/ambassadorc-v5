/**
 * Regression test: premium increase letters across mixed sources.
 *
 * The premium-changes list can serve records from two sources at once:
 * native PremiumChange rows (e.g. created by the batch endpoint) and FoxPro
 * sync rows (when sync_* tables exist). IDs can collide across sources, so
 * every row carries a `source` marker and the per-record document routes
 * accept ?source= to pin resolution. This script verifies:
 *   1. Every listed row has a valid source marker.
 *   2. Each row's letter PDF resolves via its own source (no cross-source mixups).
 *   3. GET /premium-increase/letters.pdf aggregates ALL listed records —
 *      native batch output must remain retrievable when sync tables exist.
 *
 * Usage: node scripts/test-premium-letters.js   (backend must be running)
 */

const BASE = process.env.API_BASE_URL || "http://localhost:3001";
const ADMIN_MOBILE = process.env.SMOKE_ADMIN_MOBILE || "0800000000";
const ADMIN_PASS = process.env.SMOKE_ADMIN_PASSWORD || "Admin@2024";

let failures = 0;
function check(name, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` (${detail})` : ""}`);
  if (!ok) failures++;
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

  // 1. List rows must all carry a source marker
  const listRes = await fetch(`${BASE}/api/policies/premium-changes?limit=50`, { headers });
  const list = await listRes.json();
  const rows = list?.data?.premiumChanges ?? [];
  check("premium-changes list responds", listRes.status === 200, `status=${listRes.status}, rows=${rows.length}`);
  check(
    "every listed row has a valid source marker",
    rows.length === 0 || rows.every((r) => r.source === "sync" || r.source === "native"),
    rows.map((r) => `${r.id}:${r.source ?? "MISSING"}`).join(", ") || "no rows"
  );

  const sources = new Set(rows.map((r) => r.source));
  console.log(`INFO  sources present: ${[...sources].join(", ") || "none"}`);

  // 2. Each row's letter must resolve via its own source
  let pdfOk = true;
  const details = [];
  for (const r of rows.slice(0, 10)) {
    const res = await fetch(`${BASE}/api/documents/premium-increase/${r.id}/pdf?source=${r.source}`, { headers });
    const buf = Buffer.from(await res.arrayBuffer());
    const isPdf = res.status === 200 && buf.slice(0, 5).toString() === "%PDF-";
    if (!isPdf) pdfOk = false;
    details.push(`${r.source}#${r.id}=${res.status}`);
  }
  check("each row's letter resolves via its pinned source", pdfOk, details.join(", ") || "no rows");

  // 2b. Cross-source pinning: source=sync for an ID with no sync row must 404, never fall back
  const nativeRow = rows.find((r) => r.source === "native");
  if (nativeRow && !rows.some((r) => r.source === "sync" && r.id === nativeRow.id)) {
    const res = await fetch(`${BASE}/api/documents/premium-increase/${nativeRow.id}/pdf?source=sync`, { headers });
    check("source=sync never falls back to a native record", res.status === 404, `status=${res.status}`);
  }

  // 3. Combined letters.pdf aggregates all listed records (page count >= row count)
  const allRes = await fetch(`${BASE}/api/documents/premium-increase/letters.pdf`, { headers });
  if (rows.length === 0) {
    check("combined letters.pdf rejects cleanly when no records", allRes.status === 400, `status=${allRes.status}`);
  } else {
    const buf = Buffer.from(await allRes.arrayBuffer());
    const pages = (buf.toString("latin1").match(/\/Type\s*\/Page[^s]/g) || []).length;
    check(
      "combined letters.pdf includes every listed record (all sources)",
      allRes.status === 200 && buf.slice(0, 5).toString() === "%PDF-" && pages >= Math.min(rows.length, 50),
      `status=${allRes.status}, pages=${pages}, listed=${rows.length}`
    );
  }

  console.log(failures === 0 ? "\nAll premium letter tests passed." : `\n${failures} test(s) FAILED.`);
  if (failures > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error("Test runner failed:", err.message);
  process.exit(1);
});
