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
