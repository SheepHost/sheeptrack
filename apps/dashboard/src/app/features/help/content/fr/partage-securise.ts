import type { Guide } from '../../guide.model';

const guide: Guide = {
  slug: 'partage-securise',
  category: 'privacy',
  title: 'Partage sécurisé de replays',
  summary: 'Donnez un accès en lecture seule à un replay par un lien qui expire, et révoquez-le quand il ne sert plus.',
  sections: [
    {
      id: 'creer',
      title: 'Créer un lien de partage',
      body: `- 1. Ouvrez une session depuis [Replays](/sessions).
- 2. Cliquez sur **Partager**.
- 3. Dans **Expire après**, choisissez 1, 7 ou 30 jours (7 par défaut).
- 4. Cliquez sur **Créer le lien**, puis copiez-le.

Le lien n'est affiché **qu'une fois**. SheepTrack ne conserve qu'une empreinte du jeton : si vous perdez le lien, créez-en un autre.

Les rôles membre, administrateur et propriétaire peuvent créer un lien. Un lecteur peut voir la liste des liens du projet, sans les jetons.

Le lien a la forme \`https://votre-instance/share/JETON\`. La personne qui l'ouvre n'a pas besoin de compte : elle voit une page « Lecture seule » avec la mention « Expire le ... ».`,
    },
    {
      id: 'mot-de-passe',
      title: 'Mot de passe, moment de départ et texte pour un ticket',
      body: `Dans la fenêtre **Partager**, avant **Créer le lien** :

- **Commencer à 1:23** (la position actuelle du replay) : activé par défaut quand le replay n'est pas à 0:00. La page partagée s'ouvre à ce moment. Décochez-le pour partir du début.
- **Demander un mot de passe** : saisissez au moins 8 caractères. La personne qui ouvre le lien ne voit qu'un champ de mot de passe, rien de la session (pas même sa date ni sa page) tant que le mot de passe n'est pas bon. Envoyez le mot de passe autrement que le lien, par exemple par téléphone.

Le mot de passe est enregistré sous forme chiffrée, comme ceux des comptes, et n'est plus jamais affiché. Après 10 essais faux en 15 minutes, le lien refuse tout essai jusqu'à la fin des 15 minutes, même le bon mot de passe. Une fois saisi, le mot de passe ouvre le lien pendant 12 heures dans cet onglet du navigateur.

Une fois le lien créé, **Copier un texte pour un ticket** copie quelques lignes à coller dans un ticket de support : la page, la date, le premier problème trouvé et le lien. Le mot de passe n'y figure jamais ; si le lien en a un, le texte précise qu'il est envoyé à part.

La liste de [Paramètres, Liens de partage](/settings/share) indique quels liens demandent un mot de passe. Les liens créés avant cette option continuent de fonctionner sans.`,
    },
    {
      id: 'portee',
      title: 'Ce que le lien donne accès à',
      body: `- Un lien créé depuis une session ouvre **cette session uniquement** : métadonnées, chronologie des événements (clics, erreurs, requêtes réseau, console, événements personnalisés) et replay.
- Il ne donne accès à aucune autre page du dashboard, ni à d'autres projets, ni à une action de modification.
- L'API sait aussi créer un lien de **portée projet** (\`targetKind\` à \`project\`) : il donne la liste des sessions du projet et leurs replays, en lecture seule. Le dashboard ne propose pas ce type de lien.

Le lien lit les données en direct. Si la session est supprimée, ou supprimée par la rétention, le lien ne montre plus rien. Voir le guide « RGPD et rétention des données ».

Les champs de saisie sont masqués dans les replays par défaut, mais d'autres contenus de la page peuvent s'afficher. Regardez la session avant de la partager.`,
    },
    {
      id: 'expiration',
      title: 'Expiration et accès refusé',
      body: `La durée va de 1 à 90 jours via l'API ; le dashboard propose 1, 7 et 30 jours. Un lien ne se prolonge pas : créez-en un nouveau.

Un lien inconnu, expiré ou révoqué donne la même réponse : « Ce lien n'est pas valide. Il a peut-être expiré ou été révoqué. Demandez-en un nouveau à son auteur. »

Les accès publics sont limités par adresse IP, avec un quota plus strict pour les jetons invalides. Les réponses ne sont pas mises en cache, sont exclues des moteurs de recherche et n'envoient pas de référent.`,
    },
    {
      id: 'revocation',
      title: 'Révoquer un lien',
      body: `Un lien révoqué cesse de fonctionner tout de suite.

Ouvrez [Paramètres, Liens de partage](/settings/share) : la liste montre chaque lien, sa date d'expiration et son statut (**Actif**, **Expiré** ou **Révoqué**). Cliquez sur **Révoquer** et confirmez. Un membre peut révoquer les liens qu'il a créés, un administrateur ou un propriétaire tous les liens.

Par l'API, avec une session de dashboard :

\`\`\`
GET    /api/v1/projects/PROJECT_ID/share-links            # liste : id, portée, dates, statut
DELETE /api/v1/projects/PROJECT_ID/share-links/LINK_ID    # révoque
\`\`\`

La création et la révocation sont inscrites au journal d'audit de l'[organisation](/organization), avec l'identifiant du lien et sa date d'expiration.

Bonnes pratiques :

- Choisissez la durée la plus courte qui suffit.
- Envoyez le lien à une seule personne ou à un canal restreint.
- Révoquez-le quand l'échange est terminé.`,
    },
  ],
  related: ['replays', 'rgpd-et-retention', 'equipe-et-roles', 'auto-hebergement'],
};

export default guide;
