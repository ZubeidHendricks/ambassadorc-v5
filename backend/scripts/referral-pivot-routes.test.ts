import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import express from "express";
import leadRoutes from "../src/routes/leads";
import commissionRoutes from "../src/routes/commissions";
import { signToken } from "../src/lib/jwt";
import { buildTemplateBody, type UltraMsgTemplate } from "../src/integrations/ultramsg";

async function testClosedLeadSubmissionRoute() {
  const app = express();
  app.use(express.json());
  app.use("/api/leads", leadRoutes);
  const server = app.listen(0, "127.0.0.1");

  try {
    await new Promise<void>((resolve, reject) => {
      server.once("listening", resolve);
      server.once("error", reject);
    });
    const address = server.address();
    assert(address && typeof address !== "string");
    const token = signToken({ id: 999_999, mobileNo: "0800000000", role: "AMBASSADOR" });
    const response = await fetch(`http://127.0.0.1:${address.port}/api/leads`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        firstName: "Bypass",
        lastName: "Attempt",
        contactNo: "0821234567",
        type: "REFERRAL_LEAD",
      }),
    });
    const body = await response.json() as { code?: string };
    assert.equal(response.status, 403);
    assert.equal(body.code, "LEAD_SUBMISSION_CLOSED");
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => error ? reject(error) : resolve())
    );
  }
}

async function testClosedLegacyCommissionPaymentRoute() {
  const app = express();
  app.use(express.json());
  app.use("/api/commissions", commissionRoutes);
  const server = app.listen(0, "127.0.0.1");

  try {
    await new Promise<void>((resolve, reject) => {
      server.once("listening", resolve);
      server.once("error", reject);
    });
    const address = server.address();
    assert(address && typeof address !== "string");
    const token = signToken({ id: 999_999, mobileNo: "0800000000", role: "ADMIN" });
    const response = await fetch(`http://127.0.0.1:${address.port}/api/commissions/1/pay`, {
      method: "PUT",
      headers: { authorization: `Bearer ${token}` },
    });
    const body = await response.json() as { code?: string };
    assert.equal(response.status, 410);
    assert.equal(body.code, "LEGACY_COMMISSION_PAYMENTS_CLOSED");
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => error ? reject(error) : resolve())
    );
  }
}

async function testLegacyCommissionHistoryAccess() {
  const app = express();
  app.use(express.json());
  app.use("/api/commissions", commissionRoutes);
  const server = app.listen(0, "127.0.0.1");

  try {
    await new Promise<void>((resolve, reject) => {
      server.once("listening", resolve);
      server.once("error", reject);
    });
    const address = server.address();
    assert(address && typeof address !== "string");
    const baseUrl = `http://127.0.0.1:${address.port}/api/commissions`;
    const ambassadorToken = signToken({
      id: 999_998,
      mobileNo: "0800000001",
      role: "AMBASSADOR",
    });

    for (const endpoint of ["?limit=1", "/summary"]) {
      const response = await fetch(`${baseUrl}${endpoint}`, {
        headers: { authorization: `Bearer ${ambassadorToken}` },
      });
      const body = await response.json() as { code?: string };
      assert.equal(response.status, 403);
      assert.equal(body.code, "LEGACY_COMMISSION_HISTORY_ADMIN_ONLY");
    }

    const adminToken = signToken({
      id: 999_999,
      mobileNo: "0800000000",
      role: "ADMIN",
    });
    const adminResponse = await fetch(`${baseUrl}?limit=1`, {
      headers: { authorization: `Bearer ${adminToken}` },
    });
    const adminBody = await adminResponse.json() as {
      data?: { readOnly?: boolean; legacy?: boolean };
    };
    assert.equal(adminResponse.status, 200);
    assert.equal(adminBody.data?.readOnly, true);
    assert.equal(adminBody.data?.legacy, true);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => error ? reject(error) : resolve())
    );
  }
}

