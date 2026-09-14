-- Additive only. Apply to development after review; publish handles production schema.
-- Never use db push: unmanaged sync_* tables must be preserved.
CREATE TABLE IF NOT EXISTS "feedback_imports" (
  "id" SERIAL PRIMARY KEY, "provider" VARCHAR(20) NOT NULL, "contentHash" CHAR(64) NOT NULL,
  "sourceName" VARCHAR(255), "rowCount" INTEGER NOT NULL, "importedBy" INTEGER NOT NULL,
  "committedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE("provider", "contentHash")
);
CREATE TABLE IF NOT EXISTS "sale_export_masters" (
  "saleId" INTEGER PRIMARY KEY REFERENCES "sales"("id") ON DELETE CASCADE, "outcome" VARCHAR(20),
  "provider" VARCHAR(20), "externalReference" VARCHAR(150), "lastFeedbackAt" TIMESTAMP(3),
  "reason" VARCHAR(1000), "feedbackImportId" INTEGER REFERENCES "feedback_imports"("id") ON DELETE SET NULL,
  "feedbackSequence" INTEGER NOT NULL DEFAULT 0, "readyForReexport" BOOLEAN NOT NULL DEFAULT false,
  "lastExportedAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS "feedback_import_rows" (
  "id" SERIAL PRIMARY KEY, "feedbackImportId" INTEGER NOT NULL REFERENCES "feedback_imports"("id") ON DELETE CASCADE,
  "rowNumber" INTEGER NOT NULL, "saleId" INTEGER NOT NULL REFERENCES "sales"("id") ON DELETE RESTRICT,
  "policyNumber" VARCHAR(50), "outcome" VARCHAR(20) NOT NULL, "externalReference" VARCHAR(150),
  "reason" VARCHAR(1000), "feedbackAt" TIMESTAMP(3) NOT NULL, "sequence" INTEGER NOT NULL DEFAULT 0,
  "applied" BOOLEAN NOT NULL DEFAULT true, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS "bank_detail_repairs" (
  "id" SERIAL PRIMARY KEY, "saleId" INTEGER NOT NULL REFERENCES "sales"("id") ON DELETE CASCADE,
  "assignedToId" INTEGER, "status" VARCHAR(30) NOT NULL DEFAULT 'OPEN', "reason" VARCHAR(1000),
  "sourceImportId" INTEGER, "resolvedById" INTEGER, "resolvedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS "secure_bank_details" (
  "id" SERIAL PRIMARY KEY, "repairId" INTEGER NOT NULL UNIQUE REFERENCES "bank_detail_repairs"("id") ON DELETE CASCADE,
  "bankName" VARCHAR(100) NOT NULL, "accountLastFour" CHAR(4) NOT NULL, "accountCiphertext" TEXT NOT NULL,
  "branchCodeCiphertext" TEXT NOT NULL, "accountType" VARCHAR(30) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS "bank_detail_repair_events" (
  "id" SERIAL PRIMARY KEY, "repairId" INTEGER NOT NULL REFERENCES "bank_detail_repairs"("id") ON DELETE CASCADE,
  "actorId" INTEGER, "event" VARCHAR(50) NOT NULL, "reason" VARCHAR(1000), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS "export_file_contents" (
  "fileExportId" INTEGER PRIMARY KEY REFERENCES "file_exports"("id") ON DELETE CASCADE,
  "content" TEXT NOT NULL, "contentHash" CHAR(64) NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "sale_export_masters_outcome_idx" ON "sale_export_masters"("outcome");
CREATE INDEX IF NOT EXISTS "sale_export_masters_provider_idx" ON "sale_export_masters"("provider");
CREATE INDEX IF NOT EXISTS "sale_export_masters_reexport_idx" ON "sale_export_masters"("readyForReexport");
CREATE INDEX IF NOT EXISTS "feedback_imports_provider_committed_idx" ON "feedback_imports"("provider", "committedAt");
CREATE INDEX IF NOT EXISTS "feedback_import_rows_sale_feedback_idx" ON "feedback_import_rows"("saleId", "feedbackAt");
CREATE INDEX IF NOT EXISTS "bank_detail_repairs_sale_status_idx" ON "bank_detail_repairs"("saleId", "status");
CREATE INDEX IF NOT EXISTS "bank_detail_repairs_assignee_status_idx" ON "bank_detail_repairs"("assignedToId", "status");