import type { Guide } from '../../guide.model';

const guide: Guide = {
  slug: 'replays',
  category: 'replay',
  title: 'Replays de sessions',
  summary: 'Retrouver une session avec les filtres, la rejouer, repérer les moments clés, masquer les données sensibles et partager un lien.',
  sections: [
    {
      id: 'list',
      title: 'Retrouver une session',
      body: `[Replays](/sessions) liste les sessions du projet sur la période choisie en haut de page, 25 par page (Précédent / Suivant). Une session peut exister sans replay : son badge « Replay » indique si elle a été enregistrée.

Triez par **Date**, **Durée** ou **Erreurs**, en ordre croissant ou décroissant. Ouvrez « Filtres » : tous se cumulent, et leur nombre s'affiche. Cliquez sur « Appliquer » pour lancer la recherche.

- **Page ou écran** : la session a visité une adresse qui contient ce texte.
- **Événement** : la session contient un événement de ce nom exact.
- **Utilisateur** : identifiant exact.
- **Message d'erreur** : une erreur de la session contient ce texte.
- **Pays** : codes ISO séparés par des virgules (\`FR,DE\`).
- **Navigateur**, **Appareil** : contient ce texte. **Système** et **Plateforme** : valeur exacte (\`Android\`, \`web\`).
- **Flag (clé=valeur)** : la session a reçu cette valeur de flag, par exemple \`nouveau-menu=variante-b\`.
- **Sélecteur cliqué** : sélecteur CSS exact, tel que capturé.
- **Durée min / max (s)** : en secondes.
- **Avec erreurs**, **Avec rage clicks**, **Avec clics en erreur**, **Avec replay** : choisissez Oui (la session en a), Non (elle n'en a pas) ou Indifférent.

Quelques recherches utiles :

- Où les gens se frustrent : **Avec rage clicks** = Oui.
- Une erreur suivie d'un clic raté : **Avec clics en erreur** = Oui.
- Ce qui s'est passé pour un client précis : **Utilisateur**.
- Les longues sessions problématiques : tri par **Erreurs**, ordre décroissant.`,
    },
    {
      id: 'player',
      title: 'Regarder une session',
      body: `Cliquez sur une ligne pour ouvrir la session. À gauche, le lecteur ; à droite, la chronologie.

**Lecteur**
- Lecture / pause, barre de progression, vitesse 0,5×, 1×, 2×, 4× ou 8×, « Sauter les inactivités », plein écran.
- Clavier : espace (lecture/pause), flèches gauche et droite (5 secondes), \`[\` et \`]\` (vitesse), \`f\` (plein écran).
- Le panneau « Réseau et console » liste les requêtes et les messages de la console de la session.
- Les **marqueurs** sur la barre de progression signalent les clics, erreurs, requêtes en échec (code 400 et plus, ou sans réponse), rage clicks, dead clicks et vos événements. Cliquez sur un marqueur pour y aller.

**Chronologie** (à droite) : tous les événements de la session, avec un filtre Tout / Clics / Erreurs / Réseau / Perso / Frustration / Pages. Cliquer sur une ligne place la lecture 2 secondes avant l'événement. La chronologie ne détaille pas les clics en erreur : utilisez le filtre « Erreurs ». Elle est limitée à 5 000 événements par session.

Depuis une [erreur](/errors) (« Voir le replay ») ou depuis un événement (« Ouvrir la session »), la lecture démarre au moment de l'événement. Depuis un [entonnoir](/funnels), « Ouvrir le replay » ouvre la dernière session de l'utilisateur perdu.`,
    },
    {
      id: 'privacy',
      title: 'Masquage et confidentialité',
      body: `Le replay enregistre l'écran, pas seulement des événements : réglez le masquage avant de l'activer.

Dans [Paramètres](/settings/project), section « Replay de session » :
- **Activer le replay** et **Sessions enregistrées (%)** : part des sessions enregistrées. Elle se combine avec l'échantillonnage des sessions du projet.
- **Masquer tous les champs de formulaire** : activé par défaut. Les valeurs saisies ne quittent pas le navigateur. Désactivé, les cases à cocher, les boutons radio et les autres champs non textuels sont enregistrés tels quels ; les champs texte, mot de passe, e-mail, téléphone, recherche, URL, nombre, zone de texte et liste déroulante restent masqués.
- **Éléments bloqués (sélecteur CSS)** : ces éléments ne sont jamais enregistrés, comme avec l'attribut \`data-pt-block\` posé dans votre code.

Sans aucun réglage, le replay enregistre le texte visible de la page, les adresses des images (pas leurs pixels) et la structure de la page. Seuls les champs de formulaire sont masqués par défaut. Masquez ou bloquez tout le reste de ce qui est sensible (pages de compte, noms, adresses, messages) avec les deux attributs ci-dessous ou le sélecteur bloqué.

Dans votre code, \`data-pt-mask\` remplace le texte d'un élément par des astérisques sans le retirer de la mise en page. \`data-pt-block\` empêche d'enregistrer l'élément (un cadre vide le remplace) et de capturer ses clics.

Le SDK retire aussi des instantanés : les valeurs des champs, les attributs dont le nom évoque un mot de passe, jeton, e-mail ou carte, les identifiants et ancres dans les adresses et les paramètres d'URL sensibles.

**Canvas** (graphiques, cartes, éditeurs) : non enregistrés par défaut. L'option **Enregistrer les canvas** les capture en images WebP, 2 par seconde, qualité 0,4. Un canvas animé plein écran ajoute de 40 à 120 Ko par seconde au replay ; un canvas immobile ne coûte qu'une image. Un canvas sous \`data-pt-block\` ou sous votre sélecteur bloqué n'est pas capturé. Si la politique CSP de votre site interdit les workers \`blob:\`, le replay continue sans les canvas. **Masquer tous les champs de formulaire** ne s'applique pas aux pixels d'un canvas : si un canvas affiche ce que le visiteur tape (éditeur de dessin ou de texte, zone de signature), ses images montrent ce texte. Bloquez les canvas qui affichent un contenu sensible, ou laissez l'enregistrement des canvas désactivé.

**Iframes** : celles de même origine que la page sont enregistrées. Pour une iframe d'une autre origine (autre domaine, mais aussi autre port ou autre protocole du même hôte), activez **Enregistrer les iframes d'autres origines**, chargez le SDK dans la page de l'iframe avec la même clé de projet (le visiteur doit y avoir accepté le replay), et listez l'origine de la page parente, par exemple \`https://www.example.com\`. Le SDK de l'iframe envoie alors ses événements à la page parente, qui les ajoute à sa session. Sans origine listée, une page affichée dans une iframe enregistre sa propre session. L'origine de l'iframe doit aussi figurer dans les **Origines autorisées** du projet : la liste des pages parentes permet seulement à l'iframe de transmettre ses événements, elle n'autorise pas ses requêtes vers le serveur. Le SDK vérifie l'origine de la page parente avec \`location.ancestorOrigins\`. Les navigateurs qui ne l'exposent pas (Firefox) ne transmettent rien : l'iframe y enregistre sa propre session.

Le replay n'est enregistré que si le visiteur a accepté la catégorie « Relecture de sessions » de la [bannière de consentement](/settings/consent) ; le serveur refuse les données sinon. Sur Android, l'écran est enregistré en images. Les \`EditText\`, les champs de mot de passe, les \`WebView\` et les vues masquées sont noircis ; tout autre texte et toute autre image restent visibles. Les champs Jetpack Compose ne sont pas détectés automatiquement : ajoutez \`Modifier.sheepMask()\` à chacun de ceux qui sont sensibles. \`SheepTrack.mask(view)\` masque une vue, \`SheepTrack.noCapture(activity)\` un écran entier.`,
    },
    {
      id: 'share',
      title: 'Partager et supprimer',
      body: `**Partager** : sur la page d'une session, « Partager », durée du lien (1, 7 ou 30 jours), « Créer le lien ». Copiez-le tout de suite : il n'est affiché qu'une fois. Toute personne qui a le lien voit cette session en lecture seule jusqu'à l'expiration, sans compte. Un lien se révoque par l'API (\`DELETE /api/v1/projects/:projectId/share-links/:linkId\`) ; la liste est sur \`GET\` à la même adresse.

**Supprimer** : le bouton « Supprimer » retire la session, son replay et ses événements, définitivement. Il est réservé aux administrateurs et propriétaires.`,
    },
    {
      id: 'limits',
      title: 'Pièges et limites',
      body: `- **Pas de replay pour cette session** : la page de la session donne la raison quand elle est connue. Causes possibles : replay désactivé, aucun bandeau de consentement publié (sans bandeau, le SDK mesure sans cookie et n'enregistre jamais), consentement « Relecture de sessions » refusé, session non tirée par l'échantillonnage, déclencheur d'enregistrement jamais atteint, enregistrement mis en pause par le site, script d'enregistrement bloqué (bloqueur de publicité, Content-Security-Policy, ou fichiers du SDK servis sans CORS depuis un autre domaine), quota mensuel de replays atteint, enregistrement trop volumineux, ou durée de conservation dépassée. Sur Android, l'enregistrement peut aussi attendre le Wi-Fi.
- **Replay incomplet** : une partie de la visite manque quand l'enregistrement s'est arrêté en route (quota atteint pendant la visite, pause, morceau refusé ou perdu).
- **Conservation** : 30 jours par défaut pour les replays, 395 pour les événements ; réglable dans [Paramètres, Projet](/settings/project), section Conservation des données. Avec ces valeurs, le replay disparaît bien avant les événements de la session.
- **Le replay reste blanc** (auto-hébergement) : le lecteur exige un second domaine, voir « PLAYER_ORIGIN » dans le guide d'auto-hébergement.
- La période filtre sur le début de la session. Une collection liste toutes ses sessions, quels que soient la période, l'environnement et la version.
- Les filtres sur le contenu (URL, événement, erreur...) cherchent dans les événements de la session, ±10 minutes autour d'elle.
- Un lien partagé donne accès au contenu enregistré. Vérifiez le masquage avant de le diffuser.`,
    },
  ],
  related: ['erreurs-et-sourcemaps', 'heatmaps', 'consentement', 'rgpd-et-retention', 'partage-securise'],
};

export default guide;
