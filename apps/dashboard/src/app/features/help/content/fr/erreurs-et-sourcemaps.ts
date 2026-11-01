import type { Guide } from '../../guide.model';

const guide: Guide = {
  slug: 'erreurs-et-sourcemaps',
  category: 'replay',
  title: 'Erreurs et source maps',
  summary: 'Suivre les erreurs regroupées par problème, gérer leur statut et lire des piles lisibles grâce aux source maps et au mapping Android.',
  sections: [
    {
      id: 'grouping',
      title: 'Comment les erreurs sont regroupées',
      body: `Chaque erreur capturée par le SDK est un événement \`$error\`. Le serveur les regroupe en **problèmes** (issues) grâce à une **empreinte** :

- si le SDK en envoie une, elle est utilisée. Le SDK web la calcule à partir du type d'erreur, du message (chiffres neutralisés) et des premières lignes de la pile ; le SDK Android à partir de la classe et de la première ligne de la pile ;
- sinon, le serveur la calcule à partir du type, du message et de la première ligne de la pile (chiffres, adresses mémoire et paramètres d'URL neutralisés).

Résultat : « Cannot read properties of undefined » survenue 400 fois à des endroits identiques est un seul problème avec 400 occurrences. Le regroupement se fait sur la pile **telle qu'elle a été capturée**, avant toute désobfuscation.

Le SDK web capture les erreurs non gérées et les promesses rejetées, 20 par chargement de page au plus. Le message est limité à 500 caractères et la pile à 4 000.`,
    },
    {
      id: 'triage',
      title: 'Trier les problèmes',
      body: `[Erreurs](/errors) liste les problèmes, 25 par page. Par défaut, vous voyez ceux à traiter (Ouvertes et en régression).

- **Statut** : Ouvertes (ouvertes + régressions), Résolues, Ignorées, Toutes.
- **Trier par** : Dernière occurrence, Première occurrence, Occurrences.
- **Rechercher** : texte contenu dans le titre (\`Type: message\`).
- La période en haut de page filtre sur la dernière occurrence ; le filtre « Version de l'app » ne garde que les problèmes vus sur cette version.

Ouvrez un problème pour voir ses dernières occurrences (30 au plus : date, utilisateur, version, message, pile, page) et les sessions concernées. « Voir le replay » ouvre la session au moment de l'erreur, pour les sessions enregistrées.

Statuts :
- **Ouverte** : à traiter.
- **Résolue** (bouton « Marquer résolue ») : corrigée. Le problème mémorise la version corrigée, par défaut la dernière version où l'erreur a été vue.
- **Régression** : un problème résolu qui se reproduit sur une version plus récente que celle de la correction. Il revient dans la liste « Ouvertes ».
- **Ignorée** : ne vous intéresse pas. « Rouvrir » le remet à Ouverte.`,
    },
    {
      id: 'regression',
      title: 'Règle de régression',
      body: `Après « Marquer résolue », une nouvelle occurrence rouvre le problème (statut **Régression**) seulement si sa version est **strictement supérieure** à la version de la correction. Les versions sont comparées comme des suites de nombres (\`1.4.10\` est après \`1.4.9\`) ; ce qui suit un tiret est ignoré.

- Utilisateurs encore sur l'ancienne version : le problème reste résolu.
- Occurrence sans version, ou problème résolu sans version enregistrée : la moindre occurrence rouvre le problème.

Pour que cela marche, le SDK doit envoyer sa version : option \`release\` du SDK web, \`versionName\` pour Android.`,
    },
    {
      id: 'web',
      title: 'Piles lisibles : source maps web',
      body: `Une application web minifiée envoie des piles du type \`app-1a2b.js:1:48213\`. Téléversez les source maps de chaque version pour les lire.

1. Générez les fichiers \`.map\` dans votre build.
2. Dans [Paramètres > Clés](/settings/keys), créez une clé privée avec le droit « Téléverser des source maps ». Elle est liée à un projet. Copiez son secret : il n'est affiché qu'une fois.
3. Initialisez le SDK avec la même version que celle que vous téléversez : \`init('pk_...', { host, release: '1.4.2' })\`.
4. Depuis le dossier du build, lancez la CLI du dépôt (\`packages/cli\`, Node 20 ou plus) :

\`\`\`
export SHEEPTRACK_URL=https://votre-serveur
export SHEEPTRACK_API_KEY=sk_...
node packages/cli/bin/sheeptrack.mjs sourcemaps upload --release 1.4.2 --dir dist
\`\`\`

\`--dir\` parcourt le dossier et ses sous-dossiers à la recherche des \`*.map\` (en ignorant \`node_modules\` et \`.git\`) ; les noms sont conservés relativement au dossier. \`--url\` et \`--key\` remplacent les variables d'environnement. La commande téléverse 4 fichiers en parallèle, affiche chaque fichier envoyé et retourne une erreur si l'un échoue.

Au chargement d'un problème, la pile est réécrite avec les fichiers d'origine, lignes et noms de fonctions. Le bouton « Voir la stack brute » montre la pile capturée. Si aucune source map n'existe pour cette version, un message l'indique.

La désobfuscation se fait à l'affichage : vous pouvez téléverser les cartes **après** les erreurs, elles s'appliquent aux occurrences déjà reçues de cette version. Renvoyer un fichier du même nom le remplace.`,
    },
    {
      id: 'android',
      title: 'Piles lisibles : mapping.txt Android',
      body: `Une application Android compilée avec R8 ou ProGuard envoie des piles obfusquées (\`at a.b.c(SourceFile:12)\`). Téléversez le fichier de correspondance de chaque version.

\`\`\`
node packages/cli/bin/sheeptrack.mjs sourcemaps upload --release 1.0 --file app/build/outputs/mapping/release/mapping.txt
\`\`\`

\`--file\` accepte un \`mapping.txt\` (téléversé sous ce nom) ; on peut le combiner avec \`--dir\`. Même clé « Téléverser des source maps » que pour le web. Le serveur retrouve alors les noms de classes, méthodes et numéros de ligne d'origine.

Attention : le SDK Android envoie comme version \`versionName(versionCode)\`, par exemple \`1.0(1)\`. Or le téléversement n'accepte que les lettres, chiffres et les caractères \`_ . + @ -\` (100 caractères au plus) et refuse les parenthèses. À ce jour, la \`release\` d'une erreur Android n'a donc pas de forme téléversable à l'identique : vérifiez ce point avant de compter sur la désobfuscation Android.`,
    },
    {
      id: 'limits',
      title: 'Pièges et limites',
      body: `- Chaque fichier fait 50 Mo au plus. Seuls les fichiers \`*.map\` (source map version 3) et \`mapping.txt\` sont acceptés.
- La \`release\` du téléversement doit être exactement celle des erreurs (option \`release\` du SDK web ; à défaut, la version de l'application).
- Pour un fichier JavaScript, la carte est choisie par nom de chemin : \`assets/app-1a2b.js.map\` pour une pile qui cite \`.../assets/app-1a2b.js\`. Gardez les noms de fichiers du build.
- Le regroupement n'utilise pas la pile désobfusquée : sur du code minifié, deux erreurs différentes de même type et de même message peuvent se retrouver dans le même problème.
- L'API (\`GET /api/v1/projects/:projectId/sourcemaps\`) liste les versions téléversées ; l'interface n'a pas d'écran pour cela.
- Les occurrences détaillées viennent des événements \`$error\` : elles disparaissent avec la conservation des événements du projet (395 jours par défaut).`,
    },
  ],
  related: ['replays', 'projets-et-cles', 'installer-sdk-web', 'installer-android'],
};

export default guide;
