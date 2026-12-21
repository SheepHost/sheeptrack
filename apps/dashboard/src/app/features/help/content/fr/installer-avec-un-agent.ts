import type { Guide } from '../../guide.model';

const fence = '```';

const guide: Guide = {
  slug: 'installer-avec-un-agent',
  category: 'install',
  title: 'Installer avec un agent IA',
  summary: 'Laissez Claude Code, Cursor ou un autre agent de code installer et vérifier SheepTrack dans votre projet.',
  sections: [
    {
      id: 'le-prompt',
      title: 'Copier le prompt',
      body: `Sur [Paramètres > Installation](/settings/install), section **Prompts pour agents IA**, cliquez sur **Copier** dans la carte **Installer SheepTrack**, puis collez-le dans votre agent de code ouvert sur le dépôt du site.

Le prompt contient déjà la clé publique et l'adresse de votre instance. Il demande à l'agent de :

- lire le guide d'intégration de l'instance, \`/llms.txt\` ;
- détecter la stack (HTML, React, Next.js, Angular, Vue, Astro, SvelteKit, Android) et installer le SDK avec le gestionnaire de paquets du projet ;
- appeler \`init\` une seule fois, dans le navigateur, avec la clé et l'hôte placés dans des variables d'environnement publiques ;
- vous indiquer les adresses à autoriser, puis vérifier l'installation ;
- proposer une liste d'événements métier, sans les ajouter avant votre accord ;
- vous montrer le diff avant tout commit.`,
    },
    {
      id: 'llms-txt',
      title: 'Le guide /llms.txt',
      body: `Votre instance publie \`/llms.txt\`, un guide écrit pour les agents avec votre adresse déjà remplie : tableau de détection des stacks, commandes d'installation, noms des variables d'environnement par framework, API complète du SDK, événements réservés et conventions de nommage.

L'agent n'a pas besoin de compte : la clé publique suffit pour installer. Les origines autorisées, elles, se règlent dans le dashboard ; l'agent vous dit lesquelles ajouter.`,
    },
    {
      id: 'diagnostic',
      title: 'Le diagnostic',
      body: `Pour vérifier une installation sans navigateur, l'agent (ou vous) lance :

${fence}bash
curl "https://VOTRE-HOTE/i/v1/doctor?key=pk_xxx&origin=https://www.example.com"
${fence}

La réponse liste les contrôles avec, pour chaque échec, la correction à appliquer :

- **key** : la clé publique existe ;
- **origin** : l'origine indiquée est autorisée (sinon les navigateurs reçoivent 403) ;
- **consent** : un bandeau de consentement est publié ou non ;
- **events** : au moins un événement est arrivé.

Le diagnostic ne révèle rien de plus que ce que l'ingestion répond déjà : ni la liste des origines, ni l'heure des événements.`,
    },
    {
      id: 'relire',
      title: 'Relire ce que fait l\'agent',
      body: `Relisez le diff comme celui d'un collègue :

- \`init\` n'est appelé qu'une fois et seulement côté navigateur ;
- aucun \`track\` n'est ajouté pour les pages vues, clics ou erreurs : ils sont automatiques ;
- les événements proposés suivent la forme \`objet_action\` (\`signup_completed\`) et n'envoient aucune donnée personnelle (e-mail, nom, texte saisi) ;
- les éléments affichant des données personnelles portent \`data-pt-mask\` ou \`data-pt-block\` pour le replay.`,
    },
  ],
  related: ['prise-en-main', 'installer-sdk-web', 'evenements-personnalises'],
};

export default guide;
