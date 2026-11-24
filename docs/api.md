# API et MCP

Deux façons de piloter un projet SheepTrack sans passer par le dashboard : l'API REST `/api/v1` et le serveur MCP `/mcp`. Les deux s'authentifient avec une clé privée du projet (`sk_…`) et partagent les mêmes portées, la même isolation entre organisations et le même journal d'audit.

Guide utilisateur : « Utiliser l'API » et « Connecter un assistant IA (MCP) » dans `/help`.

## Authentification

```bash
curl -H "Authorization: Bearer sk_…" https://votre-instance/api/v1/projects
```

- Une clé est créée dans Paramètres > Clés (rôle administrateur) ; le secret n'est montré qu'une fois, seule son empreinte sha256 est stockée.
- Elle est liée à un projet. Un identifiant d'un autre projet ou d'une autre organisation répond 404, jamais 403.
- Elle n'atteint jamais les routes d'administration (`MinRole('admin')` ou plus), ni celles qui demandent une session (`NoTenant`).
- Révocation et renouvellement : effet immédiat.

## Portées

| Portée | Donne |
|---|---|
| `read` | lecture de tous les domaines |
| `write` | écriture dans tous les domaines (sans lecture) |
| `<domaine>:read`, `<domaine>:write` | un seul domaine |
| `sourcemaps` | `POST /api/v1/sourcemaps` |
| `export` | définie, mais aucune route ne la demande aujourd'hui |

Domaines : `analytics` (événements, analyses, heatmaps, temps réel), `flags`, `experiments`, `errors`, `sessions` (replays, commentaires, résumés IA), `cohorts`, `dashboards` (avec les annotations).

- `write` n'implique pas `read`, ni `<domaine>:write` le `<domaine>:read`.
- Une route sans domaine (le projet, les liens de partage) n'accepte que `read` et `write`.
- Une clé qui peut écrire quelque part agit comme un `member` ; une clé en lecture seule comme un `viewer`. Les flags de production restent réservés aux administrateurs.
- Le domaine d'une route vient de `@Resource('…')` sur son contrôleur (`apps/server/src/auth/decorators.ts`), la table des portées de `apps/server/src/auth/scopes.ts`. Une route sans `@Resource` ne s'ouvre pas aux portées par domaine.
- Une portée manquante répond 403 : `API key lacks scope "flags:write" (or "write")`.

## Limite de débit

Seau de jetons par clé (en mémoire, un seul processus) : `API_RATE_PER_SECOND` (10) et `API_RATE_BURST` (50). Les sessions du dashboard (cookie) ne sont pas limitées ici.

Chaque réponse porte `RateLimit-Limit`, `RateLimit-Remaining` et `RateLimit-Reset` (secondes avant réserve pleine). Au-delà : 429, `Retry-After` en secondes, même corps d'erreur que les autres. Un appel refusé pour portée manquante consomme un jeton.

