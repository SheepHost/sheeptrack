import type { Guide } from '../../guide.model';

const fence = '```';

const guide: Guide = {
  slug: 'prise-en-main',
  category: 'start',
  title: 'Prise en main en 5 minutes',
  summary: 'Créez un projet avec l\'adresse de votre site, installez le SDK (ou laissez un agent IA le faire) et voyez le premier événement arriver.',
  sections: [
    {
      id: 'creer-un-projet',
      title: '1. Créer le projet',
      body: `Un projet regroupe les données d'un site ou d'une application. Il faut être propriétaire ou administrateur de l'organisation pour en créer un.

À la première connexion, [Projets](/projects) affiche directement le formulaire **Bienvenue sur SheepTrack**. Ensuite, utilisez **+ Nouveau projet** dans le menu des projets, en haut de page.

- **Nom** : comme vous voulez, par exemple le nom du site.
- **Adresse du site (production)** : collez l'adresse telle qu'elle apparaît dans le navigateur (\`www.example.com\`, \`https://example.com/tarifs\`…). SheepTrack en garde l'origine, ici \`https://www.example.com\`.
- **Adresse de développement** (facultatif) : par exemple \`localhost:5173\`, pour tester en local.

Ces adresses deviennent les **origines autorisées** : le serveur refuse les événements de tout autre site. Cliquez sur **Créer et installer** : la page d'installation du projet s'ouvre.`,
    },
    {
      id: 'installer-le-sdk',
      title: '2. Installer le SDK',
      body: `[Paramètres > Installation](/settings/install) présente trois étapes numérotées. Une étape terminée se coche en vert.

**Étape 1, Autoriser votre site** : vérifiez la liste des adresses. Il manque celle de votre site, ou \`www.\` est absent ? Ajoutez-la directement ici.

**Étape 2, Installer le SDK** : dans **Votre site est fait avec**, choisissez votre outil (WordPress, Shopify, Webflow, Google Tag Manager, HTML, Vue, Android…), puis cliquez sur **Copier le code**. Pour les outils sans code, les étapes avec le nom des menus s'affichent dessous. Pour un site HTML, collez le code dans le \`<head>\` de vos pages :

${fence}html
<script src="https://VOTRE-HOTE/sdk/sheeptrack.js" data-key="pk_xxx" data-host="https://VOTRE-HOTE" defer></script>
${fence}

Le snippet contient déjà la clé publique (\`pk_…\`) et l'adresse de votre instance. Cette clé sert seulement à envoyer des données : elle peut figurer dans le code du site. Les clés privées (\`sk_…\`) ne vont jamais dans un navigateur.

Vous utilisez un agent de code (Claude Code, Cursor…) ? Cliquez sur **Copier le prompt pour une IA** et collez-le-lui : il détecte votre stack, installe le SDK et vérifie l'installation. Voir [Installer avec un agent IA](/help/installer-avec-un-agent).`,
    },
    {
      id: 'voir-le-premier-evenement',
      title: '3. Voir le premier événement',
      body: `Déployez, puis chargez une page de votre site. **Acceptez la bannière de consentement** : avec la bannière par défaut, une visite n'est comptée qu'après acceptation. À l'étape 3, **Vérification de l'installation** passe de « En attente du premier événement… » à **Premiers événements reçus**, sans recharger la page. Le SDK envoie ses événements par lots, toutes les 5 secondes ou à partir de 20 événements.

Le premier événement s'affiche (nom, page, heure, appareil) avec le bouton **Voir l'aperçu**, suivi de trois suggestions **Et maintenant ?** : suivre une action clé, créer un entonnoir, relire le bandeau de consentement. Sans événement après 15 minutes, la vérification s'arrête et propose de la relancer.

Si rien n'arrive, dépliez **Rien n'arrive ?** :

- l'adresse exacte de la page doit figurer à l'étape 1 (\`www.example.com\` et \`example.com\` sont deux adresses) ;
- dans l'onglet Réseau du navigateur, \`/i/v1/events\` doit répondre 202 (401 : clé, 403 : origine) ;
- un bloqueur de publicité peut bloquer l'envoi ;
- la commande \`curl\` affichée lance un diagnostic complet, avec la correction pour chaque point.`,
    },
    {
      id: 'ouvrir-un-replay',
      title: '4. Ouvrir un replay',
      body: `Le replay n'est enregistré qu'avec le consentement **Relecture de sessions**. Un projet neuf démarre avec la bannière de consentement par défaut déjà publiée : rien à configurer avant (vous pouvez l'ajuster dans [Paramètres, Consentement](/settings/consent)).

- Rechargez votre site. La bannière apparaît : cliquez sur **Tout accepter**.
- Naviguez quelques secondes, puis ouvrez [Replays](/sessions) et cliquez sur la session. Le lecteur affiche le replay et la chronologie des événements.

La bannière s'affiche par défaut partout dans le monde (réglage **Régions d'affichage** : **Partout**). Avec **UE uniquement**, les visiteurs hors de l'UE ne voient pas de bannière, donc n'ont pas de replay non plus. Un projet créé avant ce changement garde le réglage qu'il a publié.

Si la session n'a pas de replay, le lecteur affiche « Pas de replay pour cette session » : cause possible, échantillonnage, consentement ou quota.`,
    },
  ],
  related: ['concepts', 'installer-avec-un-agent', 'installer-sdk-web', 'installer-android'],
};

export default guide;
