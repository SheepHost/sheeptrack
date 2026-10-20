import { defineConfig } from 'prisma/config';

try { process.loadEnvFile(); } catch { /* no .env: rely on the environment */ }

// Migrations run as the table owner; the app itself connects with DATABASE_URL (non-owner role, RLS enforced).
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: process.env.DATABASE_MIGRATE_URL ?? '' },
});
