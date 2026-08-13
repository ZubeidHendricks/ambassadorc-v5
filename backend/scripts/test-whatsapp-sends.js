/**
 * Targeted tests for the WhatsApp document-send endpoints.
 *
 * Runs against a live backend (default http://localhost:3001) and verifies,
 * for whichever data source is active (native Prisma tables or FoxPro sync
 * tables — the routes try sync first, then fall back to native):
 *
 *  - PDF generation succeeds for welcome packs, premium increases, interim comms
 *  - Send endpoints return success (200) or a clean gateway error (502/503)
 *  - Invalid IDs / payloads are rejected (400) AND audited
 *  - Missing records are rejected (404) AND audited
 *
 * Usage: cd backend && node scripts/test-whatsapp-sends.js
 */
const { PrismaClient } = require("@prisma/client");

const BASE = process.env.API_BASE || "http://localhost:3001/api";
const ADMIN = { mobileNo: "0800000000", password: "Admin@2024" };

let failures = 0;
function check(name, ok, extra) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? ` (${extra})` : ""}`);
  if (!ok) failures++;
}

async function api(token, method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const ct = res.headers.get("content-type") || "";
  const data = ct.includes("json") ? await res.json().catch(() => ({})) : await res.arrayBuffer();
  return { status: res.status, data, isPdf: ct.includes("pdf") };
}

async function main() {
  const prisma = new PrismaClient();

  // Login
  const login = await fetch(`${BASE}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(ADMIN),
  }).then((r) => r.json());
  if (!login?.data?.token) throw new Error("Admin login failed — is the backend running and seeded?");
  const token = login.data.token;

  // Discover IDs from the same list endpoints the UI uses
  const wpList = await api(token, "GET", "/documents/welcome-pack?limit=1");
  const pcList = await api(token, "GET", "/policies/premium-changes?limit=1");
  const clList = await api(token, "GET", "/clients?limit=5");
  const wpId = wpList.data?.data?.documents?.[0]?.id;
  const pcId = pcList.data?.data?.premiumChanges?.[0]?.id;
  const clients = clList.data?.data?.clients ?? [];
  const clientWithPhone = clients.find((c) => c.cellphone || c.phone);

  const auditCountBefore = await prisma.auditLog.count({ where: { action: { startsWith: "SEND_WHATSAPP" } } });

  // ── PDF generation ──
  if (wpId) {
    const r = await api(token, "GET", `/documents/welcome-pack/${wpId}/pdf`);
    check("welcome pack PDF generates", r.status === 200 && r.isPdf, `id=${wpId} status=${r.status}`);
  } else check("welcome pack list has rows", false, "no welcome packs found");

  if (pcId) {
    const r = await api(token, "GET", `/documents/premium-increase/${pcId}/pdf`);
    check("premium increase PDF generates", r.status === 200 && r.isPdf, `id=${pcId} status=${r.status}`);
  } else check("premium change list has rows", false, "no premium changes found");

  if (clientWithPhone) {
    const r = await api(token, "POST", "/documents/interim-comms/pdf", {
      clientId: clientWithPhone.id, subject: "Test letter", body: "Test body.",
    });
    check("interim comms PDF generates", r.status === 200 && r.isPdf, `clientId=${clientWithPhone.id} status=${r.status}`);
  } else check("clients list has a client with a phone", false);

  // ── Sends: 200 (configured) or clean 502/503 gateway error ──
  // Safety guard: if the WhatsApp gateway is configured, these calls would
  // deliver REAL documents to clients discovered from the live lists (and mark
  // native welcome packs as sent). Require explicit opt-in in that case.
  const gatewayConfigured = !!(process.env.ULTRAMSG_INSTANCE_ID && process.env.ULTRAMSG_TOKEN);
  const liveOptIn = process.env.ALLOW_LIVE_WHATSAPP_TEST === "1";
  const runSends = !gatewayConfigured || liveOptIn;
  if (!runSends) {
    console.log("SKIP  live send tests (gateway configured; set ALLOW_LIVE_WHATSAPP_TEST=1 to run against real recipients)");
  }
  // 200 = delivered, 502/503 = clean gateway error, 400 = clean validated
  // rejection (e.g. record has no phone number) — all are handled outcomes.
  const okSend = (s) => s === 200 || s === 400 || s === 502 || s === 503;
  if (runSends && wpId) {
    const r = await api(token, "POST", `/documents/welcome-pack/${wpId}/send-whatsapp`);
    check("welcome pack send returns success or clean gateway error", okSend(r.status), `status=${r.status}`);
  }
  if (runSends && pcId) {
    const r = await api(token, "POST", `/documents/premium-increase/${pcId}/send-whatsapp`);
    check("premium increase send returns success or clean gateway error", okSend(r.status), `status=${r.status}`);
  }
  if (runSends && clientWithPhone) {
    const r = await api(token, "POST", "/documents/interim-comms/send-whatsapp", {
      clientId: clientWithPhone.id, subject: "Test letter", body: "Test body.",
    });
    check("interim comms send returns success or clean gateway error", okSend(r.status), `status=${r.status}`);
  }

  // ── Validation failures return 4xx ──
  const badId = await api(token, "POST", "/documents/welcome-pack/not-a-number/send-whatsapp");
  check("invalid welcome pack ID rejected", badId.status === 400, `status=${badId.status}`);
  const badPc = await api(token, "POST", "/documents/premium-increase/-5/send-whatsapp");
  check("invalid premium change ID rejected", badPc.status === 400, `status=${badPc.status}`);
  const missing = await api(token, "POST", "/documents/welcome-pack/999999/send-whatsapp");
  check("missing welcome pack rejected", missing.status === 404, `status=${missing.status}`);
  const badPayload = await api(token, "POST", "/documents/interim-comms/send-whatsapp", { clientId: "x" });
  check("invalid interim comms payload rejected", badPayload.status === 400, `status=${badPayload.status}`);
  const missingClient = await api(token, "POST", "/documents/interim-comms/send-whatsapp", {
    clientId: 999999, subject: "T", body: "B",
  });
  check("missing interim comms client rejected", missingClient.status === 404, `status=${missingClient.status}`);

  // ── Every attempt above must be audited ──
  const auditCountAfter = await prisma.auditLog.count({ where: { action: { startsWith: "SEND_WHATSAPP" } } });
  const attempted =
    (runSends ? (wpId ? 1 : 0) + (pcId ? 1 : 0) + (clientWithPhone ? 1 : 0) : 0) + 5; // 5 validation-failure attempts
  check(
    "every send attempt (incl. validation failures) is audited",
    auditCountAfter - auditCountBefore >= attempted,
    `new audit rows=${auditCountAfter - auditCountBefore}, attempts=${attempted}`
  );

  await prisma.$disconnect();
  console.log(failures === 0 ? "\nAll WhatsApp send tests passed." : `\n${failures} test(s) FAILED.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
