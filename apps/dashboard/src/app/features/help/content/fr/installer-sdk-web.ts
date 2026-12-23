import type { Guide } from '../../guide.model';

const fence = '```';

const guide: Guide = {
  slug: 'installer-sdk-web',
  category: 'install',
  title: 'Installer le SDK web',
  summary: 'Ajoutez SheepTrack à un site avec une balise script ou le paquet npm, et réglez les options de collecte.',
  sections: [
    {
      id: 'balise-script',
      title: 'Avec une balise script',
      body: `Collez la balise dans le \`<head>\` de chaque page. Remplacez l'hôte et la clé par ceux de [Paramètres > Installation](/settings/install), qui fournit le snippet déjà rempli.

${fence}html
<script src="https://VOTRE-HOTE/sdk/sheeptrack.js" data-key="pk_xxx" data-host="https://VOTRE-HOTE" defer></script>
${fence}

- \`data-key\` : la clé publique du projet. Avec elle, le script s'initialise seul.
- \`data-host\` : l'adresse de votre instance. Sans elle, le SDK prend l'origine du script.
- \`data-env="dev"\` : envoie les événements dans l'environnement \`dev\` (défaut : l'« Environnement par défaut » du projet).

Le script charge \`replay.js\`, \`consent.js\`, \`fingerprint.js\` et \`hints.js\` à la demande, depuis le même dossier. Servez ces fichiers ensemble : l'instance le fait déjà sous \`/sdk/\`.

Le script définit \`window.SheepTrack\`. Comme il est chargé en différé, appelez-le avec \`?.\` ou depuis un gestionnaire d'événement :

${fence}html
<script>window.SheepTrack?.track('signup_clicked')</script>
${fence}

Sans \`data-key\`, appelez vous-même \`SheepTrack.init('pk_xxx', { host: 'https://VOTRE-HOTE' })\`.`,
    },
    {
      id: 'sans-code',
      title: 'WordPress, Shopify, Webflow et Google Tag Manager',
      body: `[Paramètres > Installation](/settings/install) propose ces outils en tête de la liste **Votre site est fait avec**. Choisissez le vôtre : le code et les étapes s'affichent, et **Copier un message à envoyer** prépare le tout pour la personne qui gère le site.

**WordPress et WooCommerce**

- 1. Extensions > Ajouter une extension (Plugins > Add Plugin) : installez puis activez **WPCode**.
- 2. Extraits de code > En-tête et pied de page (Code Snippets > Header & Footer).
- 3. Collez la balise dans la case **Entête** (Header), puis **Enregistrer les modifications** (Save Changes). Videz le cache du site s'il en a un.

**Shopify**

- 1. Boutique en ligne > Thèmes (Online Store > Themes).
- 2. Menu « … » du thème en ligne > **Modifier le code** (Edit code).
- 3. Dans \`layout/theme.liquid\`, collez la balise juste avant \`</head>\`, puis **Enregistrer**.

Les pages de paiement, de remerciement et de suivi de commande de Shopify n'exécutent pas le code du thème : les achats n'y sont pas vus.

**Webflow**

- 1. Site settings, onglet **Custom code**.
- 2. Collez la balise dans **Head code**, puis **Save changes**.
- 3. **Publish** : le code n'agit que sur le site publié.

Le code personnalisé demande un abonnement Webflow payant (Site plan actif ou Workspace payant).

**Google Tag Manager**

Google Tag Manager retire les attributs \`data-…\` des balises : ne collez pas la balise HTML, mais ce code.

\`\`\`html
<script>
  (function () {
    var s = document.createElement('script');
    s.src = 'https://VOTRE-HOTE/sdk/sheeptrack.js';
    s.setAttribute('data-key', 'pk_xxx');
    s.setAttribute('data-host', 'https://VOTRE-HOTE');
    document.head.appendChild(s);
  })();
</script>
\`\`\`

- 1. Balises > Nouvelle (Tags > New).
- 2. Configuration de la balise > **HTML personnalisé** (Custom HTML), collez le code.
- 3. Déclenchement (Triggering) : **All Pages**.
- 4. **Enregistrer**, puis **Envoyer** (Submit) et **Publier**.

**Essayer l'installation.** Avec la bannière par défaut, une visite n'est comptée qu'après l'avoir acceptée : ouvrez le site, cliquez sur **Tout accepter**, puis regardez l'étape 3.`,
    },
    {
      id: 'origines',
      title: 'Autoriser les origines de votre site',
      body: `Le serveur n'accepte les événements d'un navigateur que si l'origine de la page figure dans la liste du projet ([Paramètres > Projet](/settings/project), « Origines autorisées »). Liste vide : tout navigateur est refusé (réponse 403 « Origin not allowed »).

- Ajoutez chaque origine exacte : \`https://www.example.com\` et \`https://example.com\` sont deux origines.
- Les sous-domaines s'autorisent avec un joker : \`https://*.example.com\`.
- En développement, ajoutez aussi \`http://localhost:5173\` (ou le port de votre serveur de dev).

Pour vérifier une origine sans navigateur :

${fence}bash
curl "https://VOTRE-HOTE/i/v1/doctor?key=pk_xxx&origin=https://www.example.com"
${fence}

La réponse liste les contrôles (clé, origine, consentement, premier événement reçu) et la correction à appliquer pour chacun.`,
    },
    {
      id: 'npm',
      title: 'Avec npm',
      body: `${fence}bash
npm install @sheeptrack/web
${fence}

${fence}ts
import { init, track } from '@sheeptrack/web';

init('pk_xxx', { host: 'https://VOTRE-HOTE', environment: 'prod', release: '1.4.2' });
track('plan_selected', { plan: 'pro' });
${fence}

Appelez \`init\` une seule fois, avant tout \`track\`. Un \`track\` appelé avant \`init\` est ignoré. Hors navigateur (rendu serveur), \`init\` ne fait rien.

Le paquet exporte aussi \`identify\`, \`reset\`, \`optIn\`, \`optOut\`, \`consent\`, \`flags\` et \`replay\`.`,
    },
    {
      id: 'frameworks',
      title: 'Vue, Nuxt, Astro, Angular et React',
      body: `Initialisez le SDK dans le navigateur, une fois, au démarrage de l'application.

${fence}ts
// Vue, src/main.ts
import { init } from '@sheeptrack/web';
init(import.meta.env.VITE_ST_KEY, { host: import.meta.env.VITE_ST_HOST });
// createApp(App).use(router).mount('#app');
${fence}

${fence}ts
// Nuxt, plugins/sheeptrack.client.ts (app/plugins/ in Nuxt 4)
import { init } from '@sheeptrack/web';
export default defineNuxtPlugin(() => {
  init('pk_xxx', { host: 'https://VOTRE-HOTE' });
});
${fence}

${fence}astro
---
// src/layouts/Base.astro
---
<script>
  import { init } from '@sheeptrack/web';
  init(import.meta.env.PUBLIC_ST_KEY, { host: import.meta.env.PUBLIC_ST_HOST });
</script>
${fence}

${fence}ts
// Angular, src/main.ts (avant bootstrapApplication)
import { init } from '@sheeptrack/web';
init('pk_xxx', { host: 'https://VOTRE-HOTE' });
${fence}

${fence}tsx
// React, src/main.tsx (avant createRoot)
import { init, track } from '@sheeptrack/web';
init(import.meta.env.VITE_ST_KEY, { host: import.meta.env.VITE_ST_HOST });
// <button onClick={() => track('cta_click')}>
// ou sans code : <button data-pt-event="cta_click">
${fence}

Le SDK écoute l'API History : les changements de route d'une application monopage (y compris \`<ClientRouter />\` d'Astro) produisent des \`$pageview\`.`,
    },
    {
      id: 'options',
      title: 'Options de init',
      body: `\`init(publicKey, options)\` accepte :

- \`host\` (obligatoire) : adresse de l'instance.
- \`environment\` : \`'prod'\` ou \`'dev'\`. Sans valeur, c'est l'environnement par défaut du projet (réglage du projet), pas forcément \`prod\`.
- \`release\` : version de votre application. Elle est envoyée comme \`app_version\` et avec chaque \`$error\`.
- \`pageviews\`, \`autocapture\`, \`errors\`, \`network\`, \`vitals\`, \`frustration\` : \`false\` désactive respectivement les pages vues, les clics et le scroll, les erreurs, les appels réseau, les Web Vitals et les rage, dead et error clicks. Tout est actif par défaut.
- \`console\` : niveaux de console capturés. Défaut : \`['warn', 'error']\`. \`false\` désactive.
- \`sensitiveParams\` : paramètres d'URL supplémentaires à retirer des URL enregistrées.
- \`batchInterval\` (défaut 5000 ms) et \`batchSize\` (défaut 20) : fréquence d'envoi.
- \`flagsPollMs\` (défaut 30000 ms) : fréquence de relecture des feature flags.

Le SDK retire déjà des URL les paramètres courants comme \`token\`, \`password\`, \`email\` ou \`code\`.

La référence complète (chaque méthode, événement réservé, limite, comportement hors ligne et recette par framework) est dans la [référence du SDK web](https://github.com/SheepHost/sheeptrack/blob/main/docs/sdk-web.md) (en anglais). Pour envoyer des événements depuis votre propre code, voir le [protocole d'ingestion](https://github.com/SheepHost/sheeptrack/blob/main/docs/ingestion-protocol.md).`,
    },
    {
      id: 'verifier-et-marquer',
      title: 'Vérifier et marquer des éléments',
      body: `Chargez une page : [Paramètres > Installation](/settings/install) affiche **Premiers événements reçus**, et l'événement \`$pageview\` apparaît dans [Événements en direct](/events/live).

Trois attributs HTML pilotent la collecte :

- \`data-pt-event="nom"\` sur un élément cliquable : chaque clic envoie un événement \`nom\`.
- \`data-pt-mask\` : le texte de l'élément est masqué dans le replay.
- \`data-pt-block\` : l'élément n'est pas enregistré dans le replay et ses clics ne sont pas capturés.

Les replays et l'identification demandent un consentement. Sans choix de l'utilisateur, le SDK n'écrit rien dans le navigateur (ni cookie, ni stockage local) et garde l'identifiant anonyme en mémoire.`,
    },
  ],
  related: ['prise-en-main', 'installer-android', 'identifier-utilisateurs', 'evenements-personnalises', 'consentement'],
};

export default guide;
