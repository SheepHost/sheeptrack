<h1><img src="docs/brand/logo.svg" alt="SheepTrack" width="281" height="64"></h1>

Analytics produit, replay de sessions, feature flags et consentement RGPD, auto-hébergés.
Une seule application (NestJS + dashboard Angular) et une base PostgreSQL 17 ; le stockage objet est un S3 externe (RustFS).

## Structure du monorepo

```
packages/protocol   types d'ingestion et évaluation des flags (référence partagée)
packages/sdk-web    SDK navigateur (@sheeptrack/web) : cœur < 10 Ko gzip, replay et consentement chargés à part
packages/player     player de replay, sandboxé dans un iframe
apps/server         API NestJS : ingestion /i/v1, administration /api/v1, sert dashboard, player et SDK
apps/dashboard      interface Angular
sdks/android        SDK Kotlin (module sheeptrack) et application sample
deploy/             Dockerfile, docker-compose Dokploy, scripts de charge k6
docs/               cahier des charges (cdc.txt), architecture, installation, modèles RGPD
```

## Démarrage en développement

Prérequis : Node 24.15 ou plus récent, Docker, pnpm 12 (via corepack).

```bash
corepack enable && pnpm install
cp apps/server/.env.example apps/server/.env
pnpm --filter @sheeptrack/server db:up      # PostgreSQL 17 + RustFS, bucket, migrations
pnpm -r build
pnpm --filter @sheeptrack/server start      # http://localhost:3000
```

## Tests

- `pnpm -r test` : tests unitaires de chaque package.
- `pnpm --filter @sheeptrack/server test:e2e` : e2e serveur (nécessite `db:up`).
- `cd sdks/android && ./gradlew :sheeptrack:test` : tests JUnit du SDK Android (JDK 17).
- Charge : `k6 run -e BASE_URL=... -e API_KEY=... deploy/k6/ingest.js` (NFR-03) et `deploy/k6/two-orgs.js` (NFR-19).

## Documentation

- [Installation sur Dokploy](docs/install.md) : mise en production en moins de 15 minutes.
- [Cahier des charges](docs/cdc.txt) et [architecture](docs/ARCHITECTURE.md).
- Modèles RGPD (à faire valider juridiquement) : [docs/privacy/](docs/privacy/).
- [Identité visuelle](docs/brand/BRAND.md) : logo, grille, couleurs et usages.

## Licence

Les dépendances sont vérifiées en CI pour rester permissives (MIT, Apache-2.0, BSD, ISC).
