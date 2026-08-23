-- Additive referral-only ambassador remuneration migration.
-- Historical AmbassadorPayment and Commission rows are not changed.
ALTER TYPE "AmbassadorPaymentType" ADD VALUE IF NOT EXISTS 'ACTIVATION_LEDGER';

ALTER TABLE "leads" ADD COLUMN "referralId" INTEGER;
ALTER TABLE "sales" ADD COLUMN "leadId" INTEGER;
ALTER TABLE "sales" ADD COLUMN "referralId" INTEGER;
ALTER TABLE "sales" ADD COLUMN "attributedAmbassadorId" INTEGER;
ALTER TABLE "ambassador_payments" ADD COLUMN "activationPeriodMonth" TIMESTAMP(3);
ALTER TABLE "policies" ADD COLUMN "saleId" INTEGER;

CREATE UNIQUE INDEX "leads_referralId_key" ON "leads"("referralId");
CREATE INDEX "sales_leadId_idx" ON "sales"("leadId");
CREATE INDEX "sales_referralId_idx" ON "sales"("referralId");
CREATE INDEX "sales_attributedAmbassadorId_status_idx" ON "sales"("attributedAmbassadorId", "status");
CREATE UNIQUE INDEX "ambassador_payments_ambassadorId_activationPeriodMonth_key"
  ON "ambassador_payments"("ambassadorId", "activationPeriodMonth");
CREATE UNIQUE INDEX "policies_saleId_key" ON "policies"("saleId");

ALTER TABLE "leads" ADD CONSTRAINT "leads_referralId_fkey"
  FOREIGN KEY ("referralId") REFERENCES "referrals"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "sales" ADD CONSTRAINT "sales_leadId_fkey"
  FOREIGN KEY ("leadId") REFERENCES "leads"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "sales" ADD CONSTRAINT "sales_referralId_fkey"
  FOREIGN KEY ("referralId") REFERENCES "referrals"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "sales" ADD CONSTRAINT "sales_attributedAmbassadorId_fkey"
  FOREIGN KEY ("attributedAmbassadorId") REFERENCES "ambassadors"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "policies" ADD CONSTRAINT "policies_saleId_fkey"
  FOREIGN KEY ("saleId") REFERENCES "sales"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "fnb_recipient_profiles" (
  "id" SERIAL NOT NULL,
  "ambassadorId" INTEGER NOT NULL,
  "payWalletName" VARCHAR(100),
  "title" VARCHAR(20),
  "initials" VARCHAR(20),
  "middleNames" VARCHAR(200),
  "idType" VARCHAR(50),
  "idNumber" VARCHAR(50),
  "countryOfIssue" VARCHAR(100),
  "nationality" VARCHAR(100),
  "dateOfBirth" TIMESTAMP(3),
  "homeTelephoneCode" VARCHAR(10),
  "homeTelephoneNumber" VARCHAR(30),
  "careOfBuilding" VARCHAR(200),
  "streetAddress" VARCHAR(255),
  "suburb" VARCHAR(100),
  "areaCode" VARCHAR(20),
  "country" VARCHAR(100),
  "ethnicGroup" VARCHAR(50),
  "gender" VARCHAR(30),
  "documentationStatus" VARCHAR(50),
  "accessViaCellphone" VARCHAR(10),
  "accessViaCardAndPin" VARCHAR(10),
  "residencyStatus" VARCHAR(50),
  "permitStartDate" TIMESTAMP(3),
  "permitEndDate" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "fnb_recipient_profiles_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "fnb_recipient_profiles_ambassadorId_key" ON "fnb_recipient_profiles"("ambassadorId");
ALTER TABLE "fnb_recipient_profiles" ADD CONSTRAINT "fnb_recipient_profiles_ambassadorId_fkey"
  FOREIGN KEY ("ambassadorId") REFERENCES "ambassadors"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "activation_earnings" (
  "id" SERIAL NOT NULL,
  "saleId" INTEGER NOT NULL,
  "referralId" INTEGER NOT NULL,
  "leadId" INTEGER,
  "ambassadorId" INTEGER NOT NULL,
  "amount" DECIMAL(10,2) NOT NULL DEFAULT 100,
  "dataFee" DECIMAL(10,2) NOT NULL DEFAULT 5,
  "activatedAt" TIMESTAMP(3) NOT NULL,
  "periodMonth" TIMESTAMP(3) NOT NULL,
  "paymentId" INTEGER,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "activation_earnings_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "activation_earnings_saleId_key" ON "activation_earnings"("saleId");
CREATE INDEX "activation_earnings_ambassadorId_periodMonth_idx" ON "activation_earnings"("ambassadorId", "periodMonth");
CREATE INDEX "activation_earnings_paymentId_idx" ON "activation_earnings"("paymentId");
ALTER TABLE "activation_earnings" ADD CONSTRAINT "activation_earnings_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "sales"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "activation_earnings" ADD CONSTRAINT "activation_earnings_referralId_fkey" FOREIGN KEY ("referralId") REFERENCES "referrals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "activation_earnings" ADD CONSTRAINT "activation_earnings_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "leads"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "activation_earnings" ADD CONSTRAINT "activation_earnings_ambassadorId_fkey" FOREIGN KEY ("ambassadorId") REFERENCES "ambassadors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "activation_earnings" ADD CONSTRAINT "activation_earnings_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "ambassador_payments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "activation_monthly_bonuses" (
  "id" SERIAL NOT NULL,
  "ambassadorId" INTEGER NOT NULL,
  "periodMonth" TIMESTAMP(3) NOT NULL,
  "amount" DECIMAL(10,2) NOT NULL DEFAULT 1000,
  "paymentId" INTEGER,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "activation_monthly_bonuses_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "activation_monthly_bonuses_ambassadorId_periodMonth_key" ON "activation_monthly_bonuses"("ambassadorId", "periodMonth");
CREATE INDEX "activation_monthly_bonuses_paymentId_idx" ON "activation_monthly_bonuses"("paymentId");
ALTER TABLE "activation_monthly_bonuses" ADD CONSTRAINT "activation_monthly_bonuses_ambassadorId_fkey" FOREIGN KEY ("ambassadorId") REFERENCES "ambassadors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "activation_monthly_bonuses" ADD CONSTRAINT "activation_monthly_bonuses_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "ambassador_payments"("id") ON DELETE SET NULL ON UPDATE CASCADE;