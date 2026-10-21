#!/bin/sh
# Migrations au démarrage : prisma migrate deploy prend un verrou consultatif PostgreSQL, donc les
# réplicas qui démarrent en même temps attendent leur tour. Échec de migration = le conteneur s'arrête.
set -eu
cd /app/server
node scripts/migrate.mjs
exec "$@"
