-- Additive only. Apply to development; production schema changes go through Publish.
CREATE TABLE IF NOT EXISTS qlink_maintenance_runs (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, "salaryMonth" TEXT NOT NULL,
 target TEXT NOT NULL DEFAULT 'QA' CHECK (target IN ('QA','LIVE')),
 status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','sending','completed')),
 "createdBy" INTEGER NOT NULL, "approvedBy" INTEGER, "approvedAt" TIMESTAMP(3),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS qlink_maintenance_items (
 id TEXT PRIMARY KEY, "runId" TEXT NOT NULL REFERENCES qlink_maintenance_runs(id),
 "lineNo" INTEGER NOT NULL, "tranType" TEXT NOT NULL, "emplNo" TEXT NOT NULL, reference TEXT NOT NULL,
 surname TEXT NOT NULL, initials TEXT NOT NULL, "idNo" TEXT NOT NULL, "deductType" TEXT NOT NULL,
 "salaryMonth" TEXT NOT NULL, "currentCents" INTEGER, "newCents" INTEGER, "inflationUpdate" BOOLEAN NOT NULL DEFAULT false,
 key TEXT NOT NULL UNIQUE,
 status TEXT NOT NULL CHECK (status IN ('invalid','ready','sending','accepted','rejected','unknown')),
 "errorCode" TEXT, "errorMessage" TEXT, "qlinkLogId" TEXT, response JSONB,
 "sentAt" TIMESTAMP(3), "resolvedBy" INTEGER, "resolvedNote" TEXT,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE("runId","lineNo")
);
CREATE INDEX IF NOT EXISTS qlink_maintenance_items_run_status ON qlink_maintenance_items("runId",status);
-- One live instruction per deduction, change type and salary month across all runs and targets.
CREATE UNIQUE INDEX IF NOT EXISTS qlink_maintenance_items_one_per_month
 ON qlink_maintenance_items("emplNo",reference,"tranType","salaryMonth") WHERE status NOT IN ('invalid','rejected');
