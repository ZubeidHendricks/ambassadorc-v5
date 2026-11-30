#!/bin/bash
set -e

echo "=== Post-merge setup ==="

echo "Installing shared dependencies..."
npm install

echo "Installing frontend dependencies..."
cd frontend && npm install --legacy-peer-deps
cd ..

echo "Installing backend dependencies..."
cd backend && npm install
npx prisma generate
# This hook runs only in the development workspace. Never run schema DDL at app startup.
if [ "${NODE_ENV:-}" = "production" ] || [ "${REPLIT_DEPLOYMENT:-}" = "1" ]; then
  echo "Refusing development provider migration in production" >&2
  exit 1
fi
npx prisma db execute --schema prisma/schema.prisma --file prisma/migrations/20261113_provider_infrastructure/migration.sql
npx prisma db execute --schema prisma/schema.prisma --file prisma/migrations/20261114000000_personalised_document_archive/migration.sql
npx prisma db execute --schema prisma/schema.prisma --file prisma/migrations/20261115000000_email_delivery/migration.sql
npx prisma db execute --schema prisma/schema.prisma --file prisma/migrations/20261130000000_qlink_maintenance_runs/migration.sql
npx prisma db execute --schema prisma/schema.prisma --file prisma/migrations/20261130010000_qlink_run_payroll/migration.sql
npx prisma db execute --schema prisma/schema.prisma --file prisma/migrations/20261130020000_qlink_item_target/migration.sql
cd ..

echo "=== Post-merge setup complete ==="