function testDashboardUsesOnlyActivationLedger() {
  const dashboardRoute = fs.readFileSync(path.resolve("src/routes/dashboard.ts"), "utf8");
  const dashboardPage = fs.readFileSync(path.resolve("../frontend/src/pages/Dashboard.tsx"), "utf8");
  const paymentRoute = fs.readFileSync(path.resolve("src/routes/ambassador-payments.ts"), "utf8");
  const paymentPage = fs.readFileSync(path.resolve("../frontend/src/pages/Payments.tsx"), "utf8");
  const reportsRoute = fs.readFileSync(path.resolve("src/routes/reports.ts"), "utf8");
  const reportsPage = fs.readFileSync(path.resolve("../frontend/src/pages/admin/Reports.tsx"), "utf8");
  const leaderboardRoute = fs.readFileSync(path.resolve("src/routes/leaderboard.ts"), "utf8");
  const leaderboardPage = fs.readFileSync(path.resolve("../frontend/src/pages/Leaderboard.tsx"), "utf8");
  const adminRoute = fs.readFileSync(path.resolve("src/routes/admin.ts"), "utf8");
  const agentsPage = fs.readFileSync(path.resolve("../frontend/src/pages/admin/Agents.tsx"), "utf8");
  const commissionRoute = fs.readFileSync(path.resolve("src/routes/commissions.ts"), "utf8");
  const workflowTemplates = fs.readFileSync(path.resolve("src/workflows/templates.ts"), "utf8");
  const appRoutes = fs.readFileSync(path.resolve("../frontend/src/App.tsx"), "utf8");
  const navConfig = fs.readFileSync(path.resolve("../frontend/src/components/layout/navConfig.ts"), "utf8");
  const adminDashboard = fs.readFileSync(path.resolve("../frontend/src/pages/admin/AdminDashboard.tsx"), "utf8");
  const referralsRoute = fs.readFileSync(path.resolve("src/routes/referrals.ts"), "utf8");
  const frontendApi = fs.readFileSync(path.resolve("../frontend/src/lib/api.ts"), "utf8");
  const badge = fs.readFileSync(path.resolve("../frontend/src/components/ui/badge.tsx"), "utf8");
  const activationService = fs.readFileSync(path.resolve("src/services/activation-remuneration.ts"), "utf8");

  assert.match(dashboardRoute, /activationEarning\.findMany/);
  assert.match(dashboardRoute, /activationMonthlyBonus\.findMany/);
  assert.match(dashboardRoute, /type:\s*"ACTIVATION_LEDGER"/);
  assert.match(dashboardRoute, /sastPeriodMonth/);
  assert.doesNotMatch(dashboardRoute, /MEMBER_SIGNUP|paidMemberSignups|referralBatchEarnings|Math\.floor/);
  assert.doesNotMatch(dashboardPage, /memberSignup|referralBatchEarnings|thisMonthLeads/);
  assert.match(dashboardPage, /thisMonthActivations/);
  assert.match(dashboardPage, /earnings\?\.dataFee/);
  assert.match(paymentRoute, /type:\s*"ACTIVATION_LEDGER",\s*status:\s*"PAID"/);
  assert.match(paymentRoute, /type:\s*"ACTIVATION_LEDGER",\s*status:\s*"PENDING"/);
  assert.match(paymentRoute, /status:\s*"EARNED"/);
  assert.match(paymentRoute, /linkedAmount/);
  assert.match(paymentRoute, /unassignedEarnings/);
  assert.match(paymentRoute, /New eligible ledger rows are not included in this payment/);
  assert.match(paymentRoute, /lockActivationLedgerPeriod\(tx,\s*ambassador\.id,\s*period\)/);
  assert.match(paymentRoute, /lockActivationLedgerPeriod\(tx,\s*identity\.ambassadorId,\s*identity\.activationPeriodMonth\)/);
  assert.match(activationService, /pg_advisory_xact_lock/);
  assert.match(paymentRoute, /totalPaid\s*=\s*Number\(paidLedgerPayments\._sum\.amount/);
  assert.match(paymentRoute, /totalPending\s*=\s*Number\(pendingLedgerPayments\._sum\.amount/);
  assert.doesNotMatch(paymentRoute, /take:\s*100/);
  assert.match(paymentRoute, /totalEarned:\s*activationEarnings \+ monthlyBonus/);
  assert.match(paymentPage, /EMPTY_SUMMARY/);
  assert.match(paymentPage, /summary\.totalEarned\.toLocaleString/);
  const earningsReport = reportsRoute.slice(
    reportsRoute.indexOf('router.get("/ambassador-earnings"'),
    reportsRoute.indexOf('router.get("/operations/export-status"')
  );
  assert.match(earningsReport, /activationEarnings/);
  assert.match(earningsReport, /activationBonuses/);
  assert.match(earningsReport, /row\.status === "EARNED"/);
  assert.match(earningsReport, /row\.status === "REVERSED"/);
  assert.match(earningsReport, /Ledger Status/);
  assert.match(earningsReport, /Reversal Reason/);
  assert.match(earningsReport, /type:\s*"ACTIVATION_LEDGER"/);
  assert.match(earningsReport, /sastReportBounds/);
  assert.match(earningsReport, /activationEarnings:\s*\{\s*some:/);
  assert.match(earningsReport, /activationBonuses:\s*\{\s*some:/);
  assert.match(earningsReport, /Account Active/);
  assert.doesNotMatch(earningsReport, /where:\s*\{\s*isActive:\s*true/);
  assert.doesNotMatch(earningsReport, /MEMBER_SIGNUP|Math\.floor|batchEarnings|amountDue/);
  assert.match(reportsPage, /Audit report only/);
  assert.doesNotMatch(reportsPage, /Member Sign-Ups Detail|Referral Batches|Amount Due/);
  assert.match(leaderboardRoute, /activationEarnings/);
  assert.match(leaderboardRoute, /activationBonuses/);
  assert.doesNotMatch(leaderboardRoute, /sales\s*\*\s*109|sync_sales_data|MEMBER_SIGNUP/);
  assert.match(leaderboardPage, /Successful Activations/);
  assert.match(leaderboardPage, /Ledger Earnings/);
  const agentsRoute = adminRoute.slice(
    adminRoute.indexOf('router.get("/agents"'),
    adminRoute.indexOf('router.post("/agents"')
  );
  assert.match(agentsRoute, /activationEarnings/);
  assert.match(agentsRoute, /activationBonuses/);
  assert.match(agentsRoute, /totalLedgerEarnings/);
  assert.doesNotMatch(agentsRoute, /\*\s*109|totalCommission/);
  assert.match(agentsPage, /Successful Activations/);
  assert.match(agentsPage, /Ledger Earnings/);
  assert.match(commissionRoute, /LEGACY_COMMISSION_PAYMENTS_CLOSED/);
  assert.match(commissionRoute, /LEGACY_COMMISSION_HISTORY_ADMIN_ONLY/);
  assert.match(commissionRoute, /readOnly:\s*true/);
  assert.doesNotMatch(commissionRoute, /commission\.update|sync_sales_data/);
  assert.doesNotMatch(workflowTemplates, /agentName:\s*"commission-calculator"/);
  assert.match(workflowTemplates, /workflowStep\.deleteMany/);
  assert.match(appRoutes, /path="\/admin\/commissions"[\s\S]*Navigate to="\/admin\/ambassador-backend"/);
  assert.doesNotMatch(navConfig, /\/admin\/commissions/);
  assert.match(adminRoute, /type:\s*"ACTIVATION_LEDGER",\s*status:\s*"PAID"/);
  assert.doesNotMatch(adminDashboard, /Commissions|commissionsPaid|Commission Ratio/);
  assert.match(frontendApi, /refName:\s*referral\.name/);
  assert.match(frontendApi, /refContactNo:\s*referral\.contactNo/);
  assert.match(referralsRoute, /status:\s*referralBatchStatus\(b\.referrals\)/);
  assert.match(referralsRoute, /name:\s*referral\.refName/);
  assert.match(referralsRoute, /contactNo:\s*referral\.refContactNo/);
  assert.match(badge, /\(status \?\? ''\)\.toLowerCase\(\)/);
  assert.match(frontendApi, /cellphone:\s*payload\.phone/);
  assert.match(frontendApi, /address1:\s*payload\.address/);
  assert.doesNotMatch(activationService, /activationEarning\.delete|activationMonthlyBonus\.delete/);
  assert.match(activationService, /status:\s*"REVERSED"/);
  assert.match(activationService, /reversalReason:/);
}

function testReferralCommunicationsUseActivationOnlyRules() {
  const submitPage = fs.readFileSync(path.resolve("../frontend/src/pages/SubmitReferrals.tsx"), "utf8");
  const workflowTemplates = fs.readFileSync(path.resolve("src/workflows/templates.ts"), "utf8");
  const legacyRewardPattern =
    /R100\s+(?:for|per)\s+(?:every\s+)?10|every\s+10\s+referrals|successful\s+(?:member\s*)?signups?|CASH SEND|earn\s+commissions?/i;

  assert.doesNotMatch(submitPage, legacyRewardPattern);
  assert.match(submitPage, /R100 only after an attributed policy successfully activates/);
  assert.match(submitPage, /R1,000 monthly bonus at 11 or more successful activations/);
  assert.doesNotMatch(workflowTemplates, legacyRewardPattern);
  assert.ok(
    (workflowTemplates.match(/Submission itself does not earn a payment/g) ?? []).length >= 2,
    "Every ambassador onboarding SMS must state that submission itself earns no payment"
  );
  assert.ok(
    (workflowTemplates.match(/R100 only after an attributed policy successfully activates/g) ?? []).length >= 2,
    "Every ambassador onboarding SMS must state the activation-only R100 rule"
  );

  const templates: UltraMsgTemplate[] = [
    "ambassador_invite",
    "referrals_received",
    "member_signup",
  ];
  for (const template of templates) {
    const body = buildTemplateBody(template, "Test Ambassador");
    assert.doesNotMatch(body, legacyRewardPattern, `${template} contains a retired reward promise`);
    assert.match(body, /R100 only when an explicitly attributed policy successfully activates/);
    assert.match(body, /R1,000 monthly bonus when you reach 11 or more successful activations/);
  }
  assert.match(
    buildTemplateBody("referrals_received"),
    /Submitting referrals does not create a payment/
  );
}

testDashboardUsesOnlyActivationLedger();
testReferralCommunicationsUseActivationOnlyRules();
Promise.all([
  testClosedLeadSubmissionRoute(),
  testClosedLegacyCommissionPaymentRoute(),
  testLegacyCommissionHistoryAccess(),
])
  .then(() => console.log("Referral-only route and dashboard ledger tests passed."))
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });