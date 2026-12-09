#!/bin/sh
# Migrations at startup: prisma migrate deploy takes a PostgreSQL advisory lock, so
# replicas that start at the same time wait their turn. A failed migration stops the container.
# The owner credentials (DATABASE_MIGRATE_URL) are only needed here. When DATABASE_BACKUP_URL is set
# (read-only backup role), the server process starts without them.
set -eu
cd /app/server
node scripts/migrate.mjs
if [ -n "${DATABASE_BACKUP_URL:-}" ]; then
  exec env -u DATABASE_MIGRATE_URL "$@"
fi
exec "$@"
