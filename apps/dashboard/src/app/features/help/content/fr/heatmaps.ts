import type { Guide } from '../../guide.model';

const guide: Guide = {
  slug: 'heatmaps',
  category: 'analytics',
  title: 'Heatmaps',
  summary: 'Voir où les visiteurs cliquent, jusqu\'où ils font défiler une page et quels éléments les frustrent.',
  sections: [
    {
      id: 'questions',
      title: 'À quoi ça sert',
      body: `Les heatmaps répondent à :

- Où cliquent les visiteurs sur cette page ? Le bouton principal est-il vu et utilisé ?
- Jusqu'où descendent-ils ? Le contenu important est-il sous la ligne de flottaison ?
- Sur quelles pages et quels éléments se produisent des clics frustrés ?

L'écran est [Heatmaps](/heatmaps). Il a trois vues : **Clics**, **Défilement** (profondeur de scroll) et **Frustration** (rage, dead et error clicks).`,
    },
    {
      id: 'build',
      title: 'Afficher une heatmap',
      body: `1. Réglez la période en haut de page. Les heatmaps ne tiennent compte que de la période, pas de l'environnement ni de la version.
2. Saisissez une **page ou un écran** dans le champ « Page ou écran (motif d'URL) », ou cliquez sur une ligne du tableau « Pages » en bas de l'écran. Exemples : \`/pricing\`, \`/produits/*\`. Le motif porte sur le chemin, sans domaine ni paramètres. \`*\` remplace un segment, \`**\` n'importe quoi.
3. Choisissez la vue.
4. Pour les clics et le scroll, choisissez l'**appareil** : Ordinateur ou Mobile. Un téléphone et un ordinateur n'affichent pas la même page de la même façon : leurs clics ne sont pas mélangés sur une carte (sauf pour les jours calculés avant la séparation, tous rangés sous Ordinateur tant qu'ils ne sont pas recalculés). Les libellés indiquent le nombre de clics par appareil sur la période.

**Clics** : une carte de densité des clics. Si un replay de cette page existe, elle est dessinée sur l'instantané de la page (case « Afficher l'instantané de la page »). L'instantané vient d'un replay fait sur le même type d'appareil et garde la largeur à laquelle il a été enregistré (une page de téléphone reste à la taille d'un téléphone). Sinon, vous voyez une grille de densité sur une page vide.

**Défilement** : le nombre de pages vues mesurées, la part des vues qui ont atteint 25, 50, 75 et 100 % de la page, et une courbe par tranches de 5 %.

**Frustration** : un tableau par page, trié par nombre de clics frustrés, avec les éléments les plus concernés (sélecteur CSS). Cliquez sur une page pour ouvrir sa carte de clics.`,
    },
    {
      id: 'definitions',
      title: 'Ce que mesure le SDK',
      body: `- **Clic** : chaque clic sur la page, avec sa position dans le document. Le texte n'est jamais enregistré.
- **Rage click** : au moins 3 clics en moins d'une seconde, à moins de 30 pixels les uns des autres.
- **Dead click** : clic sur un lien, un bouton ou un élément équivalent, sans changement de la page ni navigation dans la seconde qui suit.
- **Error click** : clic suivi d'une erreur JavaScript dans la seconde.
- **Scroll** : la profondeur maximale atteinte, mesurée en pourcentage de la hauteur du document, envoyée quand on quitte la page ou qu'on change de page.

Un élément portant \`data-pt-block\` (ou un parent) n'est pas capturé. Désactiver la capture automatique (\`autocapture: false\`) supprime clics et scroll ; \`frustration: false\` supprime seulement rage, dead et error clicks. Un même chargement de page envoie au plus 500 clics.`,
    },
    {
      id: 'limits',
      title: 'Pièges et limites',
      body: `- **Délai d'un jour** : les cartes de clics et de scroll sont calculées chaque nuit (vers 2 h 30, heure du serveur) pour la veille et l'avant-veille, selon le fuseau horaire du projet. Les clics d'aujourd'hui n'apparaissent pas avant demain. Le tableau « Pages » reste vide tant qu'aucun calcul n'a eu lieu. La vue frustration, elle, est calculée à la demande.
- Les clics sont rangés sur une grille de 500 × 500 cases proportionnelle à la taille du document. Pour une page dont la hauteur varie beaucoup (contenu dynamique, mise en page adaptative), la carte est approximative.
- **Mobile** désigne une fenêtre de moins de 768 px de large (ou une application native) ; au-delà, c'est Ordinateur, tablettes comprises. Les données calculées avant la séparation par appareil sont toutes rangées sous Ordinateur tant que les jours ne sont pas recalculés.
- Les heatmaps de clics viennent du SDK web (position et taille du document). Une application mobile n'en produit pas.
- La carte de scroll ne compte que les vues où une profondeur a été reçue. Un visiteur qui ferme l'onglet brutalement peut ne pas être mesuré.
- Le tableau « Pages » liste au plus 200 pages ; la vue frustration au plus 50.
- L'instantané de page vient d'un replay des 30 derniers jours : sa version du site peut différer de la page actuelle.
- Un clic « dead » n'est pas toujours un défaut : un bouton qui ne fait rien de visible (copier dans le presse-papiers) en déclenche un.`,
    },
  ],
  related: ['replays', 'erreurs-et-sourcemaps', 'parcours', 'installer-sdk-web'],
};

export default guide;
