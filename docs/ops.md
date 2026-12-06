# Exploitation

## Tâches planifiées (dans l'app, verrou `pg_advisory_lock`)

| Heure (serveur) | Tâche | Rôle |
|---|---|---|
| 02:30 | `retention` | partitions à +3 mois, DROP des partitions hors rétention max, DELETE par projet, purge des chunks replay (S3 puis lignes), purge `consent_logs`, suppression des organisations dont le délai de grâce est écoulé |
| 03:00 | `reconcile` | blobs S3 sans ligne / lignes sans blob (objets de moins de 24 h ignorés) |
| 03:45 | `metering` | compare `org_usage` aux données stockées ; écart > 1 % = warning + métriques `sheeptrack_usage_drift_ratio_max`, `sheeptrack_usage_drift_organizations` |
| 04:15 | `backup` | `pg_dump` (format custom, compressé) vers `s3://<bucket>/backups/`, 14 jours de rétention |

Plusieurs réplicas : un seul exécute chaque tâche (verrou session PostgreSQL).

## Variables d'environnement ajoutées

`DATABASE_MIGRATE_URL` (aussi utilisée par la sauvegarde : le rôle applicatif est soumis à la RLS et ne verrait rien), `METRICS_TOKEN`,
`OPERATOR_EMAILS` (liste séparée par des virgules, e-mail vérifié exigé), `REQUIRE_EMAIL_VERIFICATION` (défaut `true` en mode multi ;
ne pas passer à `false` en production multi), `SIGNUP_RATE_PER_HOUR` (défaut 5 par IP), `ORG_DELETION_GRACE_DAYS` (défaut 14),
`DEFAULT_PLAN`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` (voir Facturation), `ANTHROPIC_API_KEY` ou `CLAUDE_CODE_OAUTH_TOKEN`,
`REPLAY_AI_MODEL`, `REPLAY_AI_EFFORT`, `REPLAY_AI_RATE_PER_HOUR`, `REPLAY_AI_TIMEOUT_MS` (voir Résumés IA des sessions).
L'image doit contenir le client `pg_dump` (même version majeure que PostgreSQL).

## Heatmaps par appareil (migration `heatmap_device`)

Les agrégats de heatmap (`heatmap_aggregates`) ont une colonne `device` (`desktop` ou `mobile`) : un téléphone et un ordinateur n'affichent pas
une URL de la même façon, leurs clics ne partagent pas la même grille. Est `mobile` tout événement d'une application native
(`platform` = `android` ou `ios`) ou dont la largeur de fenêtre (`viewport_w`, à défaut `doc_w` pour un ancien SDK) est inférieure à 768 px.

- La migration ajoute la colonne (valeur par défaut constante, sans réécriture) puis reconstruit la clé primaire : verrou exclusif sur
  `heatmap_aggregates` seule, le temps de la reconstruction (table d'agrégats, au plus 5 000 cases par page et par jour). `events`, `sessions` et
  l'ingestion ne sont pas touchés.
- Les lignes existantes, qui mélangent les deux types d'appareil, sont rangées sous `desktop`. La tâche de 02:30 recalcule la veille et l'avant-veille
  avec la séparation ; pour les jours plus anciens (dans la limite de la rétention des événements du projet), recalculer jour par jour :
  `POST /api/v1/projects/:id/heatmaps/aggregate` avec `{"day": "YYYY-MM-DD"}` (rôle admin ; idempotent : le jour est supprimé puis reconstruit
  dans une seule transaction). Ne pas recalculer un jour dont les événements ont été purgés (au-delà de la rétention) : le recalcul supprime les lignes du jour puis n'en réinsère aucune, et l'ancienne heatmap de ce jour est perdue. Ces jours gardent leurs lignes `desktop` mélangées.
- `GET .../heatmaps/clicks|scroll|snapshot` acceptent `device=desktop|mobile`. Sans ce paramètre, les appareils sont additionnés (comportement
  d'avant) ; la réponse de `clicks` donne aussi `devices` (clics par appareil).

## Résumés IA des sessions (Claude Agent SDK)

Une organisation peut enregistrer sa propre clé API Anthropic dans *Organisation > IA* (admins ; vérifiée auprès d'Anthropic avant l'enregistrement, chiffrée avec `ENCRYPTION_KEY`, jamais renvoyée par l'API, actions `organization.ai_key.set`/`remove` dans l'audit) : elle passe avant la clé de l'instance. Sans clé d'organisation, désactivés tant que ni `ANTHROPIC_API_KEY` ni `CLAUDE_CODE_OAUTH_TOKEN` n'est défini : `GET`/`POST /api/v1/projects/:id/sessions/:sid/ai-summary`
répondent `{ "status": "not_configured" }` et aucun processus n'est lancé. La clé API l'emporte si les deux sont renseignées.
Sur une instance partagée, utiliser `ANTHROPIC_API_KEY` : `CLAUDE_CODE_OAUTH_TOKEN` (abonnement Claude) est réservé à une instance dont les
utilisateurs sont le titulaire de l'abonnement, les conditions d'Anthropic interdisent de servir d'autres personnes avec.

- **Ce qui part vers le modèle** : une chronologie texte de quelques ko construite à partir des événements de la session (pages, clics avec
  sélecteur, champs touchés sans leur valeur, erreurs, requêtes en échec, clics de rage/morts/en erreur, `console.warn`/`error`, inactivités).
  Jamais la vidéo, ni `distinct_id`, ni e-mail, ni valeur saisie, ni paramètre d'URL, ni propriété d'événement personnalisé
  (`apps/server/src/core/timeline.ts`). Tout passe par des listes blanches : un segment de chemin n'est gardé que s'il
  figure dans une liste de mots de route courants (`/alice/settings` devient `/:param/settings`), et seules les URL http(s) ou relatives
  passent (`mailto:`, `tel:`, `data:` deviennent `(url)`) ; un sélecteur est réduit à ses balises et aux attributs `role`, `type` et
  `data-pt-*`, avec une valeur seulement pour les `type`/`role` connus ; une erreur ou un message de console ne transmet que son type
  (`TypeError`), son niveau et une catégorie fixe (« network failure », « not a function »…), jamais ses mots. Le texte rendu par le modèle repasse
  par le même filtre de formes identifiantes (e-mails, identifiants, jetons, IP, longs nombres) avant d'être stocké et renvoyé par MCP. C'est ce qui rend un résumé bon marché (environ 1 à 3 k jetons en entrée).
- **Exécution** : le serveur lance Claude Code via l'Agent SDK (binaire natif embarqué dans l'image, paquet `…-linux-x64-musl` ou
  `…-linux-arm64-musl`, bibliothèques `libgcc`/`libstdc++`). Aucun outil (`tools: []`, `allowedTools: []`, demandes d'outil refusées), un tour,
  aucun réglage, MCP ni `CLAUDE.md` lu sur le disque, pas de session conservée, environnement du sous-processus réduit à la clé : la base, S3
  et les secrets du serveur n'y sont pas transmis. Fichiers temporaires dans `$TMPDIR/sheeptrack-claude`.
- **Coût et débit** : `REPLAY_AI_RATE_PER_HOUR` résumés par projet et par heure (défaut 20, 429 avec `Retry-After` au-delà), effort
  `REPLAY_AI_EFFORT` (défaut `low`), délai maximal `REPLAY_AI_TIMEOUT_MS` (défaut 90 s, 503 ensuite). Chaque résumé journalise ses jetons et son
  coût ; ils sont aussi stockés dans `replay_ai_summaries` (`input_tokens`, `output_tokens`, `cost_usd`).
- **Stockage** : table `replay_ai_summaries` (RLS par organisation), une ligne par session, remplacée à la régénération et supprimée avec la
  session (clé étrangère en cascade : suppression, effacement RGPD, rétention).
- **MCP** : outil `summarize_session`, absent de la liste par défaut ; un admin le coche dans Paramètres > Agents IA (MCP).
- **Licence** : `@anthropic-ai/claude-agent-sdk` n'est pas sous licence libre (conditions commerciales d'Anthropic, `pnpm licenses`
  le rapporte « Unknown »). Il n'est plus une dépendance du serveur AGPL : seul `ee/server` (module `ai_replay`, licence commerciale) le
  tire, et l'image publiée sans `ee/` ne l'embarque pas. Le code des résumés est dans `ee/server/src/replay-ai/` ; la chronologie
  anonymisée (`apps/server/src/core/timeline.ts`) reste dans le cœur parce que le filtre MCP en dépend.

## Facturation (Stripe, mode multi)

Désactivée tant que `STRIPE_SECRET_KEY` n'est pas défini ; une instance auto-hébergée n'en a pas besoin.

1. **Plan gratuit** : créer un plan sans prix Stripe (par exemple `Free`, `{"events_per_month": 100000, "replay_sessions_per_month": 500, "projects": 2}`)
   et le désigner par `DEFAULT_PLAN=Free`. Les nouvelles organisations le reçoivent, et celles dont l'abonnement prend fin y reviennent.
   Les organisations existantes sans plan gardent les limites par défaut : leur attribuer un plan depuis l'API opérateur.
2. **Plans payants** : dans Stripe, créer un produit et un prix récurrent mensuel par plan, puis renseigner `stripePriceId` (`price_…`)
   et `monthlyPriceCents` (affichage seulement) sur le plan via `PATCH /api/v1/operator/plans/:id`. Seuls les plans avec un prix Stripe
   sont proposés en libre-service (`GET /api/v1/billing/plans`, public).
3. **Webhook** : endpoint `https://<domaine>/api/v1/billing/webhook`, événements `checkout.session.completed` et
   `customer.subscription.created|updated|deleted`. Copier le secret de signature dans `STRIPE_WEBHOOK_SECRET`.
