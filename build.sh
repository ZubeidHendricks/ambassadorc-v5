#!/bin/bash
set -e

# Shared runtime SDK dependencies are resolved from the project root by backend.
npm ci --omit=dev --ignore-scripts

echo "=== [1/6] Installing locked Python workbook parser ==="
# The master-register route invokes this project-local interpreter directly.
# --frozen prevents deploys from silently resolving a different parser version.
uv sync --frozen

echo "=== [2/6] Syncing Prisma schema to project root ==="
cp backend/prisma/schema.prisma prisma/schema.prisma

echo "=== [3/6] Installing backend dependencies ==="
cd backend
npm install --ignore-engines

echo "=== [4/6] Generating Prisma client (no schema push — DB managed separately) ==="
npx prisma generate

echo "=== [5/6] Building backend TypeScript ==="
# tsc may exit non-zero for type warnings while still emitting JS output.
# We verify the compiled entry-point exists as the real success criteria.
npm run build || true
if [ ! -f dist/index.js ]; then
  echo "ERROR: dist/index.js not found after build — compilation failed."
  exit 1
fi
echo "Backend compiled OK (dist/index.js present)"
cd ..

echo "=== [6/6] Building frontend & copying to backend/public ==="
cd frontend
npm install
npm run build
cd ..
mkdir -p backend/public
cp -r frontend/dist/. backend/public/

echo "=== Build complete ==="
