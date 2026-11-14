ALTER TABLE clients ADD COLUMN IF NOT EXISTS is_test BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS clients_test_flag ON clients(is_test);
ALTER TABLE client_document_archives ADD COLUMN IF NOT EXISTS channel TEXT NOT NULL DEFAULT 'whatsapp';
ALTER TABLE client_document_archives ADD COLUMN IF NOT EXISTS "deliveryStatus" TEXT;
ALTER TABLE client_document_archives ADD COLUMN IF NOT EXISTS "deliveryUpdatedAt" TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS client_document_provider_id ON client_document_archives("providerId");
CREATE TABLE IF NOT EXISTS document_email_events (
  id TEXT PRIMARY KEY,
  "providerId" TEXT NOT NULL,
  status TEXT NOT NULL,
  "occurredAt" TIMESTAMPTZ NOT NULL,
  "receivedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS document_email_events_provider ON document_email_events("providerId");
CREATE TABLE IF NOT EXISTS document_email_packs (
  id TEXT PRIMARY KEY,
  "policyId" INTEGER NOT NULL REFERENCES policies(id),
  "deliveryKey" TEXT NOT NULL UNIQUE,
  "requestKey" TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL,
  "providerId" TEXT,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
