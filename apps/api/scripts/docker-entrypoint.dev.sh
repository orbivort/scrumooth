#!/bin/sh
set -e

echo "Running Prisma migrations..."
cd apps/api
pnpm exec prisma migrate deploy
cd ../..

echo "Starting development server..."
exec pnpm -w run dev:api
