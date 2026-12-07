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

1. Créer un service « Compose » à partir de ce dépôt avec **Compose Path = `./deploy/docker-compose.yml`**. Le `docker-compose.yml` racine est la stack locale : il publie le port 3000 sur `127.0.0.1` avec des secrets de dev et échoue sur Dokploy (`port is already allocated`). Le compose de prod ne publie aucun port : Traefik joint l'app par `dokploy-network`. L'image est construite par Dokploy depuis le dépôt.
2. Renseigner les variables d'environnement Dokploy (modèle complet : `deploy/.env.example`) :

| Variable | Obligatoire | Rôle |
|---|---|---|
| `POSTGRES_PASSWORD` | oui | mot de passe du superutilisateur `postgres` (migrations) |
| `APP_DB_PASSWORD` | oui | mot de passe du rôle `sheeptrack_app` (application, RLS) |
| `S3_ENDPOINT`, `S3_ACCESS_KEY`, `S3_SECRET_KEY` | oui | stockage objet |
| `S3_BUCKET`, `S3_REGION` | non | défauts `sheeptrack`, `us-east-1` |
| `JWT_SECRET`, `ENCRYPTION_KEY` | oui | sessions et chiffrement des secrets ; avec un `PUBLIC_URL` https, le serveur refuse de démarrer si l'un fait moins de 32 caractères ou contient `change-me` |
| `TRUST_PROXY` | **oui** | IP du seul conteneur Traefik (`docker inspect -f "{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}" dokploy-traefik`). Jamais un sous-réseau entier : tout conteneur du réseau pourrait usurper l'IP client via `X-Forwarded-For`. |
| `PLAYER_ORIGIN` | non | URL absolue d'un **second domaine** servant la même app (ex. `https://player.tracking.sheephost.fr`). Sans elle le replay reste blanc (voir ci-dessous). |
| `TENANCY_MODE` | non | `single` (défaut) ou `multi` |
| `SIGNUP_ENABLED` | non | inscription libre, `multi` seulement |
| `SMTP_URL`, `SMTP_FROM` | non (**oui** en `multi`) | e-mails d’invitation, de vérification et de réinitialisation du mot de passe (« Mot de passe oublié ? »). En `multi`, la vérification d'e-mail est active par défaut : sans SMTP les nouveaux comptes ne reçoivent jamais leur lien (sans SMTP, les logs ne contiennent que le destinataire et le sujet ; le lien n’y est écrit que hors production, `NODE_ENV` ≠ `production`) |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | non | SSO |
| `CONSENT_LOG_RETENTION_DAYS`, `LOG_LEVEL` | non | défauts 395 et `info` |
| `OPERATOR_EMAILS` | non | opérateurs de l'instance (plans, organisations, support), e-mail vérifié requis |
| `METRICS_TOKEN` | non | jeton Bearer pour `/metrics` ; vide = réseau interne seulement |
| `REQUIRE_EMAIL_VERIFICATION`, `SIGNUP_RATE_PER_HOUR`, `ORG_DELETION_GRACE_DAYS`, `DEFAULT_PLAN` | non | mode `multi` : défauts `true`, 5, 14, aucun plan |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | non | facturation en libre-service (les deux ou aucune), webhook `POST /api/v1/billing/webhook` |
| `GITHUB_API_URL` | non | API GitHub de l'intégration par projet (*Paramètres > Projet > GitHub*), défaut `https://api.github.com` ; GitHub Enterprise Server : `https://<hôte>/api/v3`. Webhook à déclarer dans le dépôt : `POST /api/v1/github/webhook/<id du projet>` |
| `ANTHROPIC_API_KEY` ou `CLAUDE_CODE_OAUTH_TOKEN` | non | résumés IA des sessions (Claude Agent SDK). Clé de la Console Claude, ou jeton d'abonnement obtenu par `claude setup-token`. Facultatif : chaque organisation peut aussi saisir sa propre clé API Anthropic dans *Organisation > IA* (chiffrée avec `ENCRYPTION_KEY`, prioritaire sur celle de l'instance). Sans aucune clé, la fonction est désactivée (le dashboard l'indique) |
| `REPLAY_AI_MODEL`, `REPLAY_AI_EFFORT`, `REPLAY_AI_RATE_PER_HOUR` | non | défauts `claude-sonnet-5-5`, `low`, 20 résumés par projet et par heure |
| `API_RATE_PER_SECOND`, `API_RATE_BURST` | non | limite de l'API REST par clé privée `sk_…` (défauts 10 requêtes par seconde, réserve de 50) ; le MCP a sa propre limite. `API_UPLOAD_RATE_PER_SECOND`, `API_UPLOAD_RATE_BURST` : seau à part pour l'envoi de source maps (50 et 500) ; `SOURCEMAP_UPLOAD_CONCURRENCY`, `SOURCEMAP_UPLOAD_PER_KEY`, `SOURCEMAP_UPLOAD_TIMEOUT_MS` : envois de source maps traités en même temps (8, dont 4 au plus par clé ; chacun garde son fichier en mémoire jusqu'à 50 Mo) et délai (120 s) après lequel un envoi trop lent est coupé |

3. Vérifier que le réseau `dokploy-network` existe (créé par Dokploy).
4. Onglet Domains du compose dans Dokploy : ajouter `tracking.sheephost.fr` (service `app`, port 3000, HTTPS désactivé car TLS est terminé en amont par Caddy). Aucun label Traefik dans le compose.

### Replay (SEC-07) : domaine du player

Le player rejoue le DOM enregistré dans une iframe interne ; Chrome n'y donne accès que si le player n'est PAS en origine opaque. `allow-same-origin` + `allow-scripts` sur la même origine que le dashboard est interdit (le contenu enregistré lirait les cookies), donc :

1. Créer un second domaine (ex. `player.tracking.sheephost.fr`) vers le même conteneur : même réglage dans l'onglet Domains de Dokploy, et le certificat côté Caddy.
2. Poser `PLAYER_ORIGIN=https://player.tracking.sheephost.fr`. Le serveur refuse de démarrer si c'est la même origine que `PUBLIC_URL`.
3. Ne jamais poser de cookie `Domain=` sur le domaine parent ; ne pas se connecter au dashboard via ce second domaine.

Sans `PLAYER_ORIGIN` : iframe `sandbox="allow-scripts"` seule, sûre mais replay vide. En dev, utiliser `http://127.0.0.1:3000` quand le dashboard est ouvert sur `http://localhost:3000` (cookies distincts).

### Replay : canvas et iframes (réglages du projet, désactivés par défaut)

Ces options n'élargissent aucun sandbox : l'iframe interne du player reste `allow-same-origin` sans `allow-scripts` (détails et analyse dans [replay-canvas.md](replay-canvas.md)).

- **Enregistrer les canvas** (`settings.replay.canvas`) : images WebP, 2 par seconde, qualité 0,4. Compter 40 à 120 Ko/s pour un canvas animé plein écran. Le player n'accepte que des images WebP/PNG/JPEG validées (pas de SVG). rrweb crée un worker depuis une URL `blob:` : si la CSP du site l'interdit (`worker-src`), le replay continue sans canvas.
- **Enregistrer les iframes d'autres origines** (`settings.replay.cross_origin_iframes` + `iframe_parent_origins`) : autre domaine, mais aussi autre port ou autre protocole du même hôte. Le SDK doit aussi être chargé dans la page de l'iframe, avec la même clé, et l'origine de l'iframe doit figurer dans les Origines autorisées du projet (la liste des pages parentes ne règle que la transmission des événements). rrweb y envoie les événements à la page parente avec `postMessage(…, '*')` ; le SDK de l'iframe ne le fait que si l'origine du parent, lue dans `location.ancestorOrigins`, figure dans `iframe_parent_origins`. Sans `ancestorOrigins` (Firefox) ou hors liste, l'iframe enregistre sa propre session. Limite : après un saut loin dans le replay, le player repart du dernier snapshot complet de la page parente ; l'iframe reste vide jusqu'à son propre snapshot suivant (2 minutes au plus). Ajouter aussi un `frame-ancestors` restrictif sur la page de l'iframe.
- Les iframes de même origine sont toujours enregistrées, sans option.

## 4. Premier démarrage

1. Déployer. Le conteneur `app` lance les migrations (verrou PostgreSQL) puis le serveur.
2. Vérifier : `https://tracking.sheephost.fr/healthz` renvoie OK, `/readyz` vérifie la base et S3.
3. Créer le premier compte depuis l'interface (en mode `single`, l'inscription se ferme après le premier compte).
4. Créer le premier projet, renseigner ses origines autorisées, puis copier le snippet depuis l'écran d'installation.

## 5. Sauvegarde et restauration

Le serveur fait lui-même une sauvegarde quotidienne à 04:15 : `pg_dump` (format custom, compressé) envoyé dans le bucket S3 sous `backups/`, avec une rétention de 14 jours (les dumps plus anciens sont supprimés). Il faut que `DATABASE_MIGRATE_URL` soit défini, sinon la sauvegarde est sautée et un avertissement est écrit dans les logs. Le dump est gardé en mémoire avant l'envoi : sur une très grosse base, prévoir la RAM correspondante.

Sauvegarde manuelle (avant une mise à jour, par exemple) :

```bash
docker exec <conteneur-db> pg_dump -U postgres -Fc sheeptrack > sheeptrack-$(date +%F).dump
```

Les blobs de replay sont dans le bucket S3 : les sauvegarder avec la même politique (RPO 24 h, RTO 2 h).

Restauration (à tester chaque trimestre) :

```bash
docker exec -i <conteneur-db> pg_restore -U postgres -d sheeptrack --clean --if-exists < sheeptrack-AAAA-MM-JJ.dump
```

## 5 bis. Modules payants et clé de licence

Tout le cœur est libre et gratuit : analytics, replay, flags, expériences, cohortes, tableaux de bord, API, MCP, SDK. Les modules ci-dessous sont payants.

| Module | Ce qu'il active |
|---|---|
| `ai_replay` | Résumés IA des sessions (code dans `ee/`, absent d'une instance AGPL) |
| `sso` | Configuration du SSO OIDC par organisation (la connexion par SSO déjà configurée ne s'arrête jamais) |
| `extended_replay`, `s3_export`, `audit_log_advanced` | Réservés : pas encore de fonction (voir docs/TODO.md) |

**Instance auto-hébergée** : sans clé, tout le cœur fonctionne et les modules payants sont éteints (402 `module_required` sur leurs routes). Pour les activer, poser la clé reçue de l'éditeur dans l'environnement :

```
SHEEPTRACK_LICENSE_KEY=STL1.…
```

- La clé est liée à l'hôte de `PUBLIC_URL` (ou valable partout si elle est émise pour `*`), liste les modules autorisés et une date de fin. Elle est vérifiée hors ligne (signature Ed25519) : aucun appel réseau, aucune donnée envoyée.
- Au démarrage, une ligne du journal donne l'état : licence valide jusqu'à telle date, clé refusée (avec la raison : signature, hôte, horloge), ou aucune clé.
- Après la date de fin, les modules continuent 14 jours (délai de grâce) avec un avertissement dans le journal, puis s'éteignent. L'expiration est jugée à chaque requête : pas besoin de redémarrer. Le renouvellement se fait en remplaçant la clé et en redémarrant.
- Une clé invalide ou expirée n'empêche jamais le serveur de démarrer ni le cœur de fonctionner.
- Si l'horloge du serveur recule de plus d'un jour avant la date d'émission de la clé, les modules s'éteignent : vérifier le NTP.
- `GET /api/v1/organizations/:orgId/modules` donne à un membre les modules disponibles et l'état de la licence (pour le tableau de bord).

**Édition commerciale (`ee/`)** : le dossier `ee/` est chargé s'il est présent (voir `ee/README.md`) ; `SHEEPTRACK_EE=off` l'ignore. Au démarrage, le journal dit si elle est chargée, absente (normal pour une instance AGPL) ou cassée.

**Instance hébergée (mode `multi` avec Stripe)** : un module s'active par organisation, selon son abonnement (voir docs/ops.md « Modules »). Une clé de licence posée sur l'instance accorde en plus ses modules à toutes les organisations. En mode `multi` sans Stripe, seule la clé de licence compte. Un module non acheté répond 402 `module_required`.

## 6. Mise à jour

1. Publier une version (tag `vX.Y.Z`) : la CI construit l'image multi-architecture et la pousse sur GHCR.
2. Copier le digest affiché dans le résumé du job `deploy` dans `SHEEPTRACK_IMAGE`, puis redéployer.
3. Les migrations sont additives : pour revenir en arrière, remettre le digest précédent.

## 7. Supervision

- Uptime Kuma : moniteur HTTP sur `https://tracking.sheephost.fr/readyz`.
- Métriques Prometheus sur `/metrics` (à protéger ou à restreindre au réseau de supervision).
- Alertes d'espace disque sur le volume `db-data` et sur le bucket.
- Logs JSON du conteneur `app`.
