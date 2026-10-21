# Installation sur Dokploy

Objectif : une instance `https://tracking.sheephost.fr` opérationnelle en moins de 15 minutes.
Référence : CDC « Déploiement et exploitation » (lignes 1946-2023) et SEC-12.

## 1. Stockage objet (O5)

Dans RustFS (Sheephost) :

1. Créer un bucket dédié, par exemple `sheeptrack`.
2. Créer un identifiant limité à ce bucket (lecture, écriture, suppression, liste).
3. Activer le chiffrement côté serveur (SSE) sur le bucket.
4. Noter l'endpoint, la région, la clé d'accès et la clé secrète.

## 2. Secrets

Générer les secrets (alphanumériques pour les mots de passe, qui vont dans une URL) :

```bash
openssl rand -hex 32   # POSTGRES_PASSWORD
openssl rand -hex 32   # APP_DB_PASSWORD
openssl rand -hex 32   # JWT_SECRET
openssl rand -hex 32   # ENCRYPTION_KEY (ne jamais la changer ensuite : elle chiffre les secrets TOTP/SSO)
```

## 3. Projet Dokploy

1. Créer un projet « Compose » à partir de ce dépôt, fichier `deploy/docker-compose.yml`.
2. Renseigner les variables d'environnement Dokploy :

| Variable | Obligatoire | Rôle |
|---|---|---|
| `SHEEPTRACK_IMAGE` | oui | `ghcr.io/<owner>/sheeptrack@sha256:...` (digest publié par la CI) |
| `POSTGRES_PASSWORD` | oui | mot de passe du superutilisateur `postgres` (migrations) |
| `APP_DB_PASSWORD` | oui | mot de passe du rôle `sheeptrack_app` (application, RLS) |
| `S3_ENDPOINT`, `S3_ACCESS_KEY`, `S3_SECRET_KEY` | oui | stockage objet |
| `S3_BUCKET`, `S3_REGION` | non | défauts `sheeptrack`, `us-east-1` |
| `JWT_SECRET`, `ENCRYPTION_KEY` | oui | sessions et chiffrement des secrets |
| `TRUST_PROXY` | **oui** | IP du seul conteneur Traefik (`docker inspect -f "{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}" dokploy-traefik`). Jamais un sous-réseau entier : tout conteneur du réseau pourrait usurper l'IP client via `X-Forwarded-For`. |
| `TENANCY_MODE` | non | `single` (défaut) ou `multi` |
| `SIGNUP_ENABLED` | non | inscription libre, `multi` seulement |
| `SMTP_URL`, `SMTP_FROM` | non | e-mails d'invitation (vides = liens écrits dans les logs) |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | non | SSO |
| `CONSENT_LOG_RETENTION_DAYS`, `LOG_LEVEL` | non | défauts 395 et `info` |

3. Vérifier que le réseau `dokploy-network` existe (créé par Dokploy).
4. Associer le domaine `tracking.sheephost.fr` : les labels Traefik du compose gèrent TLS (Let's Encrypt).

## 4. Premier démarrage

1. Déployer. Le conteneur `app` lance les migrations (verrou PostgreSQL) puis le serveur.
2. Vérifier : `https://tracking.sheephost.fr/healthz` renvoie OK, `/readyz` vérifie la base et S3.
3. Créer le premier compte depuis l'interface (en mode `single`, l'inscription se ferme après le premier compte).
4. Créer le premier projet, renseigner ses origines autorisées, puis copier le snippet depuis l'écran d'installation.

## 5. Sauvegarde et restauration

Sauvegarde quotidienne (à planifier sur l'hôte, par exemple cron Dokploy) :

```bash
docker exec <conteneur-db> pg_dump -U postgres -Fc sheeptrack > sheeptrack-$(date +%F).dump
# puis envoyer le fichier vers le bucket de sauvegarde (rétention 14 jours)
```

Les blobs de replay sont dans le bucket S3 : les sauvegarder avec la même politique (RPO 24 h, RTO 2 h).

Restauration (à tester chaque trimestre) :

```bash
docker exec -i <conteneur-db> pg_restore -U postgres -d sheeptrack --clean --if-exists < sheeptrack-AAAA-MM-JJ.dump
```

Note : l'envoi automatique du dump vers S3 n'est pas encore implémenté ; il reste à planifier.

## 6. Mise à jour

1. Publier une version (tag `vX.Y.Z`) : la CI construit l'image multi-architecture et la pousse sur GHCR.
2. Copier le digest affiché dans le résumé du job `deploy` dans `SHEEPTRACK_IMAGE`, puis redéployer.
3. Les migrations sont additives : pour revenir en arrière, remettre le digest précédent.

## 7. Supervision

- Uptime Kuma : moniteur HTTP sur `https://tracking.sheephost.fr/readyz`.
- Métriques Prometheus sur `/metrics` (à protéger ou à restreindre au réseau de supervision).
- Alertes d'espace disque sur le volume `db-data` et sur le bucket.
- Logs JSON du conteneur `app`.
