import dotenv from "dotenv";
dotenv.config();
import { resolveJwtSecret } from "./lib/jwt-config";
resolveJwtSecret(); // Fail before listening when production is missing its signing secret.
if (!process.env.JWT_SECRET?.trim()) console.warn("JWT_SECRET missing: temporary development-only authentication fallback active.");

// Enable BigInt JSON serialization (PostgreSQL raw queries return BigInt)
(BigInt.prototype as any).toJSON = function () {
  const val = this as bigint;
  if (val >= BigInt(Number.MIN_SAFE_INTEGER) && val <= BigInt(Number.MAX_SAFE_INTEGER)) {
    return Number(val);
  }
  return val.toString();
};

import express, { Request, Response, NextFunction } from "express";
import path from "path";
import fs from "fs";
import helmet from "helmet";
import cors from "cors";
import rateLimit from "express-rate-limit";

import authRoutes from "./routes/auth";
import ambassadorRoutes from "./routes/ambassadors";
import referralRoutes from "./routes/referrals";
import leadRoutes from "./routes/leads";
import dashboardRoutes from "./routes/dashboard";
import clientRoutes from "./routes/clients";
import productRoutes from "./routes/products";
import policyRoutes from "./routes/policies";
import paymentRoutes from "./routes/payments";
import salesRoutes from "./routes/sales";
import documentRoutes from "./routes/documents";
import personalisedDocumentRoutes from "./routes/personalised-documents";
import resendWebhookRoutes from "./routes/resend-webhook";
import smsRoutes from "./routes/sms";
import qaRoutes from "./routes/qa";
import commissionRoutes from "./routes/commissions";
import adminRoutes from "./routes/admin";
import agentRoutes from "./routes/agents";
import workflowRoutes from "./routes/workflows";
import { orchestrator } from "./agents/index";
import { workflowEngine } from "./workflows/engine";
import { seedWorkflowTemplates } from "./workflows/templates";
import integrationRoutes from "./routes/integrations";
import providerRoutes from "./routes/providers";
import queryRoutes from "./routes/query";
import syncRoutes from "./routes/sync";
import registerPromotionRoutes from "./routes/register-promotion";
import registerCorrectionRoutes from "./routes/register-corrections";
import leaderboardRoutes from "./routes/leaderboard";
import reportsRoutes from "./routes/reports";
import ambassadorPaymentRoutes from "./routes/ambassador-payments";
import webhookRoutes from "./routes/webhooks";
import exportFeedbackRoutes from "./routes/export-feedback";
import masterRegisterRoutes from "./routes/master-registers";
import registerAiRoutes from "./routes/register-ai";
import { seedIntegrationConfigs } from "./integrations/index";
import { scheduleMidnightExport } from "./exports/engine";
import { runLeadScorer } from "./agents/lead-scorer";
import { runQaAutoChecker } from "./agents/qa-auto-checker";
import { runSmsDispatcher } from "./agents/sms-dispatcher";
import { runDebitOrderReconciler } from "./agents/debit-order-reconciler";
import { runWelcomePackSender } from "./agents/welcome-pack-sender";

const app = express();
const PORT = parseInt(process.env.PORT || "3001", 10);

app.set("trust proxy", 1);

// ─── Security Middleware ────────────────────────────────────────────────────

app.use(helmet());

app.use(
  cors({
    origin: true,
    credentials: true,
    methods: ["GET", "POST", "PUT", "DELETE", "PATCH"],
    allowedHeaders: [
      "Content-Type",
      "Authorization",
      "X-Master-Register-Password-B64",
      "X-Master-Register-Type",
      "X-Master-Register-Filename",
      "X-Master-Register-Confirmation",
      "X-Master-Register-Preview-Token",
    ],
  })
);

// ─── Rate Limiting ──────────────────────────────────────────────────────────

const isDev = process.env.NODE_ENV !== 'production';

const generalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: isDev ? 10_000 : 100,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: "Too many requests from this IP, please try again later.",
  },
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: isDev ? 500 : 20, // Stricter limit for auth endpoints
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: "Too many authentication attempts, please try again later.",
  },
});

app.use("/api", generalLimiter);
app.use("/api/auth", authLimiter);

// ─── Body Parser ────────────────────────────────────────────────────────────

// Feedback CSVs are carried inside JSON; allow escaping overhead without
// raising the limit on every API. The router caps decoded CSV content at 1 MB.
app.use("/api/export-feedback", express.json({ limit: "2mb" }));
app.use("/api/providers/qlink-runs", express.json({ limit: "8mb" }));
app.use("/api/webhooks/resend", resendWebhookRoutes);
app.use(express.json({ limit: "10kb" }));
app.use(express.urlencoded({ extended: true, limit: "10kb" }));

// ─── Health Check ───────────────────────────────────────────────────────────

app.get("/api/health", (_req: Request, res: Response) => {
  res.json({
    success: true,
    data: {
      status: "healthy",
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
    },
  });
});

// ─── Routes ─────────────────────────────────────────────────────────────────

