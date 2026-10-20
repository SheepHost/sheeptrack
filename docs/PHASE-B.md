# Phase B — règles communes aux agents serveur

Lis d'abord `docs/ARCHITECTURE.md` (ponytail, graphify, pas de commit) puis ce fichier.

## Où tu travailles
- Tu es dans un **worktree git isolé** : ton répertoire courant est une copie du repo sur ta propre branche. Travaille uniquement dedans. Fais `pnpm install` à la racine du worktree au démarrage.
- Copie l'env de dev : `cp /home/rpinsolle/git/SheepTrack/apps/server/.env apps/server/.env` (base Postgres :5433 et S3 déjà lancés par docker, partagés avec les autres agents — ne fais jamais `db:down`, `prisma migrate reset` ni `prisma migrate dev`).
- Commandes (depuis `apps/server`) : `pnpm db:migrate`, `pnpm test`, `pnpm test:e2e`, `pnpm db:generate`. Harness e2e : `src/e2e/harness.ts` (crée des orgs aléatoires, donc les runs parallèles ne se gênent pas).

## Code serveur existant (à réutiliser, pas à réécrire)
- Accès aux données d'une org : `prisma.tenant(tx => …)` (pose `app.org_id`, RLS). Paramètres de route `:projectId` / `:orgId` vérifiés par les guards existants. Audit : `AuditService.log()` (`src/core`). Utilise `graphify query` pour trouver guards, décorateurs, services S3, caches de config.
- Les modules stubs sont déjà enregistrés dans `AppModule` : **ne modifie pas `app.module.ts`** ; remplis seulement les dossiers qui te sont attribués (tu peux y ajouter des fichiers, providers, controllers). Si tu as besoin d'un service d'un autre module, exporte-le depuis son module sans changer sa logique.
- Les sessions sont clées par `(project_id, id)` : routes de lecture replay sous `/api/v1/projects/:projectId/sessions/:id/...`.

## Schéma
- `prisma/schema.prisma` : modifications **ciblées** seulement (Edit), jamais de réécriture. Toute modification = une migration SQL écrite à la main dans `prisma/migrations/<préfixe>_<nom>/migration.sql`, appliquée par `pnpm db:migrate`. Préfixe imposé par agent (voir ta mission). RLS obligatoire sur toute nouvelle table portant des données d'org.

## Qualité
- Tout endpoint de lecture doit être couvert par le test de fuite existant (il introspecte les routes : vérifie qu'il passe toujours).
- Un test par calcul non trivial ; SQL d'analyse paramétré (`$queryRaw` / `Prisma.sql`), jamais de concaténation de valeurs utilisateur.
- Documente chaque endpoint dans Swagger (DTO + `@ApiTags`) : le dashboard génère son client depuis `/api/docs-json`.
- Fin : `pnpm build && pnpm test && pnpm test:e2e` verts, `graphify update .`, puis rapport ≤ 15 lignes : endpoints (méthode + chemin + forme de réponse en une ligne), écarts, risques.
