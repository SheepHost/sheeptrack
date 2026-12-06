# Licences de SheepTrack

SheepTrack suit un modèle « open core » : le cœur est sous licence libre, les modules entreprise sont sous licence commerciale.

- **Serveur, tableau de bord et lecteur de replay** (`apps/server`, `apps/dashboard`, `packages/player`) : GNU AGPL v3 (`LICENSE`, texte officiel de gnu.org).
  Une instance modifiée et ouverte à des utilisateurs par le réseau doit leur donner accès à son code source.
- **SDK et outils posés chez les clients** (`packages/sdk-web`, `packages/cli`, `packages/protocol`, `sdks/android`) : MIT.
  Ils s'intègrent dans des sites et des applications fermés sans contrainte de licence.
- **Dossier `ee/`** : licence commerciale SheepTrack (`ee/LICENSE`). Usage en production réservé aux abonnés.
- **Qui paie quoi.**
  - *Libre et gratuit* (AGPL ou MIT) : tout le cœur, auto-hébergé ou non. Analytics, replay, flags, expériences, cohortes, tableaux de bord, API, MCP, SDK. Aucune clé de licence n'est demandée pour s'en servir.
  - *Payant* : les modules `ai_replay`, `extended_replay`, `s3_export`, `sso` et `audit_log_advanced`. Chez nous (hébergé), un module s'ajoute à l'abonnement d'une organisation. En auto-hébergé, il s'active avec une clé de licence signée (`SHEEPTRACK_LICENSE_KEY`), vérifiée hors ligne (`docs/install.md`).
  - Le code de `ai_replay` est dans `ee/` (licence commerciale). Les gardes des autres modules sont dans le cœur AGPL : le code reste lisible et modifiable, mais l'usage en production des modules payants demande l'abonnement ou la clé. Les modules `extended_replay`, `s3_export` et `audit_log_advanced` n'ont pas encore de fonction.
  - Jamais derrière une clé : la connexion des utilisateurs (y compris par un SSO déjà configuré), l'export des données d'une organisation (RGPD) et le journal d'audit de base.
- **Nom et logo** : « SheepTrack » et le logo ne sont pas couverts par ces licences. Un fork doit changer de nom et de logo.

Les dépendances tierces restent sous leur propre licence. La CI vérifie qu'elles sont permissives (job « licences permissives uniquement »).

## Contributions

Les contributions extérieures passeront par un accord de contribution (CLA). Il permettra de publier le code contribué sous AGPL et sous la licence commerciale.
Le texte du CLA n'est pas encore rédigé : en attendant, les contributions extérieures ne sont pas acceptées.

Statut : ces fichiers posent le cadre. Le dépôt est encore privé, et `ee/LICENSE` est un projet à faire relire par un avocat.