4. **Portail client** : activer le Customer Portal dans Stripe (moyen de paiement, factures, résiliation et, si voulu, changement de plan
   entre les prix ci-dessus). Une organisation abonnée ne repasse pas par Checkout : les changements se font dans le portail.

Comportement : seul le propriétaire de l'organisation s'abonne ou ouvre le portail (ni clé d'API ni session support). À chaque événement
le serveur relit l'abonnement chez Stripe, ce qui rend les événements rejoués ou désordonnés sans effet. Statuts `active`, `trialing`
et `past_due` : le plan du prix s'applique. Les autres statuts (`canceled`, `unpaid`, …) appliquent `DEFAULT_PLAN`. Chaque changement
est inscrit dans le journal d'audit (`billing.*`). Version d'API Stripe épinglée : `2025-06-30.basil`.

### Offre hébergée : deux plans, Premium et Entreprise

Modèle : auto-hébergé 100 % gratuit sans limite (`TENANCY_MODE` ≠ `multi` : jamais de quota, de plafond de projets ni de sièges ; les
modules `ee/` dépendent de la licence). Hébergé (`multi` + Stripe) : trois niveaux.

| | Gratuit | Premium | Entreprise |
|---|---|---|---|
| Projets | 1 | illimités | illimités |
| Modules | aucun | `ai_replay`, `extended_replay`, `s3_export` | Premium + `sso`, `audit_log_advanced` |
| Quotas par mois | 50 000 événements, 100 replays, 500 Mo | 1 000 000 événements, 2 000 replays, 20 Go | 5 000 000 événements, 10 000 replays, 100 Go |
| Facturation | – | un abonnement, quantité 1 | par siège, quantité = sièges, **minimum 3** |

Les quotas (colonne par plan) sont dans la table `billing_settings` et se règlent sans redéploiement (voir 3). Une organisation a **un seul
abonnement Stripe** à une seule ligne (le prix du plan). Sans Stripe (multi sans `STRIPE_SECRET_KEY`), seuls les plans attribués par
l'opérateur s'appliquent, comme avant. Le plan se déduit du prix de l'abonnement, jamais d'une saisie.

**Siège = membre de l'organisation.** Le minimum de 3 sièges est imposé par le serveur (400 à la création du paiement et à chaque
changement), pas par le prix Stripe. Le serveur refuse aussi de passer sous le nombre de membres actuel (409). Quand une organisation
Entreprise a déjà autant de membres **et d'invitations en attente** que de sièges payés, l'invitation, son acceptation et la première
connexion SSO d'un nouveau membre répondent **402** `{ error: "seats_exhausted", seats }` avec un message clair, tant que les sièges ne
sont pas augmentés (page Plan, ou `PATCH …/billing/subscription`). Un membre déjà présent n'est jamais retiré. Premium, gratuit et un
abonnement d'avant les deux plans (sans plafond de sièges) n'ont pas de limite de membres.

