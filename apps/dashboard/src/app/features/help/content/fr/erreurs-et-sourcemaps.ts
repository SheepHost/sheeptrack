import type { Guide } from '../../guide.model';

const guide: Guide = {
  slug: 'erreurs-et-sourcemaps',
  category: 'replay',
  title: 'Erreurs et source maps',
  summary: 'Suivre les erreurs regroupées par problème, gérer leur statut et lire des piles lisibles grâce aux source maps.',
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
- **Trier par** : Dernière occurrence, Personnes touchées, Première occurrence, Occurrences (total).
- **Rechercher** : texte contenu dans le titre (\`Type: message\`).
- La période en haut de page garde les problèmes actifs pendant la période : apparus avant sa fin, et revus depuis son début. Le nombre d'occurrences reste le total depuis la première ; le filtre « Version de l'app » ne garde que les problèmes vus sur cette version.

Ouvrez un problème pour voir ses dernières occurrences (30 au plus : date, utilisateur, version, message, pile, page) et les sessions concernées. « Voir le replay » ouvre la session au moment de l'erreur, pour les sessions enregistrées.

**Personnes touchées** compte les personnes différentes sur la période choisie, et non les occurrences : un visiteur qui tombe six fois sur la même erreur compte pour une personne. Sous le titre, la liste indique la page où l'erreur touche le plus de monde. La page d'un problème donne les cinq principales.

Quand c'est certain, une phrase dit ce que le visiteur a vu la dernière fois : bouton sur lequel il a cliqué plusieurs fois sans réponse, demande au serveur en échec (avec son code) juste avant l'erreur, ou erreur juste après un clic. Elle ne devine jamais la cause. Sur la page du problème, **Copier pour l'envoyer** met cette phrase, la page et le lien dans le presse-papiers. Les clics répétés et les demandes en échec viennent du SDK web ; sans eux, aucune phrase n'est affichée.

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
4. Depuis la racine du projet, lancez la CLI (\`@sheeptrack/cli\` sur npm, Node 20 ou plus, rien à installer) :

\`\`\`
export SHEEPTRACK_URL=https://votre-serveur
export SHEEPTRACK_API_KEY=sk_...
npx @sheeptrack/cli sourcemaps upload --release 1.4.2 --dir dist
\`\`\`

\`--dir\` parcourt le dossier et ses sous-dossiers à la recherche des \`*.map\` (en ignorant \`node_modules\` et \`.git\`) ; les noms sont conservés relativement au dossier. \`--url\` et \`--key\` remplacent les variables d'environnement. La commande téléverse 4 fichiers en parallèle, affiche chaque fichier envoyé et retourne une erreur si l'un échoue.

Au chargement d'un problème, la pile est réécrite avec les fichiers d'origine, lignes et noms de fonctions. Le bouton « Voir la stack brute » montre la pile capturée. Si aucune source map n'existe pour cette version, un message l'indique.

La désobfuscation se fait à l'affichage : vous pouvez téléverser les cartes **après** les erreurs, elles s'appliquent aux occurrences déjà reçues de cette version. Renvoyer un fichier du même nom le remplace.

**Dans un workflow GitHub**, l'action SheepTrack fait le même téléversement après votre build, avec la version réglée sur le nom du tag (ou le SHA du commit s'il n'y a pas de tag) :

\`\`\`
- uses: SheepHost/sheeptrack/packages/action@action-v1
  with:
    host: https://votre-serveur
    api-key: \${{ secrets.SHEEPTRACK_API_KEY }}
    path: dist
\`\`\`

\`path\` accepte un dossier, un fichier ou un motif comme \`dist/**/*.map\`, un par ligne. Si le \`release\` de votre SDK n'est pas le tag tel quel (sans \`v\`, par exemple), renseignez l'entrée \`release\` avec la même valeur. Gardez la clé dans un secret du dépôt ; les workflows venant de forks ne le reçoivent pas.`,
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
