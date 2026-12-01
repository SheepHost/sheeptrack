# SheepTrack — architecture & conventions (brief commun à tous les agents)

Spec complète : `docs/cdc.txt` (texte du cahier des charges). Lis **uniquement** les sections utiles via `sed -n 'A,Bp' docs/cdc.txt` :

| Section | Lignes |
|---|---|
| Objectifs, périmètre, priorités M/S/C/W | 1-187 |
| Projets, organisations, SaaS (FR-PRJ, FR-ORG) | 188-343 |
| SDK web & mobile (FR-COL) | 344-435 |
| Consentement (FR-CMP) | 436-539 |
| Replay web (FR-RPW) | 540-624 |
| Replay mobile / Android (FR-RPM, FR-RPF, FR-RPK) | 625-784 |
| Analytics (FR-ANA) | 785-829 |
| Flags & expériences (FR-FLG) | 830-901 |
| Analytics avancé (FR-ADV) | 902-963 |
| Debug (FR-DBG) | 964-997 |
| UI (FR-UI) + Design & motion | 998-1289 |
| NFR | 1290-1425 |
| Sécurité (SEC) | 1426-1520 |
| Architecture, modèle de données, API | 1521-1945 |
| Déploiement, env vars | 1946-2023 |
| Tests d'acceptation | 2024-2140 |
| Questions tranchées (Q1-Q15) | 2359-2380 |

Périmètre demandé : **tout** (M + S + C), sauf W. Flutter/Capacitor/iOS = hors v1 (extensions), Android Kotlin = v1.

## Monorepo (pnpm workspaces, Node 24, pnpm 12)

```
packages/protocol   @sheeptrack/protocol  types d'ingestion + évaluation des flags (RÉFÉRENCE, ne pas modifier sans l'orchestrateur)
                    test-vectors/flags.json : tout SDK/serveur doit reproduire ces résultats à l'identique
packages/sdk-web    @sheeptrack/web       SDK navigateur : core (<11,5 Ko gzip), replay (rrweb, lazy), consent (lazy), flags, erreurs
packages/player     @sheeptrack/player    player sandboxé (iframe) : mode DOM (@rrweb/replay) + mode images (Android)
apps/server         NestJS 11 monolithe : /i/v1 (ingestion), /api/v1 (admin), sert le dashboard + player en statique
apps/dashboard      Angular (dernière version stable, standalone, signals, zoneless si possible)
sdks/android        SDK Kotlin (lib `sheeptrack`) + app `sample`
deploy/             Dockerfile, docker-compose (2 conteneurs : app + postgres ; S3 externe), k6
```

Ajout de dépendances : `pnpm --filter <pkg> add <dep>` (si conflit de lockfile car un autre agent installe en parallèle : attendre quelques secondes et relancer). Licences permissives uniquement (MIT/Apache-2.0/BSD/ISC) — NFR-14.

## Décisions techniques (non négociables)