1. **Prix Stripe** : un prix récurrent **mensuel à tarif fixe** par plan et par devise. Une devise = un prix distinct ; la devise et le
   montant sont lus chez Stripe, jamais saisis ici. Les prix annuels, à paliers ou archivés ne sont pas vendus (journalisé). Entreprise
   est un prix **par unité** (le siège), la quantité est fixée par le serveur.
2. **Enregistrer les prix** : `POST /api/v1/operator/billing/prices` `{ "productKey": "premium" | "enterprise", "stripePriceId": "price_…" }`
   (relu chez Stripe aussitôt, puis toutes les heures ; `DELETE /operator/billing/prices/:id` pour retirer). `GET /operator/billing` liste
   tout. `PATCH /operator/billing/products/:key` change nom, description ou `active` d'un produit. Les produits `project` et les clés de
   module des anciens abonnements restent en base (inactifs, non vendus) : ils servent seulement à reconnaître ces abonnements.

   Pour le compte de test sheephost.fr (Stripe en mode test), relier les deux prix créés ainsi, avec le jeton d'un opérateur :

   ```bash
   curl -X POST "$URL/api/v1/operator/billing/prices" -H "Content-Type: application/json" \
     -d '{ "productKey": "premium", "stripePriceId": "price_1Ujfg604JXIsNPsxtClKfMsr" }'      # Premium, 19,99 EUR HT / mois
   curl -X POST "$URL/api/v1/operator/billing/prices" -H "Content-Type: application/json" \
     -d '{ "productKey": "enterprise", "stripePriceId": "price_1Ujfg604JXIsNPsxIkRsOH2i" }'   # Entreprise, 14,99 EUR HT / siège / mois
   ```

   (ajouter vos en-têtes d'authentification d'opérateur ; produits Stripe : `prod_VlC4qAfzzLRS32` et `prod_VlC4TcYugqRMhW`). La réponse
   donne `currency` et `unitAmount` lus chez Stripe : si `currency` vaut `null`, le prix est introuvable chez Stripe (mauvaise clé ou mode).
   Pour vendre dans une autre devise, créer un autre prix du même produit et l'enregistrer de la même façon.
