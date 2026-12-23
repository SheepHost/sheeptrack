import type { Guide } from '../../guide.model';

const guide: Guide = {
  slug: 'consentement',
  category: 'privacy',
  title: 'Consentement et bannière',
  summary: 'Configurez la bannière de consentement, publiez-la par version, exportez le journal des choix et comprenez ce que le SDK fait selon la réponse du visiteur.',
  sections: [
    {
      id: 'reglages',
      title: 'Régler la bannière',
      body: `L'onglet [Paramètres, Consentement](/settings/consent) est réservé aux propriétaires et administrateurs. L'onglet **Bannière** a quatre blocs : Comportement, Catégories, Textes, Apparence. L'aperçu en direct montre la première visite et l'écran des préférences, en thème clair ou sombre.

**Comportement**

- **Afficher la bannière** : si vous la désactivez puis publiez, le SDK ne demande rien et mesure sans cookie, sans stockage (voir plus bas). Pour les visiteurs de l'UE, cela demande un accord : sans bannière, activez la mesure exemptée, qui passe alors en mesure stricte. L'éditeur le signale tant que ni l'un ni l'autre n'est publié.
- **Régions d'affichage** : « Partout » (par défaut) ou « UE uniquement ». Le SDK devine l'UE à partir du fuseau horaire du navigateur (\`Europe/...\`). Hors des régions choisies, le visiteur n'est pas sollicité : ses visites sont mesurées sans cookie, sans replay ni utilisateur identifié, et en mesure stricte si la mesure exemptée est active.
- **Respecter Global Privacy Control** (activé par défaut) : un signal GPC du navigateur, ou Do Not Track activé, vaut refus des catégories facultatives. La bannière ne s'affiche pas.
- **Mesure d'audience exemptée de consentement** (désactivé par défaut) : mesure stricte sans cookie, sans identifiant persistant, tant que le visiteur n'a pas accepté la mesure d'audience, avant son choix comme après un refus. Seuls partent les pages vues, les clics et la profondeur de défilement. Les paramètres de campagne (\`utm_*\`, \`gclid\`, \`fbclid\`...) sont retirés, le référent est réduit au site d'origine et le serveur ne garde que la version principale du navigateur et du système. Les événements personnalisés (\`track\`, \`data-pt-event\`), les erreurs, la console, le réseau et les Web Vitals ne sont pas envoyés et ne le seront pas plus tard ; les flags renvoient leur valeur par défaut. Un signal GPC (ou Do Not Track) l'arrête si l'option ci-dessus est active, et la bannière ajoute un petit lien « Refuser aussi la mesure d'audience » ; \`SheepTrack.optOut()\` l'arrête aussi. Les événements sont gardés 760 jours au plus (25 mois) : une durée plus longue ne peut plus être choisie dans les réglages du projet. Vérifiez avec votre juriste que votre usage relève bien de l'exemption et parlez de cette mesure dans votre politique de confidentialité.
- **Validité du choix (jours)** : de 1 à 395, 180 par défaut. Passé ce délai, la bannière revient.

**Catégories.** « Strictement nécessaires » est toujours actif. Les quatre autres peuvent être retirées de la bannière : Mesure d'audience, Relecture de sessions, Personnalisation, Marketing.`,
    },
    {
      id: 'textes',
      title: 'Textes et apparence',
      body: `Les textes existent par langue. Le français et l'anglais sont obligatoires, et la bannière accepte 20 langues au maximum. Chaque visiteur voit la langue de son navigateur : d'abord la variante exacte (\`pt-BR\`), sinon la langue (\`pt\`), sinon une autre variante de la même langue, sinon l'anglais.

**Ajouter une langue.** Dans le bloc Textes, cliquez sur **Ajouter une langue**. L'allemand, l'espagnol, l'italien, le néerlandais, le portugais et le polonais arrivent avec des textes tout prêts, qui disent la même chose que les textes français et anglais par défaut. C'est une base de départ : relisez-les ou faites-les relire avant de publier. Pour une autre langue, saisissez son code (\`sv\`, \`pt-BR\`) et remplissez les champs. **Retirer cette langue** supprime ses textes.

L'éditeur signale une langue dont des textes sont vides, et une langue dont les textes sont plus anciens que le français ou l'anglais. Si après relecture ils sont toujours justes, cliquez sur **Ces textes sont toujours justes**. Avec la mesure exemptée, la phrase ajoutée au message est en anglais pour une langue sans texte tout prêt.

Pour chaque langue :

- **Titre** (200 caractères au plus) et **Message** (3000).
- Les libellés des boutons **Tout accepter**, **Tout refuser**, **Personnaliser**, **Enregistrer**, et du lien **Gérer mes cookies** (200 caractères chacun).
- Pour chaque catégorie, un nom (200) et une description (1000).
- Avec la mesure exemptée, le libellé du lien **Refuser aussi la mesure d'audience** (200, facultatif : un texte par défaut est utilisé).

Les textes par défaut mettent « Tout refuser » au même niveau que « Tout accepter ». Dans le message, \`{days}\` est remplacé par la validité du choix : le texte suit donc la durée réglée. Un ancien texte qui annonce « 6 mois » en dur est signalé dans l'éditeur. Avec la mesure exemptée, une phrase est ajoutée à la fin du message pour dire ce qui continue sans accord ; l'aperçu la montre.

**Apparence**

- Couleurs des boutons, du fond et du texte : une couleur CSS, par exemple \`#007c80\` ou \`teal\`. Une couleur inconnue est refusée. Un avertissement s'affiche si le contraste du texte est sous 4,5:1.
- **Police**, **URL du logo** (une adresse https) et **Position** : Bas, Bas gauche, Centre.

**Sans réglage, la bannière reprend l'apparence du site** : sa police, la couleur du texte et du fond de la page, la couleur et l'arrondi de son premier bouton. Ce que vous choisissez ici l'emporte. Le site peut aussi fixer le style dans son CSS avec des variables, sans toucher au dashboard :

\`\`\`
:root {
  --pt-primary: #c8005a; --pt-primary-text: #fff;  /* boutons */
  --pt-bg: #fff; --pt-text: #222; --pt-border: #ddd;
  --pt-font: "Inter", sans-serif; --pt-radius: 6px;
}
\`\`\`

Ordre de priorité : réglages du dashboard, puis variables \`--pt-*\` du site, puis apparence lue sur la page, puis thème clair ou sombre par défaut.`,
    },
    {
      id: 'publication',
      title: 'Brouillon, publication et versions',
      body: `Ce que vous modifiez est un **brouillon**. Il n'y en a qu'un à la fois.

- 1. **Enregistrer le brouillon** : l'état s'affiche « Brouillon v3 » par exemple. Rien n'est encore visible des visiteurs.
- 2. **Publier** : la version est mise en ligne et le SDK la reçoit dans la minute qui suit. L'état devient « Publiée v3 ».

Un projet neuf est créé avec la bannière par défaut déjà publiée (version 1) : les visiteurs sont sollicités dès la première page vue. Modifiez-la quand vous voulez : vos changements restent un brouillon jusqu'à la publication. Un projet créé avant cette règle n'a pas de bannière tant que vous n'en publiez pas une : l'éditeur affiche « Valeurs par défaut, non enregistrées », et le SDK ne reçoit aucune bannière. Pour utiliser les valeurs par défaut, enregistrez puis publiez.

**Chaque publication crée une nouvelle version, et tous les visiteurs sont sollicités à nouveau** : un choix n'est valable que pour la version sur laquelle il a été fait. Publiez quand le sens de la bannière change vraiment (nouvelle catégorie, nouvelle finalité), pas pour une faute de frappe.

Les versions publiées sont comptées (« 3 versions publiées ») et conservées. Pour revenir à un texte précédent, modifiez le brouillon puis publiez : cela crée une nouvelle version.

Quand une configuration est publiée, le serveur contrôle aussi les envois : un fragment de replay est refusé sans consentement « replay » valide, et un événement d'utilisateur identifié est ignoré sans consentement « personnalisation ». La preuve est la dernière ligne du journal pour ce visiteur, sur la version en cours et dans sa durée de validité. Sans configuration publiée, le serveur fait confiance au SDK.`,
    },
    {
      id: 'sdk',
      title: 'Ce que fait le SDK selon le choix',
      body: `- **Aucun choix encore** (bannière active) : le SDK attend. Il garde en mémoire au plus 100 événements, n'envoie rien et n'écrit rien dans le navigateur. Avec la mesure exemptée, il n'attend pas : la mesure stricte en mémoire démarre tout de suite (sauf signal GPC ou Do Not Track).
- **Fermer la bannière sans choisir** (touche Échap) : rien n'est enregistré. Le silence compte comme un refus.
- **Refus de la mesure d'audience** : l'identifiant persistant, la file d'attente et le cache des flags sont effacés, et plus aucun événement n'est envoyé. Exception : avec la mesure exemptée, la mesure stricte en mémoire continue (sans cookie, sans stockage, sans replay ni identification), sauf signal GPC ou Do Not Track, ou si le visiteur a aussi refusé la mesure d'audience.
- **Acceptation après coup** : la mesure complète reprend, la page vue en cours est comptée une seule fois.
- **Acceptation de la mesure d'audience** : le SDK écrit un identifiant anonyme persistant dans \`localStorage\` et envoie les événements.
- **Relecture de sessions** : démarre seulement avec la catégorie « replay ». Retirer cette catégorie arrête l'enregistrement en cours.
- **\`identify\`** : appliqué seulement avec la catégorie « personnalisation ». Sinon l'appel est mis en attente et exécuté si le visiteur accepte plus tard. Retirer la catégorie remet l'utilisateur en anonyme.
- **Pas de bannière** (désactivée ou hors région) : mesure en mémoire seulement, sans cookie ni stockage persistant ; mesure stricte si la mesure exemptée est active. La mesure exemptée ne supprime pas la bannière : elle s'ajoute à elle.

**Le visiteur peut changer d'avis ou retirer son consentement à tout moment** (RGPD : retirer doit être aussi simple que donner).

- Une fois un choix fait, un petit bouton rond **Gérer mes cookies** reste en bas à gauche de chaque page et rouvre les préférences.
- Pour le remplacer par votre propre lien (pied de page par exemple), ajoutez l'attribut \`data-pt-consent-open\` à n'importe quel élément : le bouton flottant disparaît et un clic sur l'élément rouvre les préférences, sans code.

\`\`\`
<a href="#" data-pt-consent-open>Gérer mes cookies</a>
\`\`\`

Par code :

\`\`\`
SheepTrack.consent.open();          // rouvre les préférences (« Gérer mes cookies »)
SheepTrack.optIn(['analytics']);    // enregistre un choix par code
SheepTrack.optOut();                // retrait : efface les données locales et arrête aussi la mesure stricte
\`\`\`

**Piloter vos autres outils** (PostHog, gtag, pixels chargés depuis npm ou en JS) avec le choix SheepTrack, sans second bandeau :

\`\`\`
SheepTrack.consent.get();           // { analytics: true, marketing: false, ... } ou null tant que rien n'est choisi
SheepTrack.consent.onChange((c) => { if (c?.marketing) chargerPixel(); });  // à chaque changement
addEventListener('pt:consent', (e) => console.log(e.detail));               // idem, utilisable avant le chargement du SDK
\`\`\`

Bouton flottant, \`data-pt-consent-open\`, variables \`--pt-*\`, \`consent.get\` et \`consent.onChange\` demandent \`@sheeptrack/web\` 0.2.0 ou plus.

**Scripts tiers.** Un script déclaré \`type="text/plain"\` avec \`data-pt-category\` ne s'exécute que si la catégorie est acceptée :

\`\`\`
<script type="text/plain" data-pt-category="marketing" src="https://exemple.com/pixel.js"></script>
\`\`\``,
    },
    {
      id: 'journal',
      title: 'Journal des choix et export CSV',
      body: `L'onglet **Journal** garde la preuve de chaque choix : une ligne par décision, ajoutée à la suite et jamais modifiée. Colonnes : Date, Visiteur (identifiant de consentement anonyme), Version, Source, Pays, Choix.

Sources possibles : **Bannière** (\`banner\` dans l'export, clic dans la bannière), **Code du site (API)** (\`api\`, appel \`optIn\`), **Feuille Android** (\`sheet\`, fenêtre de consentement du SDK Android), **Retrait** (\`withdraw\`, retrait d'un choix précédent). Le pays est déduit de l'adresse IP, qui n'est pas conservée.

**Filtres** : Du, Au, Source, Pays (code ISO à deux lettres), Version de la politique, Identifiant visiteur (en entier, tel qu'affiché dans le tableau). Les dates sont celles de votre fuseau horaire. Le bloc **Acceptation et refus** compte, parmi les entrées chargées, la dernière décision de chaque visiteur : « Ont tout accepté » et « Ont tout refusé ». Une catégorie que la bannière de ce visiteur ne proposait pas n'est comptée ni comme acceptée ni comme refusée.

**Exporter en CSV** télécharge \`consent-log.csv\` avec les mêmes filtres, 100 000 lignes au plus, colonnes \`id\`, \`ts\`, \`consent_id\`, \`policy_version\`, \`source\`, \`country\`, puis une colonne par catégorie. L'export est inscrit au journal d'audit de l'organisation.

Les lignes du journal sont supprimées après 395 jours par défaut. L'exploitant de l'instance règle cette durée avec la variable \`CONSENT_LOG_RETENTION_DAYS\` (voir le guide « RGPD et rétention des données »).`,
    },
  ],
  related: ['rgpd-et-retention', 'replays', 'identifier-utilisateurs', 'installer-sdk-web'],
};

export default guide;
