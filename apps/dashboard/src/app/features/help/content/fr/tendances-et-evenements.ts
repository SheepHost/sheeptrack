import type { Guide } from '../../guide.model';

const guide: Guide = {
  slug: 'tendances-et-evenements',
  category: 'analytics',
  title: 'Tendances et événements',
  summary: 'Voir les événements un par un, puis compter leur évolution dans le temps avec une ou plusieurs séries.',
  sections: [
    {
      id: 'questions',
      title: 'À quoi ça sert',
      body: `Deux vues complémentaires :

- **[Événements](/events)** liste les événements bruts reçus. Utilisez-la pour vérifier qu'un événement arrive et voir ses propriétés.
- **Tendances** compte un événement par heure, jour ou semaine. Utilisez-la pour répondre à « combien d'inscriptions par jour ? » ou « combien d'utilisateurs différents ont acheté cette semaine ? ».

La page [Tendances](/trends) a sa propre entrée dans la barre latérale, groupe Analyser.`,
    },
    {
      id: 'events',
      title: 'Explorer les événements',
      body: `1. Ouvrez [Événements](/events). La liste respecte la période, l'environnement, la version et la [cohorte](/help/cohortes) choisis en haut de page (7 derniers jours par défaut).
2. Remplissez un ou plusieurs champs : **Nom d'événement**, **Utilisateur**, **Session**. Les noms se complètent avec les événements des 7 derniers jours.
3. Pour filtrer sur une propriété, choisissez la propriété, un opérateur (**est**, **n'est pas**, **contient**, **est définie**, **n'est pas définie**) et une valeur, puis « Ajouter le filtre ». Les filtres se cumulent.
4. Cliquez sur « Appliquer ». La liste se charge par pages de 50 ; « Charger la suite » affiche les suivantes.
5. Cliquez sur une ligne pour voir l'événement complet en JSON. S'il appartient à une session, « Ouvrir la session » mène à son replay.

« Événements en direct » affiche les nouveaux événements au fil de l'eau, en deux secondes environ. Le champ Filtrer restreint l'affichage, Pause fige la liste. Le flux suit l'environnement choisi, pas la période ni la version. Utilisez-le juste après avoir installé le SDK pour vérifier que tout arrive.

Les événements dont le nom commence par \`$\` sont ceux du SDK (\`$pageview\`, \`$autocapture\`, \`$error\`...). Les vôtres n'ont pas de \`$\`.`,
    },
    {
      id: 'build',
      title: 'Construire une tendance',
      body: `Exemple : comparer les inscriptions aux visites pour obtenir un taux de conversion.

1. Dans « Tendances », la série **A** est préremplie avec \`$pageview\`. Remplacez-la par \`signup\` (vos propres noms d'événements).
2. Choisissez l'**Agrégat** :
   - **Nombre total** : combien de fois l'événement s'est produit.
   - **Utilisateurs uniques** : combien de personnes différentes l'ont déclenché.
   - **Somme**, **Moyenne**, **Minimum**, **Maximum**, **Médiane (p50)**, **p90**, **p99** : calculés sur une propriété numérique. Saisissez son nom dans « Propriété numérique », par exemple \`amount\`.
3. « Filtres » (sous la série) restreint la série à certains événements, par exemple \`plan\` est \`pro\`.
4. « Ajouter une série » ajoute B, C, D, E (5 séries au maximum). Ajoutez \`$pageview\` en B.
5. Avec au moins deux séries, le champ **Formule** apparaît. Saisissez \`A/B*100\` : le résultat est une courbe supplémentaire, ici le pourcentage de visites qui s'inscrivent. Opérateurs : \`+ - * /\` et parenthèses. Les lettres suivent l'ordre des séries affichées.
6. Choisissez l'**Intervalle** (Heure, Jour, Semaine) et le type de **Graphique** (Courbe, Aire, Barres).
7. « Répartition par propriété » découpe chaque série selon les valeurs d'une propriété, par exemple \`country\`. Seules les 5 valeurs les plus fréquentes sont gardées. Les événements sans la propriété forment la valeur \`(aucune)\`. La formule est désactivée quand une répartition est active.
8. « Comparer à la période précédente » ajoute en pointillés la période précédente : les mêmes jours décalés d'autant, arrêtés à la même heure si la période est en cours.

L'analyse se recalcule à chaque modification. L'adresse de la page contient la requête : copiez-la pour partager exactement la même vue.`,
    },
    {
      id: 'read',
      title: 'Lire le résultat',
      body: `- Passez la souris (ou les flèches du clavier) sur le graphique pour voir les valeurs de chaque série à une date. Les annotations du [tableau de bord](/dashboards) s'affichent sur le graphique.
- Les jours et semaines suivent le fuseau horaire du projet. Une semaine commence le lundi.
- « 7 derniers jours » compte aujourd'hui et les 6 jours d'avant, chacun depuis minuit : le dernier point est la journée en cours, donc souvent plus bas. « 24 dernières heures » part de l'heure actuelle.
- Pour **Nombre total**, **Somme** et **Utilisateurs uniques**, une période sans événement vaut 0. Pour une moyenne, un minimum, un maximum ou un percentile, elle reste vide : il n'y a rien à calculer.
- Un utilisateur identifié par \`identify\` compte comme une seule personne, même s'il a été vu avant sous un identifiant anonyme.
- Le tableau sous le graphique exporte les valeurs en CSV.
- « Ajouter à un tableau de bord » enregistre la tendance comme widget.`,
    },
    {
      id: 'limits',
      title: 'Pièges et limites',
      body: `- La colonne **Total** du tableau additionne les valeurs affichées. Pour « Utilisateurs uniques », un utilisateur actif trois jours est compté trois fois. Pour une moyenne, la somme n'a pas de sens. Lisez ces séries sur le graphique.
- Les agrégats numériques ignorent les événements dont la propriété est absente ou n'est pas un nombre (du texte \`"12"\` n'est pas compté).
- Une série dont le nom d'événement est vide ou dont l'agrégat numérique n'a pas de propriété est ignorée sans message.
- La période est limitée à 400 jours ; une période plus longue est raccourcie, et un message le dit. L'intervalle « Heure » sur 90 jours donne des milliers de points : réservez-le aux périodes courtes.
- Seuls les événements encore conservés sont comptés. La conservation est de 395 jours par défaut et se règle dans [Paramètres, Projet](/settings/project), section Conservation des données.
- Les événements écartés par l'échantillonnage du projet (« Événements conservés (%) ») n'existent pas : les chiffres sont alors inférieurs à la réalité.`,
    },
  ],
  related: ['entonnoirs', 'tableaux-de-bord', 'evenements-personnalises', 'concepts'],
};

export default guide;
