import type { Guide } from '../../guide.model';

const fence = '```';

const guide: Guide = {
  slug: 'connecter-un-assistant-ia',
  category: 'install',
  title: 'Connecter un assistant IA (MCP)',
  summary: 'Donnez à Claude, Cursor ou un autre client MCP un accès en lecture à vos analyses, sans données personnelles.',
  sections: [
    {
      id: 'activer',
      title: 'Activer le serveur MCP',
      body: `Chaque projet a son serveur MCP, à l'adresse \`/mcp\` de votre instance. Il est désactivé par défaut. Un administrateur l'active dans [Paramètres > Agents IA](/settings/mcp).

Une fois activé, un assistant peut par exemple répondre à « combien d'inscriptions cette semaine par rapport à la précédente ? », « où les visiteurs abandonnent-ils le tunnel d'achat ? » ou « quelles erreurs sont apparues avec la version 2.3 ? ».`,
    },
    {
      id: 'outils',
      title: 'Choisir les outils',
      body: `Seuls les outils cochés sont proposés à l'assistant et peuvent être appelés. Par défaut, tous les outils de lecture sont cochés :

- **get_project_overview** : pages vues, visiteurs, sessions, rebond, top pages et sources ;
- **list_events** : noms des événements reçus ;
- **query_trends**, **query_funnel**, **query_retention**, **query_paths** : les mêmes analyses que dans le dashboard ;
- **list_errors** : erreurs groupées avec leur nombre et leurs versions (25 par défaut, 100 au plus) ;
- **list_flags** et **get_experiment_results** : état des feature flags et résultats des expériences ;
- **list_cohorts**, **list_dashboards**, **list_annotations** : nom et taille des cohortes (ni règles ni membres), titres des widgets des tableaux de bord (sans leurs requêtes) et notes datées posées sur les graphiques ;
- **install_check** : le diagnostic d'installation, avec la correction de chaque problème.

Les projets qui avaient encore la liste par défaut d'origine ont reçu les trois outils cohortes, tableaux de bord et notes, et les trois outils de résultats ci-dessous ; une liste modifiée par un administrateur reste telle quelle, il faut alors les cocher dans [Paramètres > Agents IA](/settings/mcp).

Trois autres outils sont cochés par défaut : **get_dashboard_results** (les résultats des widgets d'un tableau de bord, chemins de pages masqués ; un widget découpé par une propriété n'est servi que pour le navigateur, le pays, le système et la plateforme, et les widgets de corrélation et d'attribution ne sont pas disponibles), **list_heatmap_pages** et **get_heatmap** (comptages de clics et de défilement d'une page, sans élément ni visiteur). Décochez-les dans la même page si vous ne voulez pas qu'un agent lance ces analyses.

**summarize_session** (module Résumés IA des sessions) n'est jamais coché par défaut : il renvoie le résumé IA d'une session et, s'il n'y en a pas encore, en écrit un, qui compte dans la limite mensuelle de l'organisation. Cochez-le en connaissance de cause. Il faut la clé Anthropic de l'instance ; sans elle, l'assistant apprend que les résumés ne sont pas configurés.

Les outils d'écriture demandent en plus l'interrupteur **Autoriser les écritures** et une clé de portée \`write\` (ou la portée d'écriture du domaine, par exemple \`flags:write\`) :

- **toggle_flag** et **set_flag_rollout** ne touchent que les flags de développement : les flags de production restent réservés aux administrateurs, dans le dashboard. **toggle_flag** demande l'état à atteindre (\`active\` à vrai ou faux) au lieu d'inverser le flag : un assistant qui relance l'appel après un délai d'attente n'annule donc pas sa propre action ;
- **set_issue_status** résout, ignore ou rouvre une erreur ;
- **create_annotation** pose une note datée sur les graphiques, visible de toute l'équipe ;
- **create_dashboard** crée un tableau de bord, avec jusqu'à 10 graphiques : tendances, entonnoirs ou rétention. **add_dashboard_widget** ajoute un graphique à un tableau de bord existant. Un entonnoir s'enregistre comme un graphique d'entonnoir dans un tableau de bord. Les graphiques prennent les mêmes réglages que les outils d'analyse, sans filtre sur une propriété ni découpage : un assistant ne peut donc pas enregistrer un graphique qui compte les événements d'une seule personne ;
- **create_cohort** crée une cohorte à partir de règles sur les événements (« a fait purchase au moins 2 fois dans les 30 derniers jours »). Les règles sur les traits des personnes et les listes fixes de visiteurs restent dans le dashboard ;
- **create_flag** crée un flag de développement, éteint sauf si l'assistant l'allume. Les flags de production et les règles de ciblage restent réservés aux administrateurs.

Créer deux fois un tableau de bord ou une cohorte en donne deux copies : l'assistant a pour consigne de vérifier la liste avant de réessayer après un délai d'attente. La clé d'un flag est unique : un deuxième flag avec la même clé est refusé.

Chaque écriture est inscrite au journal d'audit, au nom de la clé.`,
    },
    {
      id: 'cle',
      title: 'Créer une clé dédiée',
      body: `L'assistant s'authentifie avec une clé privée du projet (\`sk_…\`), envoyée dans l'en-tête \`Authorization: Bearer\`. Cliquez sur **Créer une clé pour l'agent** : la clé est en lecture seule, ou en lecture et écriture si les écritures sont autorisées. Le secret ne s'affiche qu'une fois.

Une clé peut être limitée à un domaine : avec \`flags:read\`, l'assistant ne voit que les outils des flags. Voir le guide [Utiliser l'API](/help/utiliser-l-api) pour la liste des portées.

Utilisez une clé par assistant : pour couper l'accès, révoquez-la dans [Paramètres > Clés](/settings/keys). Les autres intégrations continuent de fonctionner.`,
    },
    {
      id: 'configurer',
      title: 'Configurer le client',
      body: `La page affiche la configuration prête à copier, avec l'adresse de votre instance et la clé créée. Pour Claude Code :

${fence}bash
claude mcp add --transport http sheeptrack https://VOTRE-HOTE/mcp --header "Authorization: Bearer sk_…"
${fence}

Pour Cursor et les clients qui acceptent une adresse HTTP, le bloc JSON \`mcpServers\` contient \`url\` et \`headers\`. Claude Desktop passe par la passerelle \`mcp-remote\` (lancée avec \`npx\`) : copiez le bloc **Claude Desktop** dans son fichier de configuration.`,
    },
    {
      id: 'ressources',
      title: 'Ressources et prompts',
      body: `Au-delà des outils, le serveur propose deux ressources et trois prompts, que les clients MCP affichent dans leurs menus :

- la ressource **sheeptrack://guide** explique à l'assistant ce que contiennent les données, ce qui n'est jamais renvoyé et quels outils sa clé peut appeler ;
- la ressource **sheeptrack://events** donne les noms des événements des 7 derniers jours (mêmes données que \`list_events\` : elle demande que cet outil soit coché et la portée \`read\` ou \`analytics:read\`) ;
- les prompts **weekly_digest** (bilan de la semaine), **investigate_errors** (classer les erreurs ouvertes) et **review_funnel** (analyser un entonnoir) ne sont proposés que si les outils dont ils se servent sont cochés.`,
    },
    {
      id: 'confidentialite',
      title: 'Ce que l\'assistant ne voit pas',
      body: `Le serveur ne renvoie que des chiffres agrégés et la configuration du projet :

- jamais d'identifiant de personne, d'e-mail, de propriété de personne ni d'adresse IP ;
- jamais de contenu de replay ;
- pas de règles de ciblage des flags (elles peuvent contenir des e-mails ou des listes d'identifiants) ;
- les erreurs sont listées sans les occurrences, donc sans utilisateur ni session ;
- les chemins de pages sont masqués : seuls les mots de route courants sont gardés (\`/pricing\`, \`/products/:param\`), et tout autre segment, comme un nom d'utilisateur ou un jeton dans une URL, devient \`:param\`. Cela ne vaut que pour l'assistant : le dashboard et l'API montrent les chemins tels que mesurés.

Les textes libres que votre équipe a saisis (noms de cohortes, de tableaux de bord et de flags, annotations) sont renvoyés tels qu'écrits, après retrait des e-mails, UUID, longues chaînes hexadécimales, jetons, longs nombres et adresses IP. Les autres identifiants (comme CUST-48217 ou user_123456) ne sont pas retirés. Ni les identifiants ni les noms de personnes ne sont reconnus : évitez d'en mettre dans ces textes. Les noms d'événements sont renvoyés tels que l'application les a envoyés, sans filtre, car les autres outils s'en servent comme clés : ils décrivent une action (\`signup_completed\`), jamais une personne.

Les listes qui peuvent être coupées (erreurs, flags, annotations) répondent avec \`items\` et un indicateur \`truncated\`, plus un \`nextCursor\` pour les erreurs et les flags : l'assistant sait quand il manque des éléments et peut demander la page suivante.

L'isolation entre organisations est la même que pour l'API : une clé ne voit que son projet. Le débit est limité par clé.`,
    },
  ],
  related: ['installer-avec-un-agent', 'projets-et-cles', 'feature-flags'],
};

export default guide;