`/mcp` est hors de ce seau : il a sa propre limite (5 requêtes par seconde, réserve de 20, par clé). `POST /api/v1/sourcemaps` a un seau à part, plus large (`API_UPLOAD_RATE_PER_SECOND` 50, `API_UPLOAD_RATE_BURST` 500, `@RateTier('uploads')`), parce qu'une CI envoie des centaines de fichiers d'un coup avec le CLI, qui ne réessaie pas sur 429. La taille maximale (50 Mo par fichier) et l'audit restent. Comme chaque fichier est gardé en mémoire avant traitement, un plafond d'envois simultanés par instance (`SOURCEMAP_UPLOAD_CONCURRENCY`, 8 par défaut, soit au plus 400 Mo de tampons) dont 4 au plus par clé (`SOURCEMAP_UPLOAD_PER_KEY`, pour qu'un locataire ne prenne pas tout le lot) les fait attendre leur tour ; la lecture du corps d'un envoi est coupée au-delà de `SOURCEMAP_UPLOAD_TIMEOUT_MS` (120 s), ce qui libère sa place (un client qui envoie le corps octet par octet ne la garde pas) ; une fois le fichier reçu, l'écriture S3 et les appels à la base vont à leur terme et la place reste prise jusque-là, sans délai propre ; au-delà de 256 en attente sur l'instance, ou de 32 en attente pour une même clé, 429 avec `Retry-After` ; un envoi dont le client est parti pendant l'attente est abandonné sans être lu. Un locataire peut encore occuper 4 des 8 places pendant le délai : la limite par clé réduit le risque, elle ne l'annule pas. Pas encore de quota d'octets par release.

## Pagination

Les listes qui peuvent grossir se lisent par curseur : `limit` et `cursor`, la réponse contient `nextCursor` (`null` sur la dernière page).

| Route | Liste | `limit` (défaut, max) |
|---|---|---|
| `GET /projects/{id}/events` | `events` | 50, 200 |
| `GET /projects/{id}/sessions` | `items` | 50, 100 |
| `GET /projects/{id}/issues` | `items` | 50, 200 |

Un curseur invalide ou une `limit` hors bornes répond 400. Les curseurs de sessions sont liés au tri demandé. La liste des flags garde son corps en tableau (compatibilité) : elle rend 500 flags au plus par page (`limit` de 1 à 500), et quand il en reste, le curseur de la page suivante est dans l'en-tête `X-Next-Cursor` (absent sur la dernière page ; à renvoyer en `cursor`). Les listes de cohortes, expériences et tableaux de bord sont rendues en entier ; les membres d'une cohorte se lisent par `limit` et `offset`. Le dashboard consomme les mêmes formes, qui ne changent pas.

## Erreurs

```json
{ "statusCode": 403, "message": "API key lacks scope \"flags:write\" (or \"write\")", "error": "Forbidden" }
```

400 corps ou paramètre invalide (`message` peut être une liste), 401 clé absente ou révoquée, 403 portée ou rôle insuffisant, 404 inconnu ou d'un autre projet, 429 débit.

## Spécification OpenAPI

- `GET /api/v1/openapi.json` (et `/api/docs-json`) : public, sans clé.
- `/api/docs` : interface Swagger.

Elle est construite au démarrage (`apps/server/src/openapi/public-spec.ts`) à partir des routes Nest et ne garde que celles qu'une clé atteint : ni `@Public`, ni `@NoTenant`, ni `MinRole('admin')`, uniquement sous `/api/v1/projects` et `/api/v1/sourcemaps`. Chaque opération a :

- un `operationId` stable (`flagsList` pour `FlagsController.list`) ;
- un résumé (`@ApiOperation`, sinon `apps/server/src/openapi/summaries.ts`) ;
- `x-required-scopes` : la liste des portées acceptées, l'une suffit ;
- les réponses 400, 401, 403, 404 et 429 communes (schéma `ApiError`) et les en-têtes `RateLimit-*`.

Les corps de requête viennent des DTO (`@ApiProperty`). **Les corps de réponse ne sont pas typés** : le build est un `tsc` simple, sans le plugin Swagger du CLI Nest, qui les déduirait des types de retour. Pour typer une réponse, ajouter `@ApiOkResponse({ type: … })` sur la route.

### Garde-fous

`apps/server/src/e2e/openapi.e2e.ts` échoue si une opération n'a pas de résumé, si un identifiant n'est pas unique ou en camelCase, si une route d'administration apparaît, si une portée annoncée n'existe pas, si un GET listé est refusé par le garde à une clé `read`, ou si la liste diffère de `apps/server/openapi/operations.txt`.

Ce fichier est l'instantané du contrat : renommer une méthode de contrôleur change son `operationId`, ce qui casse les clients générés. Après un changement voulu, relire le diff puis le réécrire :

```bash
UPDATE_OPENAPI=1 pnpm --filter @sheeptrack/server test:e2e
```

### Types TypeScript

```bash
npx openapi-typescript https://votre-instance/api/v1/openapi.json -o sheeptrack.d.ts
```

Cette commande ne produit que des déclarations de types, pas un client : les appels se font avec `fetch` ou un client d'exécution de votre choix (par exemple `openapi-fetch`, qui lit ces types). Aucun client SheepTrack n'est publié.

## Compatibilité

`/api/v1` ne change que de façon compatible :

- permis : nouvelles routes, nouveaux champs optionnels en entrée, nouveaux champs en sortie, nouvelles valeurs d'énumération documentées comme ouvertes, nouvelles portées ;
- interdit dans `/api/v1` : retirer ou renommer une route, un champ ou une portée, rendre un champ obligatoire, changer un type ou le sens d'un champ, resserrer une validation.

Un changement incompatible sort en `/api/v2`. L'ancienne route annonce sa fin avec `Deprecation: @<horodatage Unix>` (RFC 9745, la date à partir de laquelle elle est dépréciée) et `Sunset: <date HTTP>` au moins six mois à l'avance, et l'opération passe `deprecated: true` dans la spécification. Les routes hors spécification (celles du dashboard) ne sont pas garanties.

Les clients doivent ignorer les champs inconnus.

## Serveur MCP

`POST /mcp`, Streamable HTTP sans état (un `McpServer` par requête), clé privée dans `Authorization: Bearer`. Désactivé par défaut, activé par un administrateur dans Paramètres > Agents IA (MCP).

Ce qu'une clé voit dépend de trois choses : la liste d'outils cochée du projet, l'interrupteur « Autoriser les écritures » et ses portées.

| Outil | Domaine | Écriture | Par défaut |
|---|---|---|---|
| `get_project_overview`, `list_events`, `query_trends`, `query_funnel`, `query_retention`, `query_paths`, `install_check` | analytics | non | oui |
| `list_errors` | errors | non | oui |
| `list_flags` | flags | non | oui |
| `get_experiment_results` | experiments | non | oui |
| `list_cohorts` | cohorts | non | oui (nouveaux projets) |
| `list_dashboards`, `list_annotations` | dashboards | non | oui (nouveaux projets) |
| `summarize_session` | sessions | non (coûte un appel au modèle) | non |
| `toggle_flag`, `set_flag_rollout` | flags | oui | non |
| `set_issue_status` | errors | oui | non |
| `create_annotation` | dashboards | oui | non |

`toggle_flag` demande `active` (`true` ou `false`) : l'appel fixe l'état voulu au lieu de l'inverser, donc un agent qui le relance après un délai d'attente n'annule pas sa propre action. (La route REST `POST /flags/{id}/toggle` garde son comportement : sans `active`, elle inverse.)

Les listes qui peuvent être coupées renvoient `{ items, truncated }` au lieu d'un tableau nu, pour que l'agent sache qu'il en manque : `list_errors` (25 par défaut, 100 au plus) et `list_flags` (500 par page) ajoutent `nextCursor`, à repasser en `cursor` ; `list_annotations` (1000 notes au plus) passe `truncated` à `true` dès que la réponse est pleine, et on la relit avec `dateFrom` réglé sur le `ts` de la dernière note.

Un outil de lecture est proposé si la clé a `read` ou `<domaine>:read`, un outil d'écriture si l'interrupteur du projet est actif et que la clé a `write` ou `<domaine>:write`. Le point d'entrée `/mcp` accepte une clé qui a une portée de lecture ou d'écriture sur n'importe quel domaine (`flags:write` seule suffit : elle reçoit les outils d'écriture de ce domaine si le projet les autorise) ; `export` ou `sourcemaps` seules sont refusées.

