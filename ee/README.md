# ee/ : édition entreprise

Ce dossier accueillera les modules payants de SheepTrack. Ils sont sous licence commerciale (`ee/LICENSE`, projet à faire relire par un avocat), pas sous AGPL.
Il est vide pour l'instant : aucun code n'y a été déplacé.

Candidat repéré : les résumés IA des sessions (`apps/server/src/replay-ai`). Ils dépendent du Claude Agent SDK, publié sous les conditions commerciales d'Anthropic.

Règle : le code hors de `ee/` ne doit pas importer de code de `ee/`. Il peut seulement le charger s'il est présent, pour qu'une instance AGPL fonctionne sans lui.
