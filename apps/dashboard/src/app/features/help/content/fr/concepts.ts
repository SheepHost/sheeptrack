import type { Guide } from '../../guide.model';

const guide: Guide = {
  slug: 'concepts',
  category: 'start',
  title: 'Les concepts de SheepTrack',
  summary: 'Organisation, projet, clés, environnements, événements, personnes, sessions et propriétés : le vocabulaire du dashboard.',
  sections: [
    {
      id: 'organisation-et-projet',
      title: 'Organisation et projet',
      body: `Une **organisation** regroupe les membres, les projets et les limites du plan. Chaque membre a un rôle : **Propriétaire**, **Administrateur**, **Membre** ou **Lecteur**. Voir [Organisation](/organization).

Un **projet** correspond à un site ou une application. Événements, sessions, replays, flags et cohortes appartiennent à un projet et ne se mélangent pas avec ceux d'un autre. Le sélecteur de projet de l'en-tête du dashboard filtre toutes les pages.`,
    },
    {
      id: 'cles',
      title: 'Clé publique et clés privées',
      body: `Chaque projet a une **clé publique**, préfixée \`pk_\`. Elle sert à envoyer des événements depuis le SDK. Elle est visible dans le code de votre site, donc elle ne donne accès à aucune donnée. Le serveur vérifie en plus l'origine de la requête (**Origines autorisées**) ou, pour une application mobile, son identifiant (**Identifiants d'application mobile**) dans [Paramètres > Projet](/settings/project).

Les **clés privées**, préfixées \`sk_\`, se créent dans [Paramètres > Clés](/settings/keys). Elles s'utilisent côté serveur, dans l'en-tête \`Authorization: Bearer sk_…\`, pour lire ou exporter les données via l'API. Chaque clé a des périmètres (lire, gérer les flags et la configuration, exporter, téléverser des source maps). Le secret n'est affiché qu'une fois.`,
    },
    {
      id: 'environnements',
      title: 'Environnements',
      body: `Chaque événement porte un environnement, \`prod\` ou \`dev\`. Avec le SDK web, passez \`environment: 'dev'\` à \`init\` (ou \`data-env="dev"\` sur le script) ; sans rien, c'est l'**Environnement par défaut** du projet, \`prod\` sauf si vous l'avez changé. Le SDK Android choisit \`dev\` pour un build débogable et \`prod\` sinon.

Le sélecteur **Environnement** de l'en-tête filtre les pages sur \`prod\`, \`dev\` ou **Tous les environnements**. Les feature flags sont définis séparément pour chaque environnement.`,
    },
    {
      id: 'evenements-et-proprietes',
      title: 'Événements et propriétés',
      body: `Un **événement** est une action horodatée : une page vue, un clic, une erreur, ou un événement que vous nommez vous-même. Il a un nom et des **propriétés**, des paires clé-valeur.

Le SDK ajoute des propriétés automatiques à chaque événement : \`url\`, \`referrer\`, \`lang\`, \`viewport_w\`, \`viewport_h\`, \`os\`, \`browser\`, \`app_version\`, les paramètres \`utm_*\` et d'autres. Le serveur ajoute le pays ; l'adresse IP n'est pas conservée.

Les événements dont le nom commence par \`$\` sont réservés au SDK. Voir la page [Événements](/events) pour les parcourir et les filtrer.`,
    },
    {
      id: 'personnes-et-sessions',
      title: 'Personnes et sessions',
      body: `Une **personne** est identifiée par un \`distinct_id\`. Tant que vous n'identifiez pas l'utilisateur, c'est un identifiant anonyme généré par le SDK, préfixé \`anon_\`. Après \`identify\`, c'est l'identifiant que vous fournissez, et l'identifiant anonyme est rattaché à cette personne : ses événements antérieurs comptent pour elle. Une personne peut aussi avoir des propriétés de personne (traits), comme son offre.

Une **session** est une suite d'événements d'un même visiteur. Une nouvelle session démarre après 30 minutes sans activité. Les sessions se listent dans [Replays](/sessions) ; celles qui ont un replay se rouvrent dans le lecteur.`,
    },
  ],
  related: ['prise-en-main', 'identifier-utilisateurs', 'evenements-personnalises', 'projets-et-cles'],
};

export default guide;
