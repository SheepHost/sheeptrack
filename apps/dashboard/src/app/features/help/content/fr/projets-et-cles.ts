import type { Guide } from '../../guide.model';

const guide: Guide = {
  slug: 'projets-et-cles',
  category: 'admin',
  title: 'Projets, clés et environnements',
  summary: 'Créez un projet, comprenez la clé publique et les clés privées, limitez les origines autorisées, séparez prod et dev et renouvelez les clés.',
  sections: [
    {
      id: 'projet',
      title: 'Créer un projet',
      body: `Un projet correspond à un site ou une application. Il a ses événements, ses replays, ses flags, sa bannière de consentement et sa rétention.

- 1. Dans le menu des projets en haut de page, choisissez **+ Nouveau projet** (ou **Gérer les projets…** pour ouvrir la [liste](/projects)).
- 2. Saisissez le **Nom** et l'**Adresse du site (production)** ; elle devient une origine autorisée. L'adresse de développement est facultative. Cliquez sur **Créer et installer**.
- 3. Sur la page d'installation, copiez le snippet avec **Copier le snippet** et collez-le dans le \`<head>\` de votre site.

Créer un projet demande le rôle administrateur ou propriétaire. Le plan de l'organisation peut limiter le nombre de projets (voir le guide « Consommation, quotas et plan »).

Les réglages vivent dans [Paramètres](/settings/project) : Projet, Installation, Clés, Liens de partage, Consentement, Données personnelles, Agents IA. L'onglet **Projet** contient le nom, les origines, les identifiants d'application mobile, le fuseau horaire, l'environnement par défaut, l'échantillonnage, le replay, la conservation des données et la zone dangereuse (suppression du projet).`,
    },
    {
      id: 'publique',
      title: 'La clé publique (pk_...)',
      body: `Chaque projet a une clé publique qui commence par \`pk_\`. Elle est dans le snippet, donc visible de tous les visiteurs de votre site. Elle ne sert qu'à **envoyer** des données (événements, replays, consentement) et à lire la configuration et les flags. Elle ne permet pas de lire vos analyses.

Elle n'est pas secrète. Ce qui protège le projet, ce sont les **origines autorisées**.`,
    },
    {
      id: 'origines',
      title: 'Origines autorisées',
      body: `Dans [Paramètres, Projet](/settings/project), une origine par ligne :

- \`https://www.example.com\` : cette origine exacte, avec un port si besoin (\`https://example.com:8443\`) ;
- \`https://*.example.com\` : tous les sous-domaines ;
- pas de chemin : \`https://example.com/app\` est refusé ;
- \`*\` accepte tout.

Le serveur compare l'en-tête \`Origin\` de chaque requête du navigateur. Une origine absente de la liste reçoit une erreur 403.

- **Liste vide** : tout navigateur est refusé (il envoie toujours un \`Origin\`). Seules les requêtes sans \`Origin\` passent (script serveur, \`curl\`). Pour tester en local, ajoutez \`http://localhost:5173\` (ou votre port).
- **Applications mobiles** : elles n'envoient pas d'\`Origin\`. Listez leurs identifiants (nom de package ou bundle id), un par ligne, dans **Identifiants d'application mobile** ; le SDK les envoie dans l'en-tête \`X-App-Id\`.

La vérification d'origine arrête les navigateurs d'autres sites. Un script côté serveur peut écrire n'importe quel \`Origin\`, donc ne la considérez pas comme un secret.`,
    },
    {
      id: 'privees',
      title: 'Les clés privées (sk_...)',
      body: `Les clés privées servent à appeler l'API depuis un serveur ou un script. Elles ne vont **jamais** dans un navigateur ni dans une application distribuée.

Dans [Paramètres, Clés](/settings/keys) (administrateur ou propriétaire) : **Nouvelle clé**, un nom, puis au moins un **périmètre** :

- \`read\` : lire les analytics et les sessions ;
- \`write\` : gérer les flags et la configuration ;
- \`export\` : exporter les données ;
- \`sourcemaps\` : téléverser des source maps ;
- ou, dans **Limiter à un domaine**, \`flags:read\`, \`flags:write\`, \`analytics:read\`… : la clé ne touche que ce domaine (voir le guide [Utiliser l'API](/help/utiliser-l-api)).

Le secret n'est affiché qu'**une fois**, à la création. Copiez-le tout de suite : en cas de perte, renouvelez la clé. Seule son empreinte est conservée ; le tableau montre le préfixe, la date de dernière utilisation et le statut.

Usage :

\`\`\`
curl -H "Authorization: Bearer sk_..." https://votre-instance/api/v1/projects
\`\`\`

Une clé est liée à **un projet** et ne voit que lui. Avec \`write\`, elle agit comme un membre : elle ne peut pas modifier les flags de production ni les actions réservées aux administrateurs.

- **Renouveler** : la clé reçoit un nouveau secret avec le même nom et les mêmes périmètres. L'ancien secret cesse de fonctionner tout de suite.
- **Révoquer** : la clé cesse de fonctionner tout de suite. C'est irréversible.`,
    },
    {
      id: 'rotation',
      title: 'Renouveler la clé publique',
      body: `Dans [Paramètres, Clés](/settings/keys), section **Clé publique** (administrateur ou propriétaire), cliquez sur **Renouveler la clé** et choisissez combien de temps garder la clé précédente valable. Par l'API, avec une session administrateur :

\`\`\`
POST /api/v1/projects/PROJECT_ID/rotate-public-key
{ "overlapDays": 7 }
\`\`\`

L'ancienne clé continue de fonctionner pendant ce délai (0 à 30 jours, 7 par défaut ; 0 la coupe immédiatement), le temps de redéployer vos sites et vos applications. Un second renouvellement pendant ce délai supprime tout de suite la clé précédente.

À faire ensuite : mettre la nouvelle clé dans le snippet de chaque site ou application, déployer, puis vérifier que les événements arrivent. L'opération est inscrite au journal d'audit.`,
    },
    {
      id: 'environnements',
      title: 'Prod et dev',
      body: `Chaque projet sépare deux environnements, \`prod\` et \`dev\`.

- Le SDK étiquette ses événements avec son environnement : option \`environment\`, ou \`data-env="dev"\` sur la balise script. Sans option, le SDK web n'indique rien et le serveur applique l'**Environnement par défaut** du projet (\`prod\`, sauf si vous l'avez changé). Le SDK Android choisit \`dev\` pour un build débogable et \`prod\` sinon.
- Les flags existent séparément dans chaque environnement. Un flag \`dev\` ne change rien en \`prod\`.
- Dans les analyses, le filtre **Environnement** permet de voir \`prod\`, \`dev\` ou **Tous les environnements** (valeur par défaut).

Exemple : le snippet du site de test porte \`data-env="dev"\`, celui du site public ne porte rien. Vous testez un flag en \`dev\`, puis vous le recréez en \`prod\` quand il est prêt.`,
    },
  ],
  related: ['installer-sdk-web', 'equipe-et-roles', 'feature-flags', 'usage-et-plan'],
};

export default guide;
