-- Preserve reversed activation remuneration as auditable ledger history.
CREATE TYPE "ActivationLedgerStatus" AS ENUM ('EARNED', 'REVERSED');

ALTER TABLE "activation_earnings"
  ADD COLUMN "status" "ActivationLedgerStatus" NOT NULL DEFAULT 'EARNED',
  ADD COLUMN "reversedAt" TIMESTAMP(3),
  ADD COLUMN "reversalReason" VARCHAR(500);

ALTER TABLE "activation_monthly_bonuses"
  ADD COLUMN "status" "ActivationLedgerStatus" NOT NULL DEFAULT 'EARNED',
  ADD COLUMN "reversedAt" TIMESTAMP(3),
  ADD COLUMN "reversalReason" VARCHAR(500);

CREATE INDEX "activation_earnings_status_idx" ON "activation_earnings"("status");
CREATE INDEX "activation_monthly_bonuses_status_idx" ON "activation_monthly_bonuses"("status");