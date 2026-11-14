-- Additive only. Apply to development; managed production schema changes use Replit's schema flow.
CREATE TABLE IF NOT EXISTS provider_submissions (
 id TEXT PRIMARY KEY, key TEXT NOT NULL UNIQUE, fingerprint TEXT NOT NULL,
 provider TEXT NOT NULL CHECK (provider IN ('NETCASH','QLINK')),
 mode TEXT NOT NULL DEFAULT 'dry_run', status TEXT NOT NULL DEFAULT 'dry_run',
 reference TEXT NOT NULL, "amountCents" INTEGER NOT NULL CHECK ("amountCents">0),
 "salaryMonth" TEXT NOT NULL, "saleId" INTEGER, "policyId" INTEGER,
 "approvedBy" INTEGER, "approvedAt" TIMESTAMP(3), "fileToken" TEXT, "errorCode" TEXT,
 request JSONB NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(provider, reference, "salaryMonth")
);
CREATE TABLE IF NOT EXISTS provider_events (
 id TEXT PRIMARY KEY, "submissionId" TEXT NOT NULL REFERENCES provider_submissions(id),
 kind TEXT NOT NULL, payload JSONB NOT NULL, "dedupeKey" TEXT UNIQUE,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS provider_events_submission_created ON provider_events("submissionId","createdAt");
