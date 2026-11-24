import type { Guide } from '../../guide.model';

const fence = '```';

const guide: Guide = {
  slug: 'utiliser-l-api',
  category: 'install',
  title: 'Utiliser l\'API',
  summary: 'Appelez SheepTrack depuis un script ou un serveur avec une clé privée : authentification, portées par domaine, limites de débit, pagination et spécification OpenAPI.',
  sections: [
    {
      id: 'authentification',
      title: 'S\'authentifier',
      body: `L'API est à l'adresse \`/api/v1\` de votre instance. Chaque appel porte une clé privée du projet (\`sk_…\`, créée dans [Paramètres > Clés](/settings/keys)) dans l'en-tête \`Authorization\` :

${fence}bash
curl -H "Authorization: Bearer sk_…" https://votre-instance/api/v1/projects
${fence}

Une clé est liée à un projet et ne voit que lui : un identifiant d'un autre projet répond 404, comme s'il n'existait pas. Une clé révoquée répond 401 tout de suite.

Les routes d'administration (clés, membres, réglages du projet, consentement, facturation, organisation) ne sont jamais accessibles avec une clé.`,
    },
    {
      id: 'portees',
      title: 'Portées',
      body: `Une clé a une ou plusieurs portées :

- \`read\` lit tous les domaines, \`write\` y écrit (sans lire : donnez les deux à un script qui fait les deux) ;
- \`analytics:read\`, \`flags:write\`… limitent la clé à un domaine : \`analytics\` (événements, analyses, heatmaps, temps réel), \`flags\`, \`experiments\`, \`errors\`, \`sessions\` (replays, commentaires, résumés IA), \`cohorts\` et \`dashboards\` (avec les annotations) ;
- \`sourcemaps\` téléverse des source maps, \`export\` exporte des données.

Une clé \`flags:write\` seule peut créer et basculer des flags, mais ni les lire ni toucher aux analyses : elle reçoit 403 avec le nom de la portée qui lui manque. Les routes sans domaine (le projet lui-même, les liens de partage) n'acceptent que \`read\` et \`write\`.

Avec une portée d'écriture, la clé agit comme un membre : les flags de production restent réservés aux administrateurs.`,
    },
    {
      id: 'debit',
      title: 'Limites de débit',
      body: `Chaque clé a son propre seau : 10 requêtes par seconde, avec une réserve de 50 (valeurs par défaut de l'instance, réglables par \`API_RATE_PER_SECOND\` et \`API_RATE_BURST\`). Chaque réponse indique où vous en êtes :

- \`RateLimit-Limit\` : taille de la réserve ;
- \`RateLimit-Remaining\` : requêtes restantes ;
- \`RateLimit-Reset\` : secondes avant que la réserve soit pleine.

Au-delà, la réponse est 429 avec \`Retry-After\` (secondes). Attendez ce délai avant de réessayer. Un appel refusé pour portée manquante compte aussi. Le serveur MCP a sa propre limite, distincte, et l'envoi de source maps a un seau plus large, à part.`,
    },
    {
      id: 'pagination',
      title: 'Pagination',
      body: `Les listes qui peuvent grossir (événements, sessions, erreurs) se lisent par curseur : \`limit\` (50 par défaut, 200 au plus pour les événements et les erreurs, 100 pour les sessions) et \`cursor\`. La réponse contient \`nextCursor\`, absent (\`null\`) sur la dernière page. Repassez-le tel quel dans \`cursor\` pour la page suivante.

${fence}bash
curl -H "Authorization: Bearer sk_…" \\
  "https://votre-instance/api/v1/projects/ID/events?limit=100&cursor=…"
${fence}

Un curseur invalide ou une \`limit\` hors bornes répond 400. Les événements sont rendus dans \`events\`, les sessions et les erreurs dans \`items\`. La liste des flags reste un tableau simple, 500 flags par page au plus (\`limit\` de 1 à 500) : quand il en reste, le curseur suivant est dans l'en-tête de réponse \`X-Next-Cursor\` (absent sur la dernière page), à repasser en \`cursor\`. Les autres listes (cohortes, tableaux de bord…) restent courtes et sont rendues en entier.`,
    },
    {
      id: 'erreurs',
      title: 'Erreurs',
      body: `Une erreur a toujours le même format :

${fence}json
{ "statusCode": 403, "message": "API key lacks scope \\"flags:write\\" (or \\"write\\")", "error": "Forbidden" }
${fence}

- 400 : paramètre ou corps invalide (\`message\` peut être une liste) ;
- 401 : clé absente, mal formée ou révoquée ;
- 403 : portée manquante ou action réservée aux administrateurs ;
- 404 : ressource inconnue, ou d'un autre projet ;
- 429 : trop de requêtes, voir \`Retry-After\`.`,
    },
    {
      id: 'openapi',
      title: 'Spécification OpenAPI',
      body: `La spécification est publique, sans clé :

- \`/api/v1/openapi.json\` (le même contenu sur \`/api/docs-json\`) ;
- \`/api/docs\` : l'interface Swagger pour essayer les appels.

Elle ne décrit que ce qu'une clé peut appeler. Chaque opération a un identifiant stable (\`flagsList\`, \`analyticsTrends\`…), un résumé, les portées acceptées (\`x-required-scopes\`, l'une d'elles suffit) et les réponses d'erreur communes. Les corps de requête viennent des DTO du serveur ; les corps de réponse ne sont pas encore typés, ils sont décrits dans \`docs/api.md\` du dépôt.

Pour générer les types TypeScript : \`npx openapi-typescript https://votre-instance/api/v1/openapi.json -o sheeptrack.d.ts\`. Cela ne produit que des types : les appels se font avec \`fetch\` ou un client d'exécution de votre choix.`,
    },
    {
      id: 'compatibilite',
      title: 'Compatibilité',
      body: `\`/api/v1\` ne change que de façon compatible : nouvelles routes, champs optionnels, nouveaux champs dans les réponses. Écrivez vos clients pour ignorer les champs inconnus.

Un changement incompatible sort en \`/api/v2\`. L'ancienne route annonce sa fin par les en-têtes \`Deprecation\` et \`Sunset\` au moins six mois avant sa suppression.`,
    },
  ],
  related: ['projets-et-cles', 'connecter-un-assistant-ia', 'installer-avec-un-agent'],
};

export default guide;
