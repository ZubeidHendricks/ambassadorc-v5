-- Kept equivalent to migrations/20261114000000_personalised_document_archive/migration.sql
-- for installations using scripts/apply-migrations.sh.
-- Replit-managed production uses Publish schema diff instead; do not run this
-- manually against managed production.
CREATE TABLE IF NOT EXISTS "client_document_archives" (
  "id" TEXT PRIMARY KEY,
  "policyId" INTEGER NOT NULL REFERENCES "policies"("id") ON DELETE RESTRICT,
  "templateId" TEXT NOT NULL,
  "templateVersion" TEXT NOT NULL,
  "requestKey" TEXT NOT NULL UNIQUE,
  "deliveryKey" TEXT NOT NULL UNIQUE,
  "actorId" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "attemptedAt" TIMESTAMPTZ,
  "sentAt" TIMESTAMPTZ,
  "status" TEXT NOT NULL,
  "filename" TEXT,
  "sha256" TEXT,
  "providerId" TEXT,
  "pdf" BYTEA
);
CREATE INDEX IF NOT EXISTS "client_document_archives_policyId_createdAt_idx"
  ON "client_document_archives" ("policyId", "createdAt");
