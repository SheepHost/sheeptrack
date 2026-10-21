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
ne pas passer à `false` en production multi), `SIGNUP_RATE_PER_HOUR` (défaut 5 par IP), `ORG_DELETION_GRACE_DAYS` (défaut 14).
L'image doit contenir le client `pg_dump` (même version majeure que PostgreSQL).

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
