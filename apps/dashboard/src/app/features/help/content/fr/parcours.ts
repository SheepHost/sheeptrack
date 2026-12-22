import type { Guide } from '../../guide.model';

const guide: Guide = {
  slug: 'parcours',
  category: 'analytics',
  title: 'Parcours, cycle de vie et attribution',
  summary: 'Voir quelles pages les sessions enchaînent, et analyser le cycle de vie, la régularité, les corrélations et l\'origine des conversions.',
  sections: [
    {
      id: 'questions',
      title: 'À quoi ça sert',
      body: `L'écran [Parcours](/paths) regroupe cinq onglets :

- **Parcours** : par quelles pages passent les sessions, d'une page à la suivante.
- **Cycle de vie** : combien d'utilisateurs sont nouveaux, récurrents, réactivés ou dormants.
- **Fidélité** : sur combien de jours (ou semaines) les utilisateurs reviennent.
- **Corrélation** : quelles propriétés ou quels événements distinguent ceux qui réussissent de ceux qui échouent.
- **Attribution** : quelle source ou campagne est créditée d'une conversion.`,
    },
    {
      id: 'paths',
      title: 'Onglet Parcours',
      body: `1. Ouvrez [Parcours](/paths). Le diagramme (Sankey) se calcule tout seul sur la période choisie en haut de page.
2. **Page de départ** : gardez seulement les sessions qui visitent cette page. Le parcours commence à leur première visite. Exemple : \`/pricing\`.
3. **Page d'arrivée** : le parcours s'arrête à la première visite de cette page. Exemple : \`/checkout\`.
4. **Étapes** (2 à 10) fixe le nombre de colonnes. **Flux max** (10, 20, 40 ou 80) limite le nombre de liens par étape.
5. **Regroupement d'URL** fusionne des pages semblables, un motif par ligne : \`/produits/*\` regroupe \`/produits/1\` et \`/produits/2\`.

Les motifs de page : \`*\` remplace un segment (\`/produits/*\`), \`**\` remplace n'importe quoi (\`/docs/**\`).

Sous le diagramme, deux tableaux listent les pages d'entrée et de sortie. Ne comptent que les événements \`$pageview\` et \`$screen\`, regroupés par session. Les rechargements et les pages visitées deux fois de suite comptent une seule fois. L'adresse est réduite à son chemin, sans domaine, paramètres ni ancre.`,
    },
    {
      id: 'lifecycle',
      title: 'Cycle de vie et stickiness',
      body: `**Cycle de vie** : choisissez Jour ou Semaine, et si besoin un « Événement d'activité » (par défaut, n'importe quel événement). Le graphique en barres compte, pour chaque période :

- **Nouveaux** : première activité du projet.
- **Récurrents** : actifs cette période et la précédente.
- **Réactivés** : de retour après une pause, déjà vus avant.
- **Dormants** : actifs la période précédente, silencieux maintenant.

**Fidélité** : même réglages. Chaque barre indique combien d'utilisateurs ont été actifs sur exactement 1, 2, 3... périodes de la plage choisie. Une plage de 30 jours donne 30 barres. Des barres concentrées à gauche indiquent que peu d'utilisateurs reviennent souvent.`,
    },
    {
      id: 'correlation',
      title: 'Corrélation',
      body: `1. **Événement de cohorte** : ce que tous les utilisateurs analysés ont fait, par exemple \`$pageview\` ou \`signup\`.
2. **Événement de succès** : ce qui définit la réussite, par exemple \`purchase\`.
3. Le résumé indique combien d'utilisateurs ont atteint le succès et combien non.
4. Le tableau classe des propriétés de l'événement de départ (\`plan = pro\`, \`browser = Safari\`...) et des événements survenus après, selon leur **odds ratio**. Au-dessus de 1, la valeur est associée au succès ; en dessous de 1, à l'échec. Les colonnes Réussite et Échec donnent le nombre d'utilisateurs concernés dans chaque groupe.

Une corrélation n'est pas une cause. Elle indique où chercher, puis il faut vérifier, par exemple avec une [expérience](/experiments). Les valeurs vues par moins de 5 utilisateurs sont écartées, et seules les 30 premières lignes sont affichées. L'analyse couvre les 14 jours qui suivent l'événement de cohorte.`,
    },
    {
      id: 'attribution',
      title: 'Attribution',
      body: `1. **Événement de conversion** : par exemple \`purchase\`.
2. **Dimension** : Source, Support, Campagne, ou Source / support / campagne.
3. **Fenêtre de rétrospection** : 7, 14, 30 ou 90 jours avant la conversion.

Le graphique et le tableau comparent, pour chaque valeur, les conversions créditées au **premier contact** et au **dernier contact** de l'utilisateur.

Quand le [revenu](/help/revenu) est configuré, le tableau ajoute les acheteurs et les montants de chaque valeur.

Un contact est un événement qui porte un \`utm_source\` ou un référent d'un autre site que le vôtre (les adresses où votre site est servi, comme \`boutique.exemple.com\` et \`paiement.exemple.com\`, ne comptent pas). Sans contact, la conversion est attribuée à \`(direct)\`. Les paramètres \`utm_\` sont lus dans l'URL de la page par le SDK. Une fois la mesure acceptée par le visiteur, le SDK les garde pour l'onglet (30 minutes d'inactivité au plus) : les pages suivantes d'un site à plusieurs pages portent donc encore la campagne. Sans consentement, ils ne sont lus que sur la page d'arrivée.`,
    },
    {
      id: 'limits',
      title: 'Pièges et limites',
      body: `- Un chemin comme \`/produits/42?ref=x\` est ramené à \`/produits/42\`. Sans regroupement, chaque identifiant produit crée son propre nœud : ajoutez un motif.
- Une session sans identifiant de session est regroupée par utilisateur.
- Le cycle de vie « Nouveaux » ne connaît que les données encore conservées dans le projet.
- Les onglets Cycle de vie, Fidélité, Corrélation et Attribution ne peuvent pas être ajoutés à un tableau de bord depuis l'interface (l'API le permet).
- Les réglages de chaque onglet sont conservés dans l'adresse de la page.`,
    },
  ],
  related: ['entonnoirs', 'retention', 'cohortes', 'heatmaps'],
};

export default guide;
