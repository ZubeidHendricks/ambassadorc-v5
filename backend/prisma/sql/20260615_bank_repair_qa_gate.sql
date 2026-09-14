-- Additive bank-repair callback and QA gate. Apply after
-- 20260614_export_feedback_workflow.sql; do not use db push.
ALTER TABLE "bank_detail_repairs"
  ADD COLUMN IF NOT EXISTS "callOutcome" VARCHAR(20),
  ADD COLUMN IF NOT EXISTS "callNotes" VARCHAR(1000),
  ADD COLUMN IF NOT EXISTS "nextCallAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "authorizationReference" VARCHAR(255),
  ADD COLUMN IF NOT EXISTS "customerAuthorized" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "submittedById" INTEGER,
  ADD COLUMN IF NOT EXISTS "submittedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "qaReviewedById" INTEGER,
  ADD COLUMN IF NOT EXISTS "qaReviewedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "qaReason" VARCHAR(1000);

ALTER TABLE "secure_bank_details"
  ADD COLUMN IF NOT EXISTS "authorizationReference" VARCHAR(255),
  ADD COLUMN IF NOT EXISTS "customerAuthorized" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS "bank_detail_repairs_call_outcome_idx"
  ON "bank_detail_repairs"("callOutcome");
CREATE INDEX IF NOT EXISTS "bank_detail_repairs_qa_status_idx"
  ON "bank_detail_repairs"("status","qaReviewedById");

-- A pre-gate READY row is not an approval. Narrowly downgrade only rows
-- lacking the new QA review marker, and clear the corresponding master flag.
UPDATE "bank_detail_repairs"
   SET "status"='OPEN',
       "resolvedById"=NULL,
       "resolvedAt"=NULL,
       "submittedById"=NULL,
       "submittedAt"=NULL,
       "qaReviewedById"=NULL,
       "qaReviewedAt"=NULL,
       "qaReason"='Returned during bank-repair QA gate rollout',
       "updatedAt"=CURRENT_TIMESTAMP
 WHERE "status"='READY_FOR_REEXPORT'
   AND ("qaReviewedById" IS NULL OR "qaReviewedAt" IS NULL);

UPDATE "sale_export_masters" m
   SET "readyForReexport"=false,
       "updatedAt"=CURRENT_TIMESTAMP
 WHERE m."readyForReexport"=true
   AND EXISTS (
     SELECT 1
       FROM "bank_detail_repairs" r
      WHERE r."saleId"=m."saleId"
        AND r."status"='OPEN'
        AND (r."qaReviewedById" IS NULL OR r."qaReviewedAt" IS NULL)
   );