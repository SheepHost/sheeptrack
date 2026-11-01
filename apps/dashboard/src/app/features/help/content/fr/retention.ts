import type { Guide } from '../../guide.model';

const guide: Guide = {
  slug: 'retention',
  category: 'analytics',
  title: 'Rétention',
  summary: 'Savoir quelle part des utilisateurs revient après leur premier passage, jour après jour ou semaine après semaine.',
  sections: [
    {
      id: 'questions',
      title: 'À quoi ça sert',
      body: `La rétention répond à : « parmi les personnes qui ont commencé un jour donné, combien reviennent ensuite ? ». Elle mesure si le produit est utilisé dans la durée, pas seulement essayé.

L'écran est [Rétention](/retention).`,
    },
    {
      id: 'build',
      title: 'Construire une analyse',
      body: `Exemple : parmi ceux qui s'inscrivent, qui revient créer un projet ?

1. Ouvrez [Rétention](/retention).
2. **Événement de départ** : \`signup\`. Il fixe la cohorte de chaque personne.
3. **Événement de retour** : \`project_created\`. C'est ce qui compte comme « être revenu ». Gardez \`$pageview\` pour mesurer le simple retour sur le site.
4. **Période** : Jour ou Semaine. **Colonnes** : 4, 8, 12 ou 26 périodes suivantes.
5. Dépliez « Filtres sur l'événement de départ » pour restreindre les cohortes, par exemple \`plan\` est \`pro\`. Ces filtres ne s'appliquent qu'à l'événement de départ.
6. « Ajouter à un tableau de bord » enregistre l'analyse.`,
    },
    {
      id: 'read',
      title: 'Lire la matrice',
      body: `- Chaque ligne est une cohorte : les personnes dont le **premier** événement de départ dans la période tombe ce jour (ou cette semaine). La colonne « Utilisateurs » donne sa taille.
- Les colonnes \`D0, D1, D2...\` (ou \`W0, W1...\`) comptent les périodes écoulées depuis le départ. \`D0\` est le jour même, \`D1\` le lendemain.
- Une cellule affiche le pourcentage de la cohorte qui a fait l'événement de retour à cette période. Passez dessus pour voir le nombre de personnes. Plus la teinte est foncée, plus le taux est élevé, relativement au meilleur taux de la matrice.
- La première ligne, « Moyenne », et la courbe au-dessus donnent la rétention moyenne par colonne, pondérée par la taille des cohortes.
- Une cellule vide correspond à une période qui n'a pas encore eu lieu : ce n'est pas un zéro.`,
    },
    {
      id: 'limits',
      title: 'Pièges et limites',
      body: `- Les cohortes se forment dans la **période** choisie en haut de page. Prenez-la assez longue pour avoir plusieurs cohortes : 7 jours donne 7 lignes en mode Jour, 1 ou 2 en mode Semaine.
- Une personne n'appartient qu'à une cohorte, celle de son premier événement de départ dans la période.
- Le retour est compté dès la période de départ. Si l'événement de retour diffère de l'événement de départ, \`D0\` n'est donc pas forcément à 100 % : il mesure ceux qui ont aussi fait l'événement de retour ce jour-là.
- Les jours et semaines suivent le fuseau horaire du projet ; les semaines commencent le lundi.
- Avec peu de personnes par cohorte, les pourcentages varient beaucoup : regardez les effectifs avant de conclure.`,
    },
  ],
  related: ['cohortes', 'parcours', 'entonnoirs', 'tendances-et-evenements'],
};

export default guide;