3. **Allocations** : `PATCH /api/v1/operator/billing/settings` `{ freeLimits, premiumLimits, enterpriseLimits, defaultCurrency }`,
   stockées en base (`billing_settings`, effet immédiat sur la page de tarifs, sous 30 s sur l'ingestion). Défauts à la migration :
   voir le tableau ci-dessus (stockage replay : 500 Mo, 20 Go, 100 Go). Les quotas sont ceux de l'organisation entière. Une clé
   absente = illimité. Le champ `projectLimits` n'existe plus.
4. **Ne pas définir `DEFAULT_PLAN` avec des limites** : un plan qui fixe `events_per_month`, `projects`… l'emporte sur le calcul (utile pour
   un accord particulier, à attribuer par `PATCH /operator/organizations/:id`). Un plan sans limite reste neutre.
5. **Webhook** : mêmes événements qu'ci-dessus. L'abonnement est relu chez Stripe sous un verrou par organisation, puis sa ligne est
   classée : prix `premium` → Premium, prix `enterprise` → Entreprise (quantité = sièges), prix d'un ancien plan (opérateur) → ce plan,
   ancienne ligne « projet » ou « module » → voir la migration, prix inconnu → rien accordé et erreur journalisée.

**Administration (opérateur)** : le tableau de bord a une section « Administration » (`/admin`) pour les adresses de `OPERATOR_EMAILS`
dont l'e-mail est vérifié (le serveur le dit par `isOperator` dans `GET /me` ; pas pendant une session de support). Elle s'appuie sur
`GET /api/v1/operator/overview` (organisations, plans, abonnements, revenu mensuel estimé, usage du mois),
`GET /operator/organizations` (liste paginée : `q`, `sort`, `dir`, `page`, `pageSize` ≤ 100, `status`, `planId`, `billingStatus`),
`GET /operator/organizations/:id` (fiche), `POST` et `DELETE /operator/organizations/:id/deletion` (programmer ou annuler la suppression),
`GET /operator/billing/status` (clés Stripe présentes, mode test ou réel, prix lus) et `GET /operator/audit` (journal de l'opérateur).
Chaque modification (plans, facturation, organisations, accès support) est écrite dans `operator_audit_log` (ajout seul, hors isolation
par organisation) ; celles qui touchent une organisation sont aussi dans son propre journal. Le revenu affiché est une **estimation** :
abonnements `active` × prix du catalogue ou du plan, sans taxes, remises ni sièges. Les limites propres à une organisation n'existent
pas : pour un accord particulier, créer un plan dédié. Une organisation suspendue refuse l'ingestion d'événements (ses membres se
connectent toujours).

API (consommée par le tableau de bord et la page de tarifs) :
- `GET /api/v1/billing/catalog` (public) : `{ enabled, defaultCurrency, currencies, plans: [{ key: "free" | "premium" | "enterprise", name,
  prices: { <devise>: { unitAmount, interval: "month", perSeat?, minSeats? } }, limits, modules: string[], projects: number | null }] }`.
  `prices` est vide sans Stripe ou sans prix dans la devise. Les anciens champs `free`, `project` et `modules` du catalogue **n'existent
  plus** (aucune transition : ils décrivaient les projets payants, qui n'existent plus) ; la page de tarifs doit lire `plans`.
- `GET /organizations/:id/billing` : `billingPlan`, `seats` (null = sans plafond), `members`, `invitations`, `minSeats`, `modules`,
  `currency`, `usage`, `limits`, `pendingChange: { plan, seats, effectiveAt } | null`. Les champs `paidProjects` n'existent plus.
- `POST …/billing/checkout` et `PATCH …/billing/subscription` avec `{ plan: "premium" | "enterprise", currency?, seats? }` → `{ url }`.
  `seats` ne sert qu'à Entreprise (défaut : les membres actuels, au moins 3). Le corps `{ planId }` de l'ancien checkout (plans de
  l'opérateur) reste accepté. Le portail Stripe sert à la carte, aux factures et à la résiliation.

Changements en cours de mois : une hausse (Premium vers Entreprise, plus de sièges) est facturée tout de suite au prorata
(`always_invoice`) et accordée aussitôt. Une baisse (Entreprise vers Premium, moins de sièges) n'est ni remboursée ni créditée
(`proration_behavior: none`) : Stripe facture le nouveau tarif à l'échéance, et l'organisation garde ses droits payés (plan, sièges,
modules, quotas) jusqu'à `currentPeriodEnd` (`pendingChange` les annonce). Aucun projet ni membre n'est supprimé : au-delà du plafond
on ne peut simplement plus en créer. Une résiliation à l'échéance (portail Stripe) garde tous les droits jusqu'à la fin ; la page Plan
propose de la reprendre (`PATCH` avec le plan actuel). Un client Stripe est lié à une seule devise : elle est conservée après résiliation
(409 si on en demande une autre). Annulation d'organisation : l'abonnement est résilié chez Stripe avant la purge, quel que soit son contenu.

**Migration des organisations existantes** (migration `20261207000000_two_plans`, sans intervention) : une organisation dont
l'abonnement est payant (`active`, `trialing`, `past_due`) et qui a des projets payants ou des modules devient **Premium**, ou
**Entreprise** si elle a `sso` ou `audit_log_advanced`, **sans plafond de sièges**. Rien ne change chez Stripe : elle garde ses
lignes et sa facture, et les anciens prix restent reconnus par le webhook. Elle passe aux nouveaux tarifs en choisissant un plan sur la
page Plan, qui remplace alors ses anciennes lignes par celle du plan (baisse éventuelle : appliquée à l'échéance, droits gardés jusque-là).
Un abonnement terminé (`canceled`…) redevient gratuit. Les colonnes `paid_projects`, `billing_modules`, `retained_*` et
`billing_settings.project_limits` sont supprimées ; l'état se reconstruit à tout moment depuis Stripe (un webhook rejoué suffit).

Modules : une seule porte, `ModuleGate` (`apps/server/src/modules/gate.ts`), utilisée par `@RequireModule(clé)`, les services et les
outils MCP. Un module non acheté répond partout 402 `{ statusCode: 402, error: "module_required", module, message }` (le tableau de
bord lit `error` et `module`). La décision :
- clé de licence valide de l'instance (active ou en grâce) qui liste le module : accordé, pour toutes les organisations ;
- sinon, offre hébergée (mode `multi` avec Stripe) : l'abonnement de l'organisation (`EntitlementsService.hasModule`, lu en base à
  chaque requête, sans cache : un webhook agit dès la requête suivante). Le module compte tant que l'abonnement est `active`,
  `trialing` ou `past_due`, selon son plan (Premium : 3 modules, Entreprise : 5) ; après une baisse de plan, les modules restent jusqu'à
  l'échéance (`retainedUntil`) ; abonnement terminé : refusé ;
- sinon (auto-hébergé, ou `multi` sans Stripe) : refusé. Une organisation sans plan ni abonnement n'a aucun module.
Sans organisation (tâche d'instance), seule la licence peut accorder. Si la lecture de l'abonnement échoue, l'erreur remonte (500) :
le module ne s'ouvre jamais par défaut. Le champ `features.sso = false` d'un plan reste un interrupteur de l'opérateur : il refuse (403) toute la configuration SSO (connexion, domaines, vérification, application) même si le module est disponible. La connexion SSO et la suppression restent ouvertes.

## /metrics

- `METRICS_TOKEN` défini : `Authorization: Bearer <token>` obligatoire (401 sinon).
- Non défini : accessible seulement pour une connexion directe depuis un réseau privé (127/8, 10/8, 172.16/12, 192.168/16, ::1, fc00::/7)
  **et** sans en-tête `X-Forwarded-For`/`Forwarded`/`X-Real-IP` ; le trafic passé par Traefik reçoit 404. Prometheus scrape donc l'app
  directement sur le réseau interne (`app:3000/metrics`), jamais via le domaine public.

## Restauration d'une sauvegarde

1. Récupérer le dump : `aws s3 cp s3://<bucket>/backups/sheeptrack-<horodatage>.dump .` (endpoint S3 du déploiement).
2. Arrêter l'app (ou la scaler à 0) pour éviter les écritures pendant la restauration.
3. Restaurer dans une base vide avec le rôle propriétaire :
   ```
   createdb -h <host> -U postgres sheeptrack_restore
   pg_restore -h <host> -U postgres -d sheeptrack_restore --no-owner --role=postgres --exit-on-error sheeptrack.dump
   ```
   Pour remplacer la base en place : `DROP DATABASE sheeptrack; CREATE DATABASE sheeptrack;` puis `pg_restore -d sheeptrack ...`.
4. Le dump contient les tables, la RLS et les fonctions mais pas le mot de passe du rôle `sheeptrack_app` : relancer l'app
   (`scripts/migrate.mjs` recrée le rôle s'il manque, réaligne son mot de passe sur `DATABASE_URL` et ré-applique les privilèges par défaut).
   Si le rôle existait déjà, vérifier `\du` et `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO sheeptrack_app;`
   (puis `REVOKE UPDATE ON consent_logs FROM sheeptrack_app;`, `REVOKE ALL ON _prisma_migrations FROM sheeptrack_app;`).
5. Contrôler : `SELECT count(*) FROM events;`, `/readyz`, une connexion au tableau de bord.
6. Les blobs de replay ne sont pas dans le dump : ils restent dans le bucket. La réconciliation quotidienne supprimera les lignes dont le blob a disparu
   et les blobs sans ligne après 24 h ; restaurer une base plus ancienne que le bucket produira donc des blobs orphelins supprimés au premier passage.
   Ne lancer la réconciliation qu'après vérification si la sauvegarde est très ancienne.
7. Test de restauration chaque trimestre (cf. CDC) : restaurer dans `sheeptrack_restore`, compter les lignes des tables principales.

La restauration d'une seule organisation n'est pas outillée en v1 (les sauvegardes sont globales).

## Suppression d'une organisation / accès support

- Demande : `POST /api/v1/organizations/:orgId/deletion` (propriétaire) ; annulable (`DELETE`) tant que le délai n'est pas écoulé. Faire l'export avant
  (`POST .../export`, téléchargement `GET .../exports/:id`) : les exports sont supprimés avec l'organisation.
- Accès support : le propriétaire accorde (`POST .../support-access`, 1 à 168 h), l'opérateur utilise `POST /api/v1/operator/support/impersonate`.
  `GET /api/v1/me` renvoie `support: { expiresAt }` pendant une session support (bannière à afficher par le tableau de bord).

## Réglages PostgreSQL pour les analyses (NFR-05, détail dans docs/perf.md)

Valeurs mesurées (machine 12 cœurs / 15 Go) ; adapter à la RAM : le gain vient surtout des workers parallèles et du cache.

```
shared_buffers = 25% de la RAM (2GB)        # cache des index couvrants et de pageview_facts
effective_cache_size = 50-75% de la RAM (8GB)
max_worker_processes = 24                   # défaut 8 : trop peu, une analyse lance jusqu'à 4 requêtes de 4 workers
max_parallel_workers = 16                   # défaut 8
random_page_cost = 1.1                      # SSD
```

L'application fixe déjà par transaction d'analyse `jit=off`, `work_mem=64MB`, `max_parallel_workers_per_gather=4` (les rôles non propriétaires ne peuvent pas
modifier les réglages de serveur). Avec 2 à 4 cœurs, garder `max_parallel_workers` égal au nombre de cœurs : plus de workers ne va pas plus vite.

- **Pool de connexions** : parcours et web analytics exécutent 4 requêtes en parallèle, les tendances une par série (×2 avec comparaison). Le pool Prisma (10 par défaut)
  se partage avec les requêtes normales ; si des tableaux de bord affichent beaucoup de widgets à la fois, l'augmenter (`max` de l'adaptateur `pg`).
- **VACUUM / visibility map** : les *index-only scans* n'évitent le tas que sur les pages marquées visibles. Les partitions de mois sont alimentées en insertion seule ;
  pour qu'autovacuum les marque rapidement : `ALTER TABLE events_YYYYMM SET (autovacuum_vacuum_insert_scale_factor = 0.02)` (ou globalement dans `postgresql.conf`).
  Après un chargement massif : `VACUUM (ANALYZE) events; VACUUM (ANALYZE) pageview_facts;`.
- **Index couvrants sur une base volumineuse** : `CREATE INDEX` sur la table partitionnée bloque les écritures le temps de la construction. Avant de déployer la migration
  `20261101000000_analytics_perf`, construire les index partition par partition sans verrou, avec les mêmes définitions et noms que la migration :
  `CREATE INDEX CONCURRENTLY events_202610_cover ON events_202610 (project_id, name, ts) INCLUDE (organization_id, distinct_id, session_id, environment);`
  puis `CREATE INDEX ... ON ONLY events (...)` et `ALTER INDEX ... ATTACH PARTITION` ; la migration retrouve alors des index équivalents. La migration remplit aussi
  `pageview_facts` depuis les événements existants (une passe, verrou d'écriture sur `events` pendant la transaction).
- **Migration `20261118200000_replay_workflow` (score de frustration)** : `prisma migrate deploy` exécute le fichier en une seule transaction.
  Son `ALTER TABLE sessions` prend un verrou exclusif (même quand `IF NOT EXISTS` saute les colonnes) et le garde jusqu'à la fin du
  remplissage des compteurs : lectures et écritures sur `sessions` (ingestion des replays comprise) attendent pendant ce temps. Sur une
  petite base, c'est l'affaire de secondes. Sur une base volumineuse, préparer l'index à l'avance pour sortir sa construction de la
  transaction, puis déployer dans une fenêtre de maintenance, ingestion arrêtée, car le remplissage reste sous le verrou :
  ```sql
  ALTER TABLE sessions ADD COLUMN IF NOT EXISTS rage_clicks integer NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS dead_clicks integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS error_clicks integer NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS frustration_score integer NOT NULL DEFAULT 0;
  CREATE INDEX CONCURRENTLY IF NOT EXISTS sessions_project_id_frustration_score_id_idx ON sessions (project_id, frustration_score DESC, id DESC);
  ```
  Une instance de l'ancienne version qui ingère encore pendant le déploiement peut enregistrer des `$rageclick`/`$deadclick`/`$errorclick`
  que la nouvelle ingestion ne compte pas. Le recalcul ci-dessous procède par affectation depuis les événements : le relancer ne compte rien
  deux fois, mais il écraserait les incréments faits par l'ingestion pendant qu'il tourne. Le lancer en rôle propriétaire
  (`DATABASE_MIGRATE_URL`), **ingestion arrêtée** (toutes les instances, anciennes et nouvelles). Il repart de toutes les sessions, y compris
  celles qui ont des erreurs sans aucun clic :
  ```sql
  UPDATE sessions s SET rage_clicks = COALESCE(f.rage, 0), dead_clicks = COALESCE(f.dead, 0), error_clicks = COALESCE(f.ec, 0),
         frustration_score = LEAST(3::bigint * COALESCE(f.rage, 0) + COALESCE(f.dead, 0) + 4::bigint * COALESCE(f.ec, 0) + 2::bigint * s.error_count, 2147483647)::int
  FROM sessions s2
  LEFT JOIN (SELECT project_id, session_id, count(*) FILTER (WHERE name = '$rageclick')::int rage, count(*) FILTER (WHERE name = '$deadclick')::int dead,
                    count(*) FILTER (WHERE name = '$errorclick')::int ec
             FROM events WHERE session_id IS NOT NULL AND name IN ('$rageclick', '$deadclick', '$errorclick')
             GROUP BY project_id, session_id) f ON f.project_id = s2.project_id AND f.session_id = s2.id
  WHERE s.project_id = s2.project_id AND s.id = s2.id;
  ```
- **`pageview_facts`** : table dérivée, ~200 octets par page vue, supprimée avec les événements (effacement RGPD, rétention, purge d'organisation). Réparation :
  `SELECT rebuild_pageview_facts('<project_id>');` en rôle propriétaire (`DATABASE_MIGRATE_URL`). Sans argument : tous les projets.

## Marketing site: generated `/sitemap.xml` and `/robots.txt` (`FRONT_OFFICE=true`)

With `FRONT_OFFICE=true` the server serves the site build found in `SITE_DIR`. Two files are **not** served from the build but generated on each request, so they always match the instance:

- **`/sitemap.xml`**: one entry per `fr/**/index.html` and `en/**/index.html` of the build (error pages named `404` excluded). The URL is `PUBLIC_URL` (a path or trailing slashes are fine), not the one frozen when the site was built. `lastmod` is the real modification time of the page file. The `xhtml:link` alternates (`fr`, `en`, `x-default`) come from the `sitemap.xml` shipped in the build, which pairs the versions of a page. That file is optional: without it, or if it cannot be read, pages are listed without alternates (only the two home pages stay paired).
- **`/robots.txt`**: the build's file, with its `Sitemap:` lines replaced by `Sitemap: <PUBLIC_URL>/sitemap.xml`. If the build has no `robots.txt`, a permissive default is used.
- Both answer with `Cache-Control: public, max-age=3600`. Only `GET` and `HEAD` are served, and never on the replay player host (`PLAYER_ORIGIN`).
- The page list is computed at startup and kept for 60 seconds: a page added to or removed from `SITE_DIR` appears within a minute, no restart. `/llms.txt` lists the same pages but is built once at startup, so it needs a restart to pick up changes.

Because the instance URL is read at request time, moving to another domain only needs a new `PUBLIC_URL`; the site does not have to be rebuilt for the sitemap. The build still needs `fr/index.html`, `en/index.html`, `404.html` and `robots.txt` (see `SITE_FILES` in `apps/server/src/front-office.ts`).
