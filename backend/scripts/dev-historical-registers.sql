-- Development-database provenance for the historical master-register archive.
-- Replit Publish applies the canonical Prisma schema diff; do not use this as
-- a production migration. This DDL only adds isolated archive tables.

CREATE TABLE IF NOT EXISTS "historical_register_imports" (
  "id" SERIAL PRIMARY KEY,
  "registerType" VARCHAR(40) NOT NULL,
  "contentHash" CHAR(64) NOT NULL UNIQUE,
  "sourceName" VARCHAR(255) NOT NULL,
  "sheetSummary" JSONB NOT NULL,
  "retainedRows" INTEGER NOT NULL,
  "dataRows" INTEGER NOT NULL,
  "warningCount" INTEGER NOT NULL DEFAULT 0,
  "importedBy" INTEGER NOT NULL,
  "committedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "historical_register_imports_registerType_committedAt_idx"
  ON "historical_register_imports" ("registerType", "committedAt");

CREATE TABLE IF NOT EXISTS "historical_register_rows" (
  "id" SERIAL PRIMARY KEY,
  "importId" INTEGER NOT NULL REFERENCES "historical_register_imports"("id") ON DELETE CASCADE,
  "sourceSheet" VARCHAR(255) NOT NULL,
  "sourceSheetState" VARCHAR(20) NOT NULL,
  "sourceRowNumber" INTEGER NOT NULL,
  "rowKind" VARCHAR(20) NOT NULL,
  "rawPayloadCiphertext" TEXT NOT NULL,
  "validationFlags" JSONB,
  "salesAgent" VARCHAR(255),
  "productType" VARCHAR(255),
  "deductionType" VARCHAR(255),
  "persalNetcashRef" VARCHAR(255),
  "persalNumber" VARCHAR(100),
  "title" VARCHAR(100),
  "initials" VARCHAR(100),
  "surname" VARCHAR(255),
  "firstName" VARCHAR(255),
  "idNumber" VARCHAR(100),
  "cellNo" VARCHAR(100),
  "email" VARCHAR(255),
  "inceptionDateText" VARCHAR(100),
  "groupName" VARCHAR(255),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "historical_register_rows_importId_sourceSheet_sourceRowNumber_key"
    UNIQUE ("importId", "sourceSheet", "sourceRowNumber")
);

CREATE INDEX IF NOT EXISTS "historical_register_rows_importId_sourceSheet_sourceRowNumber_idx"
  ON "historical_register_rows" ("importId", "sourceSheet", "sourceRowNumber");
CREATE INDEX IF NOT EXISTS "historical_register_rows_idNumber_idx" ON "historical_register_rows" ("idNumber");
CREATE INDEX IF NOT EXISTS "historical_register_rows_surname_firstName_idx" ON "historical_register_rows" ("surname", "firstName");
CREATE INDEX IF NOT EXISTS "historical_register_rows_persalNumber_idx" ON "historical_register_rows" ("persalNumber");
CREATE INDEX IF NOT EXISTS "historical_register_rows_productType_idx" ON "historical_register_rows" ("productType");