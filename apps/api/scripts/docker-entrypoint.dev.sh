#!/bin/sh
set -e

echo "Running Prisma migrations..."
cd apps/api
./node_modules/.bin/prisma migrate deploy
cd ../..

echo "Building shared package..."
pnpm --filter=@scrumooth/shared run build

echo "Starting shared watcher and development server..."
exec /app/node_modules/.bin/concurrently --kill-others-on-fail \
  --names shared,api \
  "pnpm --filter=@scrumooth/shared run dev" \
  "pnpm --filter=@scrumooth/api run dev"
