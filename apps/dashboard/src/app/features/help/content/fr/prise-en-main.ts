import type { Guide } from '../../guide.model';

const fence = '```';

const guide: Guide = {
  slug: 'prise-en-main',
  category: 'start',
  title: 'Prise en main en 10 minutes',
  summary: 'Créez un projet, installez le SDK, voyez le premier événement arriver puis ouvrez un replay.',
  sections: [
    {
      id: 'creer-un-projet',
      title: 'Créer un projet',
      body: `Un projet regroupe les données d'un site ou d'une application. Il faut être propriétaire ou administrateur de l'organisation pour en créer un.

- Ouvrez [Projets](/projects) et cliquez sur **Nouveau projet**.
- Saisissez le **Nom**.
- Dans **Origines autorisées**, indiquez l'adresse de votre site, par exemple \`https://example.com\`. Séparez plusieurs origines par des virgules. En développement, laissez le champ vide : toutes les origines sont acceptées.
- Cliquez sur **Créer le projet**.

Le dashboard ouvre ensuite [Paramètres > Installation](/settings/install) pour ce projet.`,
    },
    {
      id: 'copier-la-cle',
      title: 'Copier la clé publique',
      body: `La **clé publique** commence par \`pk_\`. Elle sert uniquement à envoyer des données : vous pouvez la mettre dans le code de votre site.

Vous la trouvez dans la colonne **Clé publique** de [Projets](/projects). Elle est aussi déjà écrite dans le snippet de [Paramètres > Installation](/settings/install).

Ne la confondez pas avec les clés privées (\`sk_\`), qui lisent les données et ne vont jamais dans un navigateur.`,
    },
    {
      id: 'installer-le-sdk',
      title: 'Installer le SDK',
      body: `Sur [Paramètres > Installation](/settings/install), choisissez votre **Stack** (HTML, npm, Astro, Angular, React ou Android), puis cliquez sur **Copier le snippet**.

Pour un site HTML, collez le snippet dans le \`<head>\` de vos pages :

${fence}html
<script src="https://VOTRE-HOTE/sdk/sheeptrack.js" data-key="pk_xxx" data-host="https://VOTRE-HOTE" defer></script>
${fence}

Le snippet affiché dans le dashboard contient déjà votre clé et l'adresse de votre instance. Déployez ensuite la page. Les guides d'installation détaillent chaque stack.`,
    },
    {
      id: 'voir-le-premier-evenement',
      title: 'Voir le premier événement',
      body: `Chargez une page de votre site. Sur [Paramètres > Installation](/settings/install), le bloc **Vérification de l'installation** passe de « En attente du premier événement… » à **Premiers événements reçus**.

Ouvrez ensuite [Événements en direct](/events/live) : un événement \`$pageview\` apparaît en quelques secondes. Le SDK envoie ses événements par lots, toutes les 5 secondes ou à partir de 20 événements.

Si rien n'arrive :

- Vérifiez que l'origine de votre site figure dans **Origines autorisées** ([Paramètres > Projet](/settings/project)). Sinon le serveur répond 403.
- Vérifiez que la clé du snippet correspond au projet sélectionné dans l'en-tête.
- Ouvrez la console du navigateur et l'onglet réseau : les appels vers \`/i/v1/events\` doivent répondre 202.`,
    },
    {
      id: 'ouvrir-un-replay',
      title: 'Ouvrir un replay',
      body: `Le replay n'est enregistré qu'avec le consentement **Relecture de sessions**. Sur un projet neuf, aucune bannière n'existe encore : le SDK ne mesure alors qu'en mémoire et n'enregistre aucun replay.

- Ouvrez [Consentement](/consent) et cliquez sur **Publier**.
- Rechargez votre site. La bannière apparaît : cliquez sur **Tout accepter**.
- Naviguez quelques secondes, puis ouvrez [Sessions](/sessions) et cliquez sur la session. Le lecteur affiche le replay et la chronologie des événements.

La bannière s'affiche par défaut pour les navigateurs en fuseau horaire européen (réglage **Régions d'affichage** : **UE uniquement**). Hors d'Europe, choisissez **Partout**.

Si la session n'a pas de replay, le lecteur affiche « Pas de replay pour cette session » : cause possible, échantillonnage, consentement ou quota.`,
    },
  ],
  related: ['concepts', 'installer-sdk-web', 'installer-android'],
};

export default guide;
