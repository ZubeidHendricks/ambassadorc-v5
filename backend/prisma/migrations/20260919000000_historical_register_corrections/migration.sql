CREATE TABLE "historical_register_corrections" (
  "id" SERIAL NOT NULL,
  "sourceRowId" INTEGER NOT NULL,
  "salesAgent" VARCHAR(255),
  "identityType" VARCHAR(20),
  "confirmedStatus" VARCHAR(20),
  "note" TEXT,
  "verifiedBy" INTEGER NOT NULL,
  "verifiedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "historical_register_corrections_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "historical_register_corrections_sourceRowId_fkey"
    FOREIGN KEY ("sourceRowId") REFERENCES "historical_register_rows"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "historical_register_corrections_sourceRowId_key"
  ON "historical_register_corrections"("sourceRowId");
CREATE INDEX "historical_register_corrections_identityType_idx"
  ON "historical_register_corrections"("identityType");
CREATE INDEX "historical_register_corrections_confirmedStatus_idx"
  ON "historical_register_corrections"("confirmedStatus");