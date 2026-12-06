#!/bin/sh
# Migrations at startup: prisma migrate deploy takes a PostgreSQL advisory lock, so
# replicas that start at the same time wait their turn. A failed migration stops the container.
set -eu
cd /app/server
node scripts/migrate.mjs
exec "$@"