- **2 conteneurs** : app + PostgreSQL 17. Pas de Redis, Kafka, BullMQ, ClickHouse. Tâches planifiées = `@nestjs/schedule` dans l'app, verrou via `pg_advisory_lock`.
- **Prisma** pour le CRUD, **SQL brut** (`$queryRaw` paramétré) pour l'analytics, derrière une interface `EventStore` (bascule ClickHouse possible).
- **Multi-org dès la v1** : toutes les tables métier ont `organization_id` (ou le déduisent de `project_id`). **RLS PostgreSQL** activée sur les tables événements/sessions/config, contexte posé par requête via `set_config('app.org_id', …, true)` dans une transaction. L'app se connecte avec un rôle **non propriétaire** des tables (sinon la RLS est contournée). `TENANCY_MODE=single|multi`.
- `events` partitionnée par mois (SQL brut dans la migration + création des partitions futures par tâche planifiée) ; rétention = DROP de partition + DELETE pour les projets à rétention plus courte.
- Replay : blobs S3 `o/{org_id}/p/{project_id}/s/{session_id}/{seq}.json.gz` (FR-ORG-04), index `replay_chunks` unique `(session_id, seq)`. Client S3 = `@aws-sdk/client-s3` (RustFS compatible, `forcePathStyle`).
- Mots de passe argon2id (`argon2`), sessions = JWT en cookie httpOnly SameSite=Lax + CSRF double-submit ; TOTP (`otpauth`) ; OIDC (`openid-client`).
- Ingestion : insertion groupée **avant** la réponse 202 (pas de file externe). Rate limit en mémoire par clé, par IP et par org (token bucket) → 429 + `Retry-After`.
- Logs JSON (`pino`/`nestjs-pino`), `/metrics` Prometheus (`prom-client`), `/healthz`, `/readyz`.
- GeoIP : `maxmind` (lecture d'un .mmdb local `GEOIP_DB_PATH`, optionnel) ; IP tronquée/supprimée ensuite (SEC-04). `X-Forwarded-For` seulement si `TRUST_PROXY`.

## Protocole d'ingestion (contrat SDK ↔ serveur)

Types : `packages/protocol/src/index.ts`. Règles de transport :

- Clé publique : champ `api_key` du corps (events, consent) **ou** query `?key=` (obligatoire pour replay, car `sendBeacon` ne pose pas d'en-tête). Séquence replay : en-tête `X-Seq` **ou** query `?seq=`.
- Corps éventuellement gzip : le serveur détecte les octets magiques `1f 8b` (pas besoin de `Content-Encoding`). `Content-Type` peut être `text/plain` (sendBeacon sans preflight CORS).
- Origine : `Origin` doit appartenir à `projects.allowed_origins` (web). Les apps mobiles n'envoient pas d'Origin : accepté si le projet a un `allowed_app_ids` contenant l'en-tête `X-App-Id` (ou si aucune origine n'est configurée en dev).
- Codes : 202, 400, 401/403, 413, 429 (+Retry-After). Les SDK réessaient avec backoff exponentiel sur 429/5xx/réseau, jamais sur les autres 4xx.
- Consentement côté serveur (FR-CMP-08/SEC-18) : un événement `identified: true` exige `consent.categories.personalization`, un chunk replay exige `consent.categories.replay`, vérifiés contre le **dernier** `consent_logs` de `consent.id` (cache mémoire court). Sinon l'événement est rejeté (identifié) ou anonymisé ; le chunk → 403.
- `distinct_id` anonyme : préfixe `anon_`. Sans consentement `analytics`, le SDK n'écrit **aucune donnée de mesure** (seul le choix du visiteur est stocké) : id en mémoire (`sessionStorage` interdit aussi) — mode exempté FR-CMP-04. Avec `exempt_analytics`, cette mesure en mémoire continue avant le choix et après un refus de la bannière (elle n'a pas besoin de consentement ; le serveur ne contrôle pas `analytics`) ; replay, `identify` et tout stockage restent soumis au consentement, et un signal GPC/DNT l'arrête sur le web (Android n'en a pas).
- Flags : `GET /i/v1/flags/definitions?key=&env=` → `{ flags: FlagDefinition[], etag }` (sans les flags `server_only`) ; `POST /i/v1/flags` pour l'évaluation serveur. Événement `$feature_flag_called` (props `flag`, `variant`/`enabled`) à la 1re évaluation d'un flag par session.
- Événements réservés : `$pageview`, `$screen`, `$autocapture`, `$identify`, `$error` (props `message`, `stack`, `type`, `fingerprint?`, `release`), `$feature_flag_called`, `$web_vitals`, `$rageclick`, `$deadclick`, `$errorclick` (clic suivi d'une erreur sous 1 s ; props position + `fingerprint`, `type`), `$network`, `$console`, `$session_end`.

## API d'administration : usage

`GET /api/v1/organizations/:orgId/usage` → `{ period: 'YYYY-MM', usage: {...}, limits: {...}, daily }`. `daily` : `Array<{ day: 'YYYY-MM-DD' (UTC), events, replay_sessions, replay_bytes, flag_evaluations, projects }>`, un élément par jour du 1er du mois à aujourd'hui, jours sans activité à 0 (recalculé depuis les données stockées ; `flag_evaluations` n'est pas stocké par jour, donc 0 ; `projects` = projets créés ce jour-là).

## Conventions de code

- TypeScript strict, ESM. Identifiants en anglais, textes UI en i18n fr + en (FR-UI-04).
- Code minimal, pas d'abstraction spéculative ; commenter seulement le pourquoi.
- Toute logique non triviale a un test (Jest ou `node:test` pour le serveur ; Vitest pour le SDK ; JUnit pour Kotlin).
- **Ne pas faire de `git commit`** : l'orchestrateur commite après revue.
- À la fin, écrire un rapport court (≤ 15 lignes) : ce qui est fait, ce qui reste, commandes pour lancer les tests, risques.

## Design (dashboard, player, bannière)

Thème Neo-Basque Tech (lignes 998-1289 du CDC). Tokens CSS à créer dans `apps/dashboard/src/styles/tokens.css` :
Vert Sommet `#004D40` (primaire clair) / `hsl(162 65% 42%)` (primaire sombre), Rouge Piment `#FC4F47`, fond clair Brume d'Iraty `hsl(210 20% 98%)`, fond sombre Ardoise Roche `hsl(200 18% 16%)`, texte clair `hsl(200 18% 20%)`. Inter (UI) + JetBrains Mono (code/badges), chiffres tabulaires. Icônes Lucide trait 1,5 px. Animations : CSS / Web Animations / View Transitions uniquement, transform+opacity seulement, `prefers-reduced-motion` et `prefers-reduced-transparency` respectés.

## Outils obligatoires pour chaque agent

1. **Au démarrage** : invoquer le skill `ponytail:ponytail` (Skill tool) et l'appliquer tout du long : le plus petit changement complet, pas de code « pour plus tard », un test par logique non triviale.
2. **Pour explorer le code existant** : utiliser le skill `graphify` en mode requête (`graphify query "<question>" --budget 1500`, `graphify explain "<Nœud>"`, `graphify path "A" "B"`) **avant** de lire des fichiers en masse ; lire ensuite seulement les fichiers ciblés. Ne jamais lancer le pipeline complet `/graphify` (coûteux).
3. **À la fin** de ta tâche : `graphify update .` depuis la racine du repo (AST seul, sans LLM) pour que le graphe reflète ton code.

## Node
Angular 22 exige Node ≥ 24.15 (ou ≥ 22.22.3). Si `node -v` donne 24.8, lancer les builds dashboard avec `PATH=/usr/bin:$PATH` (Node 22.23 système).