app.use("/api/auth", authRoutes);
app.use("/api/ambassadors", ambassadorRoutes);
app.use("/api/referrals", referralRoutes);
app.use("/api/leads", leadRoutes);
app.use("/api/dashboard", dashboardRoutes);
app.use("/api/clients", clientRoutes);
app.use("/api/products", productRoutes);
app.use("/api/policies", policyRoutes);
app.use("/api/payments", paymentRoutes);
app.use("/api/sales", salesRoutes);
app.use("/api/documents/personalised", personalisedDocumentRoutes);
app.use("/api/documents", documentRoutes);
app.use("/api/sms", smsRoutes);
app.use("/api/qa", qaRoutes);
app.use("/api/commissions", commissionRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/agents", agentRoutes);
app.use("/api/workflows", workflowRoutes);
app.use("/api/integrations", integrationRoutes);
app.use("/api/providers", providerRoutes);
app.use("/api/query", queryRoutes);
app.use("/api/sync", syncRoutes);
app.use("/api/register-promotion", registerPromotionRoutes);
app.use("/api/register-corrections", registerCorrectionRoutes);
app.use("/api/leaderboard", leaderboardRoutes);
app.use("/api/reports", reportsRoutes);
app.use("/api/ambassador-payments", ambassadorPaymentRoutes);
app.use("/api/webhooks", webhookRoutes);
app.use("/api/export-feedback", exportFeedbackRoutes);
app.use("/api/master-registers", masterRegisterRoutes);
app.use("/api/register-ai", registerAiRoutes);

// ─── Serve Static Frontend (Production) ────────────────────────────────────

const publicDir = path.join(__dirname, "..", "public");
if (fs.existsSync(publicDir)) {
  // Serve the compiled React SPA whenever the public/ build is present.
  // This covers both the Docker deployment and any local test builds.
  app.use(express.static(publicDir));
  app.get("*", (_req: Request, res: Response) => {
    res.sendFile(path.join(publicDir, "index.html"));
  });
} else {
  // ─── 404 Handler (dev-only: no frontend build present) ───────────────────
  app.use((_req: Request, res: Response) => {
    res.status(404).json({
      success: false,
      error: "Route not found.",
    });
  });
}

// ─── Global Error Handler ───────────────────────────────────────────────────

app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  // Parser/database errors can carry request bodies or query values. Never
  // log the error object for credential-bearing requests.
  const isSensitiveRequest =
    _req.path.startsWith("/api/export-feedback") ||
    _req.path.startsWith("/api/master-registers") ||
    _req.path.startsWith("/api/register-ai") ||
    _req.path.startsWith("/api/auth/setup-admin");
  if (isSensitiveRequest) {
    console.error("Sensitive request failed", { name: err.name, status: (err as any).statusCode || 500 });
  } else {
    console.error("Unhandled error:", err);
  }

  const statusCode = (err as any).statusCode || 500;
  const message =
    process.env.NODE_ENV === "production" || isSensitiveRequest
      ? "An unexpected error occurred."
      : err.message;

  res.status(statusCode).json({
    success: false,
    error: message,
  });
});

// ─── Register AI Agents ────────────────────────────────────────────────────

orchestrator.register(
  "lead-scorer",
  "Analyzes and scores leads based on province, contact method, recency, and ambassador track record",
  runLeadScorer
);

orchestrator.register(
  "qa-auto-checker",
  "Automatically validates new sales for ID correctness, duplicates, missing fields, and premium tier matching",
  runQaAutoChecker
);

orchestrator.register(
  "sms-dispatcher",
  "Processes queued SMS messages with rate limiting (10/sec) and delivery tracking",
  runSmsDispatcher
);

orchestrator.register(
  "debit-order-reconciler",
  "Reconciles payment records against debit orders, flags failures, and lapses policies after 3 consecutive misses",
  runDebitOrderReconciler
);

orchestrator.register(
  "welcome-pack-sender",
  "Creates welcome packs for new active policies and queues welcome SMS messages",
  runWelcomePackSender
);

// ─── Start Server ───────────────────────────────────────────────────────────

if (process.env.SKIP_SERVER_LISTEN !== "true") app.listen(PORT, async () => {
  console.log(`Ambassador API server running on port ${PORT}`);
  console.log(`Environment: ${process.env.NODE_ENV || "development"}`);
  console.log(`Registered ${orchestrator.listAgents().length} AI agents`);

  // Seed default workflow templates on startup (no-op if already seeded)
  try {
    await seedWorkflowTemplates();
    console.log("Workflow engine initialised");
  } catch (err) {
    console.error("Failed to seed workflow templates:", err);
  }

  // Seed integration configs on startup (no-op if already present)
  try {
    await seedIntegrationConfigs();
    console.log("Integration configs initialised");
  } catch (err) {
    console.error("Failed to seed integration configs:", err);
  }

  console.log("Register-backed operations enabled; legacy database connections disabled.");

  // Schedule the midnight export (00:00 SAST = 22:00 UTC) — batches QA-passed
  // sales to Q-Link (Persal) / Netcash (debit order).
  try {
    scheduleMidnightExport(22);
    console.log("Midnight export scheduler started (runs at 22:00 UTC / 00:00 SAST)");
  } catch (err) {
    console.error("Failed to start midnight export scheduler:", err);
  }
});

export default app;
