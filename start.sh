#!/bin/bash
set -e

cd backend

# Prisma client is generated during the build step.
# Database schema changes are applied by the platform Publish flow, never at
# startup. The locked .venv parser is prepared by build.sh.
exec node dist/index.js
