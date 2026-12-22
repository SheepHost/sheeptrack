import type { Guide } from '../../guide.model';

const guide: Guide = {
  slug: 'tableaux-de-bord',
  category: 'analytics',
  title: 'Tableaux de bord',
  summary: 'Rassembler des analyses enregistrées sur une page, avec des annotations pour dater les événements importants.',
  sections: [
    {
      id: 'questions',
      title: 'À quoi ça sert',
      body: `Un tableau de bord garde sous les yeux les chiffres que vous consultez souvent : inscriptions par jour, entonnoir d'activation, rétention à 7 jours. Chaque bloc est un **widget**, c'est-à-dire une analyse enregistrée avec ses réglages. Les résultats sont recalculés à chaque ouverture.

L'écran est [Tableaux de bord](/dashboards).`,
    },
    {
      id: 'build',
      title: 'Créer un tableau de bord et y ajouter des widgets',
      body: `1. Construisez une analyse dans [Tendances](/trends), [Entonnoirs](/funnels) ou [Rétention](/retention). Les trois peuvent être enregistrées.
2. Cliquez sur « Ajouter à un tableau de bord ».
3. Donnez un **titre de widget**, puis choisissez un tableau de bord existant ou « Nouveau tableau de bord... » et saisissez son nom.
4. Enregistrez. Le widget apparaît à la fin du tableau de bord choisi.

Vous pouvez aussi créer un tableau de bord vide depuis [Tableaux de bord](/dashboards) (« Nouveau tableau de bord »), puis y ajouter des widgets de la même façon.

Sur un tableau de bord, chaque widget a des boutons pour :

- le monter ou le descendre dans la liste (↑ ↓) ;
- l'afficher sur toute la largeur (⇔) ;
- le renommer (✎) ;
- le supprimer (×), après confirmation.

Le lien « Ouvrir → » rouvre l'analyse dans son écran avec ses réglages, pour la modifier. Le nom du tableau de bord se change en cliquant dessus. « Supprimer » retire le tableau de bord et tous ses widgets, après confirmation.`,
    },
    {
      id: 'period',
      title: 'La période est celle du haut de la page',
      body: `Tous les widgets d'un tableau de bord sont calculés avec les filtres de la barre du haut : période, environnement, version de l'application. Changez la période, et tous les widgets changent.

- Le reste de l'analyse (événements, étapes, filtres sur les propriétés) vient des réglages enregistrés avec le widget.
- La période choisie au moment de l'ajout n'est donc pas celle affichée sur le tableau de bord.`,
    },
    {
      id: 'annotations',
      title: 'Annotations',
      body: `Les annotations marquent une date sur les graphiques : une mise en production, une campagne, un incident.

1. Sur un tableau de bord, cliquez sur « Annotations ».
2. Choisissez la **Date**, saisissez la note (500 caractères au plus), enregistrez.
3. Un repère apparaît à cette date sur les graphiques de tendances, dans le tableau de bord et dans la page Tendances ; sa note s'affiche au survol.

Les annotations appartiennent au projet, pas à un tableau de bord. Elles sont datées au jour près (minuit dans le fuseau du projet) et supprimables avec ×.`,
    },
    {
      id: 'limits',
      title: 'Pièges et limites',
      body: `- Un tableau de bord contient 50 widgets au plus.
- Depuis l'interface, seuls les tendances, entonnoirs et rétentions s'enregistrent. Les onglets de [Parcours](/paths) (cycle de vie, stickiness, corrélation, attribution) ne s'ajoutent pas.
- Le type de graphique (courbe, aire, barres) est enregistré avec une tendance. Un widget plus ancien s'affiche en courbe : ajoutez-le de nouveau pour changer son type.
- Si le tableau de bord a changé depuis son affichage (un collègue, un autre onglet), votre modification est refusée et la page se met à jour : refaites-la.
- Un widget compact résume l'analyse : un entonnoir montre ses barres (avec une répartition, la conversion de chaque groupe), une rétention sa courbe moyenne, une corrélation ses 6 premières lignes. Ouvrez l'analyse pour le détail.
- Si un widget échoue (paramètres devenus invalides), il affiche son erreur sans empêcher les autres de s'afficher.
- Les résultats sont calculés à l'ouverture : un tableau de bord chargé de widgets sur de longues périodes s'ouvre lentement.`,
    },
  ],
  related: ['tendances-et-evenements', 'entonnoirs', 'retention', 'partage-securise'],
};

export default guide;
