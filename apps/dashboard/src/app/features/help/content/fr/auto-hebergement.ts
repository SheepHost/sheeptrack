import type { Guide } from '../../guide.model';

const guide: Guide = {
  slug: 'auto-hebergement',
  category: 'admin',
  title: 'Auto-hébergement',
  summary: 'Déployez SheepTrack sur votre serveur, avec ou sans Dokploy : réglez les variables d\'environnement importantes, planifiez les sauvegardes et supervisez l\'instance.',
  sections: [
    {
      id: 'sans-dokploy',
      title: 'Sans Dokploy, sur un seul serveur',
      body: `Sur un serveur Linux avec Docker, le dossier \`deploy/selfhost\` du dépôt installe tout : l'application, PostgreSQL, le stockage des replays et les certificats HTTPS.

Il vous faut **deux noms de domaine** qui pointent vers le serveur, par exemple \`analytics.example.com\` et \`player.analytics.example.com\`. Le second sert à afficher les replays : avec un seul domaine, ils restent blancs.

- 1. Récupérez le code : \`git clone https://github.com/SheepHost/sheeptrack.git\`, puis ouvrez le dossier \`sheeptrack/deploy/selfhost\`.
- 2. Lancez \`./setup.sh analytics.example.com\` : le script crée le fichier \`.env\` avec les secrets. Gardez-en une copie ailleurs.
- 3. Lancez \`docker compose up -d --build\`.
- 4. Créez tout de suite votre compte sur \`https://analytics.example.com/signup\`.

Les sauvegardes restent sur le même serveur tant que vous ne les envoyez pas ailleurs. La mémoire et le disque à prévoir, les sauvegardes et les mises à jour sont détaillés dans \`docs/self-hosting.md\`. Le reste de cette page décrit l'installation avec Dokploy.`,
    },
    {
      id: 'preparer',
      title: 'Architecture et préparation',
      body: `SheepTrack tourne en deux conteneurs, décrits dans \`deploy/docker-compose.yml\` :

- **app** : le serveur (NestJS) qui sert aussi le dashboard, le player de replay et le SDK ;
- **db** : PostgreSQL 17, sur un réseau interne sans accès extérieur.

Les replays vont dans un **stockage objet compatible S3**, hors du compose (par exemple RustFS). Dokploy et son Traefik fournissent le domaine et le TLS (Let's Encrypt).

Avant le déploiement :

- 1. **Stockage** : créez un bucket dédié (par exemple \`sheeptrack\`) et un identifiant limité à ce bucket (lecture, écriture, suppression, liste). Activez le chiffrement côté serveur. Notez l'endpoint, la région, la clé d'accès et la clé secrète.
- 2. **Secrets** : générez-les avec \`openssl rand -hex 32\` pour \`POSTGRES_PASSWORD\`, \`APP_DB_PASSWORD\`, \`JWT_SECRET\` et \`ENCRYPTION_KEY\`. Les mots de passe de base doivent être alphanumériques, car ils passent dans une URL.
- 3. **Projet Dokploy** : un projet « Compose » sur le dépôt, fichier \`deploy/docker-compose.yml\`. Le réseau \`dokploy-network\` doit exister (Dokploy le crée).

\`ENCRYPTION_KEY\` chiffre les secrets TOTP et SSO : **ne la changez jamais** après le premier démarrage.

L'application se connecte à la base avec le rôle \`sheeptrack_app\`, qui n'est pas propriétaire des tables, ce qui fait jouer l'isolation par organisation (RLS). Ne la remplacez pas par un superutilisateur.`,
    },
    {
      id: 'variables',
      title: 'Variables d\'environnement',
      body: `À renseigner dans Dokploy.

Obligatoires :
- \`PUBLIC_URL\` : l'adresse publique de l'instance, par exemple \`https://analytics.example.com\` ;
- \`POSTGRES_PASSWORD\` (migrations) et \`APP_DB_PASSWORD\` (application) ;
- \`S3_ENDPOINT\`, \`S3_ACCESS_KEY\`, \`S3_SECRET_KEY\` ;
- \`JWT_SECRET\`, \`ENCRYPTION_KEY\` ;
- \`TRUST_PROXY\` (voir la section suivante).

Facultatives :
- \`S3_BUCKET\` (\`sheeptrack\`) et \`S3_REGION\` (\`us-east-1\`) ;
- \`PLAYER_ORIGIN\` : second domaine pour le replay (voir la section suivante) ;
- \`TENANCY_MODE\` : \`single\` (défaut) ou \`multi\` ;
- \`SIGNUP_ENABLED\` : inscription libre, en mode \`multi\` seulement (\`false\` par défaut : en mode \`multi\`, personne ne peut créer de compte tant que vous ne l'activez pas) ;
- \`SMTP_URL\` et \`SMTP_FROM\` : e-mails d'invitation, de vérification et de réinitialisation de mot de passe. Sans eux, rien n'est envoyé : le lien d'une invitation est affiché à la personne qui invite, et un mot de passe oublié ne peut pas être réinitialisé par e-mail ;
- \`OIDC_ISSUER\`, \`OIDC_CLIENT_ID\`, \`OIDC_CLIENT_SECRET\` : SSO de toute l'instance. Avec \`OIDC_ISSUER=https://accounts.google.com\`, la page de connexion affiche **Continuer avec Google** (étapes dans \`docs/google-sign-in.md\`) ;
- \`CONSENT_LOG_RETENTION_DAYS\` (395) et \`LOG_LEVEL\` (\`info\`).

Ajoutées par l'exploitation (\`docs/ops.md\`) :
- \`METRICS_TOKEN\` : jeton Bearer de \`/metrics\` ;
- \`OPERATOR_EMAILS\` : adresses des opérateurs de l'instance, séparées par des virgules (e-mail vérifié exigé) ;
- \`REQUIRE_EMAIL_VERIFICATION\` : \`true\` par défaut en mode \`multi\`, à ne pas passer à \`false\` en production multi ;
- \`SIGNUP_RATE_PER_HOUR\` : inscriptions par adresse IP et par heure, 5 par défaut ;
- \`ORG_DELETION_GRACE_DAYS\` : délai de grâce avant suppression d'une organisation, 14 par défaut ;
- \`DATABASE_MIGRATE_URL\` : connexion propriétaire, déjà posée par le compose. La sauvegarde l'utilise aussi.

Le domaine se règle dans l'onglet Domains du service compose dans Dokploy (service \`app\`, port 3000), pas dans le fichier compose.`,
    },
    {
      id: 'proxy',
      title: 'TRUST_PROXY et PLAYER_ORIGIN',
      body: `**\`TRUST_PROXY\` est obligatoire** : le déploiement échoue sans lui. Mettez-y l'adresse IP du **seul conteneur Traefik** :

\`\`\`
docker inspect -f "{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}" dokploy-traefik
\`\`\`

Jamais un sous-réseau entier : tout conteneur du réseau pourrait alors falsifier l'adresse IP du client avec l'en-tête \`X-Forwarded-For\`. Cette adresse sert aux limites de débit et aux accès publics (liens de partage, ingestion).

**\`PLAYER_ORIGIN\`** permet d'afficher les replays. Le player rejoue la page enregistrée dans une iframe, et il ne peut le faire que depuis une origine différente de celle du dashboard, sinon le contenu enregistré pourrait lire les cookies du dashboard. Donc :

- 1. Créez un second domaine, par exemple \`player.analytics.example.com\`, qui pointe vers le même conteneur : ajoutez-le dans le même onglet Domains.
- 2. Posez \`PLAYER_ORIGIN=https://player.analytics.example.com\`. Le serveur refuse de démarrer si c'est la même origine que \`PUBLIC_URL\`.
- 3. Ne posez jamais de cookie \`Domain=\` sur le domaine parent, et ne vous connectez pas au dashboard par ce second domaine.

Sans \`PLAYER_ORIGIN\`, le replay reste blanc : c'est sûr mais inutilisable. En développement, ouvrez le dashboard sur \`http://localhost:3000\` et posez \`http://127.0.0.1:3000\` comme origine du player.`,
    },
    {
      id: 'demarrage',
      title: 'Premier démarrage et mise à jour',
      body: `- 1. Déployez. Le conteneur lance les migrations (sous verrou PostgreSQL, donc sans conflit entre réplicas) puis le serveur. Une migration en échec arrête le conteneur.
- 2. Vérifiez \`https://votre-domaine/healthz\` (OK) et \`/readyz\` (contrôle la base et le stockage S3).
- 3. Créez le premier compte depuis l'interface, tout de suite (voir « Qui obtient le premier compte » plus bas).
- 4. Créez le premier projet, renseignez ses origines autorisées, copiez le snippet depuis l'écran d'installation.

**Qui obtient le premier compte.** Rien ne vérifie qui le crée : la première personne qui termine l'inscription possède l'instance. Faites-le vous-même dès que l'adresse répond, avant de la partager.
- En mode \`single\` (défaut), le formulaire d'inscription n'est ouvert que tant qu'il n'y a aucun utilisateur. La première inscription crée le compte, son organisation et le rôle de propriétaire, avec l'e-mail déjà considéré comme vérifié (aucun e-mail n'est nécessaire). \`SIGNUP_ENABLED\` n'a pas d'effet ici. Deux inscriptions au même instant : l'une réussit, l'autre reçoit « Sign-up is closed ». Ensuite, les autres arrivent sur invitation.
- En mode \`multi\`, l'inscription est fermée par défaut : mettez \`SIGNUP_ENABLED=true\` et redéployez avant de créer votre compte. Chaque inscription obtient sa propre organisation. Avec la vérification d'e-mail activée (le défaut), configurez d'abord \`SMTP_URL\`, sinon le compte ne peut pas se connecter. Ajoutez votre adresse à \`OPERATOR_EMAILS\` pour avoir les écrans d'opérateur.
- Si quelqu'un a pris une instance \`single\` avant vous, l'interface ne permet pas de la reprendre : supprimez le volume de la base et redéployez, ou restaurez une sauvegarde.

**Mise à jour :** le compose construit l'image depuis le dépôt, il n'y a donc aucune variable d'image à changer.
- 1. Faites d'abord une sauvegarde manuelle (voir la section sur les sauvegardes) : celle du jour peut dater de 24 h.
- 2. Redéployez le service compose dans Dokploy. Il récupère la référence Git réglée sur le service (une branche, ou un tag \`vX.Y.Z\` pour figer une version) et reconstruit l'image.
- 3. Au démarrage, le conteneur rejoue les migrations, sous verrou PostgreSQL. Une migration en échec arrête le conteneur : lisez ses journaux, corrigez la cause, redéployez.
- 4. Vérifiez \`/healthz\` et \`/readyz\`.
- Retour en arrière : les migrations ne sont pas annulées, et certaines suppriment des colonnes, donc un code plus ancien peut ne pas fonctionner sur le schéma récent. Redéployez la référence précédente **et** restaurez la sauvegarde faite à l'étape 1.
- Les images publiées par la CI sur GHCR (tags \`X.Y.Z\` et \`X.Y\`) ne sont pas utilisées par le compose. Pour en utiliser une, remplacez le bloc \`build:\` du service \`app\` par une ligne \`image:\`.`,
    },
    {
      id: 'sauvegardes',
      title: 'Sauvegardes et restauration',
      body: `L'application fait elle-même une sauvegarde de la base chaque jour à 04:15 : un \`pg_dump\` compressé envoyé dans le bucket sous \`backups/\`, conservé 14 jours. L'image doit contenir \`pg_dump\`, de la même version majeure que PostgreSQL.

Les fichiers de replay sont dans le bucket S3 et ne sont **pas** dans le dump : sauvegardez le bucket avec la même politique (objectif : perte maximale de 24 h, remise en service en 2 h).

Pour restaurer (à tester chaque trimestre) :
- 1. Récupérez le dump : \`aws s3 cp s3://<bucket>/backups/sheeptrack-<horodatage>.dump .\`
- 2. Arrêtez l'application pour éviter les écritures.
- 3. Restaurez dans une base vide avec le rôle propriétaire :

\`\`\`
createdb -h <host> -U postgres sheeptrack_restore
pg_restore -h <host> -U postgres -d sheeptrack_restore --no-owner --role=postgres --exit-on-error sheeptrack.dump
\`\`\`

- 4. Relancez l'application : \`scripts/migrate.mjs\` recrée le rôle \`sheeptrack_app\` s'il manque et réaligne son mot de passe.
- 5. Contrôlez : \`SELECT count(*) FROM events;\`, \`/readyz\`, une connexion au dashboard.

Si vous restaurez une base plus ancienne que le bucket, la réconciliation quotidienne supprimera les fichiers de replay qui n'ont plus de ligne, après 24 h. Vérifiez avant de la laisser tourner. La restauration d'une seule organisation n'est pas outillée.`,
    },
    {
      id: 'exploitation',
      title: 'Tâches planifiées et supervision',
      body: `Quatre tâches tournent dans l'application, chaque jour, à l'heure du serveur. Avec plusieurs réplicas, un seul exécute chaque tâche.

- **02:30**, \`retention\` : partitions d'événements, suppression des données hors rétention, fichiers de replay, journal de consentement, organisations dont le délai de grâce est écoulé.
- **03:00**, \`reconcile\` : fichiers S3 sans ligne et lignes sans fichier.
- **03:45**, \`metering\` : compare les compteurs d'usage aux données stockées ; un écart de plus de 1 % lève un avertissement.
- **04:15**, \`backup\` : la sauvegarde ci-dessus.

Supervision :
- Un moniteur HTTP (Uptime Kuma par exemple) sur \`/readyz\`.
- Des alertes d'espace disque sur le volume \`db-data\` et sur le bucket.
- Les journaux du conteneur \`app\` sont en JSON.
- **\`/metrics\`** (Prometheus) : avec \`METRICS_TOKEN\`, il faut l'en-tête \`Authorization: Bearer <jeton>\`. Sans jeton, l'accès est limité à une connexion directe depuis un réseau privé, sans en-tête \`X-Forwarded-For\` : le trafic passé par Traefik reçoit 404. Faites scraper \`app:3000/metrics\` sur le réseau interne, jamais par le domaine public.`,
    },
  ],
  related: ['projets-et-cles', 'rgpd-et-retention', 'securite-compte', 'sso-organisation'],
};

export default guide;
