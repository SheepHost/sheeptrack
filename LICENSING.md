# Licences de SheepTrack

SheepTrack suit un modèle « open core » : le cœur est sous licence libre, les modules entreprise sont sous licence commerciale.

- **Serveur, tableau de bord et lecteur de replay** (`apps/server`, `apps/dashboard`, `packages/player`) : GNU AGPL v3 (`LICENSE`, texte officiel de gnu.org).
  Une instance modifiée et ouverte à des utilisateurs par le réseau doit leur donner accès à son code source.
- **SDK et outils posés chez les clients** (`packages/sdk-web`, `packages/cli`, `packages/protocol`, `sdks/android`) : MIT.
  Ils s'intègrent dans des sites et des applications fermés sans contrainte de licence.
- **Dossier `ee/`** : licence commerciale SheepTrack (`ee/LICENSE`). Usage en production réservé aux abonnés.
- **Nom et logo** : « SheepTrack » et le logo ne sont pas couverts par ces licences. Un fork doit changer de nom et de logo.

Les dépendances tierces restent sous leur propre licence. La CI vérifie qu'elles sont permissives (job « licences permissives uniquement »).

## Contributions

Les contributions extérieures passeront par un accord de contribution (CLA). Il permettra de publier le code contribué sous AGPL et sous la licence commerciale.
Le texte du CLA n'est pas encore rédigé : en attendant, les contributions extérieures ne sont pas acceptées.

Statut : ces fichiers posent le cadre. Le dépôt est encore privé, et `ee/LICENSE` est un projet à faire relire par un avocat.
