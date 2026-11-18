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
      body: `Chaque projet a son serveur MCP, à l'adresse \`/mcp\` de votre instance. Il est désactivé par défaut. Un administrateur l'active dans [Paramètres > Agents IA (MCP)](/settings/mcp).

Une fois activé, un assistant peut par exemple répondre à « combien d'inscriptions cette semaine par rapport à la précédente ? », « où les visiteurs abandonnent-ils le tunnel d'achat ? » ou « quelles erreurs sont apparues avec la version 2.3 ? ».`,
    },
    {
      id: 'outils',
      title: 'Choisir les outils',
      body: `Seuls les outils cochés sont proposés à l'assistant et peuvent être appelés. Par défaut, tous les outils de lecture sont cochés :

- **get_project_overview** : pages vues, visiteurs, sessions, rebond, top pages et sources ;
- **list_events** : noms des événements reçus ;
- **query_trends**, **query_funnel**, **query_retention**, **query_paths** : les mêmes analyses que dans le dashboard ;
- **list_errors** : erreurs groupées avec leur nombre et leurs versions ;
- **list_flags** et **get_experiment_results** : état des feature flags et résultats des expériences ;
- **install_check** : le diagnostic d'installation, avec la correction de chaque problème.

L'outil **summarize_session** n'est pas coché par défaut : il demande un résumé IA d'une session (intention, issue, points de friction, étapes de reproduction et phases de la session) et chaque nouveau résumé coûte un appel au modèle. Générer un résumé demande une clé Claude : la clé propre à l'organisation, configurée dans **Organisation > IA**, est utilisée en priorité ; sinon, les identifiants de l'instance (\`ANTHROPIC_API_KEY\` ou \`CLAUDE_CODE_OAUTH_TOKEN\`), s'ils sont configurés. Le résumé est construit à partir des événements de la session, jamais de la vidéo : ni identifiant d'utilisateur, ni e-mail, ni valeur saisie, ni paramètre d'URL n'est envoyé au modèle ni renvoyé à l'assistant. Un résumé déjà généré est renvoyé tel quel, sauf si l'assistant demande \`regenerate\`.

Les outils d'écriture (**toggle_flag**, **set_flag_rollout**) demandent en plus l'interrupteur **Autoriser les écritures** et une clé de portée \`write\`. Ils ne touchent que les flags de développement : les flags de production restent réservés aux administrateurs, dans le dashboard. Chaque écriture est inscrite au journal d'audit, au nom de la clé.`,
    },
    {
      id: 'cle',
      title: 'Créer une clé dédiée',
      body: `L'assistant s'authentifie avec une clé privée du projet (\`sk_…\`), envoyée dans l'en-tête \`Authorization: Bearer\`. Cliquez sur **Créer une clé pour l'agent** : la clé est en lecture seule, ou en lecture et écriture si les écritures sont autorisées. Le secret ne s'affiche qu'une fois.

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
      id: 'confidentialite',
      title: 'Ce que l\'assistant ne voit pas',
      body: `Le serveur ne renvoie que des chiffres agrégés et la configuration du projet :

- jamais d'identifiant de personne, d'e-mail, de propriété de personne ni d'adresse IP ;
- jamais de contenu de replay ;
- pas de règles de ciblage des flags (elles peuvent contenir des e-mails ou des listes d'identifiants) ;
- les erreurs sont listées sans les occurrences, donc sans utilisateur ni session.

L'isolation entre organisations est la même que pour l'API : une clé ne voit que son projet. Le débit est limité par clé.`,
    },
  ],
  related: ['installer-avec-un-agent', 'projets-et-cles', 'feature-flags'],
};

export default guide;