Les trois nouveaux outils de lecture sont dans le défaut des projets créés après la migration `20261123000000_mcp_more_tools`. **Les projets existants gardent leur liste** : un administrateur coche les nouveaux outils.

**Ressources** : `sheeptrack://guide` (ce que contiennent les données, ce qui n'est jamais renvoyé, les outils de la clé) et `sheeptrack://events` (noms d'événements des 7 derniers jours : mêmes données que `list_events`, donc proposée seulement si cet outil est coché et que la clé a `analytics:read` ou `read`).

**Prompts** : `weekly_digest`, `investigate_errors`, `review_funnel`, proposés seulement si les outils qu'ils utilisent sont autorisés.

### Règle données personnelles

Rien de ce que SheepTrack mesure ne sort par MCP à l'échelle d'une personne : agrégats et configuration seulement. Les textes libres que l'équipe a elle-même saisis (noms de cohortes, de tableaux de bord et de flags, titres de widgets, annotations) sont renvoyés tels qu'écrits, après retrait des formes d'identifiants (e-mails, UUID, jetons, IP, longs nombres). Les autres identifiants (`CUST-48217`, `user_123456`) et les noms de personnes ne sont pas détectés : ne les mettez pas dans ces textes.

Les chemins de pages (`get_project_overview` : `pages` et `entryPages` ; `query_paths` : entrées, sorties, transitions, nœuds et liens) sont masqués avant de sortir : seuls les mots de route courants sont gardés (`/pricing`, `/products/:param`), tout autre segment, le premier compris, devient `:param` (`/u/jane-doe` donne `/:param/:param`), sans paramètres de requête. Même règle que les résumés de session (`cleanUrl` de `replay-ai/timeline.ts`, appliquée par `mcp/mask.ts`). Les lignes qui deviennent identiques sont additionnées (les visiteurs d'une ligne fusionnée peuvent compter deux fois quelqu'un qui a vu plusieurs de ses pages, sans dépasser le total du projet). Les noms d'écran mobiles sont gardés, sans les formes d'identifiants. L'API REST renvoie toujours les chemins tels que mesurés.

Les noms d'événements (`list_events`, `sheeptrack://events`) sont renvoyés tels qu'envoyés par l'application, sans filtre : ils servent de clés dans les autres outils, un nom filtré ne retrouverait plus rien. Un nom d'événement ne doit donc pas contenir de nom de personne ni d'identifiant (c'est aussi la règle du SDK : `event.name` décrit une action, les valeurs vont dans les propriétés).

Exception : `summarize_session` (désactivé par défaut, à cocher) renvoie un contenu qui décrit une session précise (intention, issue, points de friction, étapes de reproduction). Il est construit à partir d'événements déjà anonymisés et passe par le même filtre de formes d'identifiants, mais il reste propre à une session.

- cohortes : nom, type, taille (ni règles, qui contiennent des valeurs de propriétés, ni membres) ;
- tableaux de bord : titre et type de chaque widget, jamais les paramètres (filtres sur des valeurs de propriétés) ;
- annotations : texte libre, passé par le filtre de formes d'identifiants de `replay-ai/timeline.ts` ;
- pas de liste de sessions ni de personnes, pas de replays, pas de règles de ciblage des flags, pas d'occurrences d'erreurs.

Toute nouvelle sortie MCP passe par une fonction de mise en forme de `apps/server/src/mcp/tools.ts` (`*View`) et reçoit un test dans `mcp.test.ts`. Les écritures passent par les services de l'API, sont journalisées dans l'audit au nom de la clé (`api_key:<id>`) et respectent les mêmes règles de rôle.

### Pas de pont stdio

Claude Code et Cursor parlent HTTP. Claude Desktop passe par `mcp-remote`. Une sous-commande `sheeptrack mcp` dans le CLI n'apporterait rien de plus et obligerait à republier `@sheeptrack/cli` : non fait.
