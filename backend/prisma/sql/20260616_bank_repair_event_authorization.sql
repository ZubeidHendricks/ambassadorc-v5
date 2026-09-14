-- Additive only. Apply after 20260615_bank_repair_qa_gate.sql.
ALTER TABLE "bank_detail_repair_events"
  ADD COLUMN IF NOT EXISTS "authorizationReference" VARCHAR(255);