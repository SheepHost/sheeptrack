<h1><img src="docs/brand/logo.svg" alt="SheepTrack" width="280" height="64"></h1>

Analytics produit, replay de sessions, feature flags et consentement RGPD, auto-hébergés.
Une seule application (NestJS + dashboard Angular) et une base PostgreSQL 17 ; le stockage objet est un S3 externe (RustFS).

## Structure du monorepo

```
packages/protocol   types d'ingestion et évaluation des flags (référence partagée)
packages/sdk-web    SDK navigateur (@sheeptrack/web) : cœur < 11,5 Ko gzip, replay et consentement chargés à part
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

Essai rapide sans Node : `docker compose up --build` (stack complète, http://localhost:3000). Le port n'écoute que sur `127.0.0.1` et les secrets sont des valeurs de dev : pour la production, voir [docs/install.md](docs/install.md).

Données de démo (facultatif) : ajoutez `http://localhost:3000` aux origines autorisées d'un projet, puis
`node apps/server/scripts/seed-demo.mjs --key pk_xxx` (sessions, entonnoir, erreurs, visiteurs récurrents sur 14 jours).

## Premiers pas dans l'application

1. **Créer un compte** sur `/login`. À la première connexion, l'écran **Bienvenue** demande le nom du projet et l'adresse du site : elle devient l'origine autorisée (seul ce site peut envoyer des événements).
2. **Installer** : Paramètres > Installation guide en trois étapes (autoriser le site, copier le snippet de votre stack ou le prompt pour un agent IA, vérifier). L'étape 3 se coche dès le premier événement reçu.
3. **Explorer** : les suggestions « Et maintenant ? » mènent à l'aperçu, aux événements métier, aux entonnoirs, à l'équipe et au consentement. Chaque vue a son lien « ? » et ses états vides renvoient au guide correspondant (`/help`, 27 guides fr/en).

Pour un agent de code : `GET /llms.txt` (guide d'intégration) et `GET /i/v1/doctor?key=pk_…&origin=…` (diagnostic avec la correction de chaque problème).
Pour un script ou un serveur : API REST `/api/v1` avec une clé privée `sk_…` (portées par domaine, limite de débit par clé), spécification OpenAPI sur `/api/v1/openapi.json`, interface sur `/api/docs`.
Pour un assistant IA (Claude, Cursor…) : serveur MCP `POST /mcp` avec la même clé, à activer dans Paramètres > Agents IA (MCP).

## Tests

- `pnpm -r test` : tests unitaires de chaque package.
- `pnpm --filter @sheeptrack/server test:e2e` : e2e serveur (nécessite `db:up`).
- `cd sdks/android && ./gradlew :sheeptrack:test` : tests JUnit du SDK Android (JDK 17).
- Charge : `k6 run -e BASE_URL=... -e API_KEY=... deploy/k6/ingest.js` (NFR-03) et `deploy/k6/two-orgs.js` (NFR-19).

## Documentation

- [Installation sur Dokploy](docs/install.md) : mise en production en moins de 15 minutes.
- [API et MCP](docs/api.md) : authentification, portées, débit, pagination, OpenAPI, politique de compatibilité, outils MCP.
- [Exploitation](docs/ops.md) : tâches planifiées, sauvegardes, métriques, facturation Stripe (mode SaaS).
- Guides utilisateur : dans l'application, `/help` (sources dans `apps/dashboard/src/app/features/help/content/`).
- [Cahier des charges](docs/cdc.txt) et [architecture](docs/ARCHITECTURE.md).
- Modèles RGPD (à faire valider juridiquement) : [docs/privacy/](docs/privacy/).
- [Identité visuelle](docs/brand/BRAND.md) : logo, grille, couleurs et usages.

## Licence

Serveur, tableau de bord et lecteur : GNU AGPL v3 (`LICENSE`). SDK web, SDK Android, CLI et protocole : MIT. Dossier `ee/` : licence commerciale. Détail, marque et contributions : [LICENSING.md](LICENSING.md).

Les dépendances sont vérifiées en CI pour rester permissives (MIT, Apache-2.0, BSD, ISC).
