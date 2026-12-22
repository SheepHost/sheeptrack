import type { Guide } from '../../guide.model';

const guide: Guide = {
  slug: 'entonnoirs',
  category: 'analytics',
  title: 'Entonnoirs',
  summary: 'Mesurer combien d\'utilisateurs franchissent chaque étape d\'un parcours et où ils décrochent.',
  sections: [
    {
      id: 'questions',
      title: 'À quoi ça sert',
      body: `Un entonnoir suit les utilisateurs à travers une suite d'événements. Il répond à :

- Quelle part des visiteurs va jusqu'au bout (inscription, achat) ?
- À quelle étape perd-on le plus de monde ?
- Combien de temps met-on pour convertir ?
- Qui a décroché, et que s'est-il passé dans sa session ?

L'écran est [Entonnoirs](/funnels).`,
    },
    {
      id: 'build',
      title: 'Construire un entonnoir',
      body: `Exemple : inscription → premier projet → premier événement.

1. Ouvrez [Entonnoirs](/funnels). Saisissez dans l'étape 1 \`signup\`, dans l'étape 2 \`project_created\`. Les noms d'événements proposés viennent de votre projet.
2. « Ajouter une étape » pour la 3e : \`first_event_sent\`. Un entonnoir compte de 2 à 10 étapes. Les flèches ↑ ↓ réordonnent, × supprime.
3. « Filtres » sur une étape ne garde que les événements qui correspondent, par exemple \`plan\` est \`pro\`. Une étape **Page vue** (\`$pageview\`, l'étape 1 par défaut) a en plus un champ URL : \`/pricing\` ne garde que les pages dont l'adresse contient \`/pricing\`.
4. Cochez **Optionnelle** sur une étape intermédiaire que certains utilisateurs peuvent sauter. La première et la dernière étape ne peuvent pas l'être. En ordre strict, une étape optionnelle ne compte que si l'utilisateur l'a faite dans l'ordre : après l'étape précédente et avant l'étape obligatoire suivante. Faite seulement après l'étape obligatoire suivante, elle est sautée, et l'utilisateur continue quand même. Plusieurs étapes optionnelles à la suite doivent aussi arriver dans leur ordre : avec les étapes a, b, c, d (b et c optionnelles) et les événements a, c, b, d, b compte et c est sautée.
5. Dépliez **Options** (son résumé montre les réglages en cours) et réglez la **Fenêtre de conversion** (minutes, heures ou jours). Elle vaut 14 jours par défaut, 90 jours au maximum. En ordre strict, elle part du premier événement de l'étape 1 de l'utilisateur dans la période : s'il recommence plus tard, elle n'est pas relancée. Avec une fenêtre d'une heure, quelqu'un qui voit un produit lundi, puis revient et achète en dix minutes mardi n'est pas converti.
6. Choisissez l'**Ordre des étapes** :
   - **Strict** : les étapes doivent arriver dans l'ordre donné. D'autres événements peuvent s'intercaler.
   - **Souple** : toutes les étapes doivent avoir lieu dans la fenêtre, dans n'importe quel ordre.
7. Dans les mêmes options : « Répartition par propriété » (par exemple \`country\`, proposée parmi les propriétés vues dans le projet) compare les groupes, et « Comparer à la période précédente » ajoute un repère sur chaque barre. Les deux périodes laissent le même temps pour convertir : si la période affichée s'est terminée il y a deux jours, la précédente s'arrête aussi deux jours après sa fin.

Le résultat se met à jour à chaque changement. Chaque utilisateur est compté une fois, à partir de son premier événement de l'étape 1 dans la période.`,
    },
    {
      id: 'read',
      title: 'Lire le résultat',
      body: `- **Entrés** : utilisateurs ayant fait l'étape 1. **Convertis** : ceux qui ont fait la dernière. **Conversion** : le rapport des deux. **Temps médian de conversion** : durée médiane entre la première et la dernière étape.
- Chaque barre montre le nombre d'utilisateurs de l'étape et leur part de l'étape 1. La zone hachurée est la part perdue depuis l'étape précédente. Sous la barre : perte en nombre et en pourcentage, puis temps médian depuis l'étape 1.
- Avec une répartition, un sélecteur choisit le groupe affiché et un tableau compare les groupes (5 valeurs au maximum, \`(none)\` pour les événements sans la propriété).
- **Revenu** et **Acheteurs** s'affichent quand le projet dit quel événement est un achat : voir [Revenu](/help/revenu).
- **Cliquez sur une étape (à partir de la 2) pour lister les utilisateurs perdus avant elle** : identifiant, dernier événement et lien « Ouvrir le replay » vers leur dernière session. C'est le moyen le plus rapide de comprendre un décrochage. Le replay n'existe que si la session a été enregistrée : voir Replays.
- Au-dessus de cette liste, **Problèmes rencontrés** dit combien de ces utilisateurs ont eu une erreur, une requête en échec ou des clics de rage pendant la session où ils se sont arrêtés, avec les trois erreurs et les trois requêtes les plus fréquentes. Cliquez sur une erreur pour l'ouvrir. Un problème présent dans la session n'est pas forcément la cause du départ : regardez un ou deux replays pour vérifier. Les erreurs marquées comme ignorées ne sont pas comptées. Au-delà de 2 000 abandons, le calcul porte sur les 2 000 plus récents.
- Le tableau de pertes se charge par pages de 100 (« Charger plus »).`,
    },
    {
      id: 'limits',
      title: 'Pièges et limites',
      body: `- L'étape 1 doit tomber dans la **période** choisie en haut de page. Les suivantes peuvent arriver après la fin de la période, tant qu'elles tiennent dans la fenêtre de conversion. Un utilisateur dont l'étape 1 date d'avant la période est compté à son premier événement dans la période.
- L'identité est unifiée : un visiteur anonyme qui s'identifie ensuite est une seule personne.
- La fenêtre de conversion est une durée depuis l'étape 1, pas une durée entre deux étapes.
- On ne peut pas lister les utilisateurs perdus à une étape optionnelle.
- « Strict » ne signifie pas « consécutif » : seules les étapes suivantes sont contraintes.
- Une étape sans nom est ignorée. Avec moins de deux étapes nommées, rien n'est calculé.
- « Ajouter à un tableau de bord » enregistre l'entonnoir, période comprise : voir Tableaux de bord.`,
    },
  ],
  related: ['tendances-et-evenements', 'replays', 'retention', 'tableaux-de-bord'],
};

export default guide;
