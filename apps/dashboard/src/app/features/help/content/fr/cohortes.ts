import type { Guide } from '../../guide.model';

const guide: Guide = {
  slug: 'cohortes',
  category: 'analytics',
  title: 'Cohortes',
  summary: 'Regrouper des utilisateurs par règles ou par liste d\'identifiants, pour filtrer les analyses et les replays, ou cibler des feature flags.',
  sections: [
    {
      id: 'questions',
      title: 'À quoi ça sert',
      body: `Une cohorte est un groupe nommé d'utilisateurs : « abonnés Pro », « ont acheté au moins 2 fois ce mois-ci », « testeurs bêta ». Une fois créée, elle sert à deux choses : regarder ce que fait ce groupe dans vos analyses et vos replays, et réserver une fonctionnalité à ce groupe dans les règles d'un [feature flag](/flags).

Les cohortes se gèrent dans [Cohortes](/cohorts).`,
    },
    {
      id: 'filter',
      title: 'Filtrer une analyse ou les replays par cohorte',
      body: `Le plus court : ouvrez la cohorte, puis cliquez sur **Voir la rétention** ou **Voir les replays**. Le filtre est déjà posé.

Depuis une analyse :

1. Cliquez sur « Filtres », en haut de la page.
2. Dans **Dans la cohorte**, choisissez le groupe à garder. Dans **Pas dans la cohorte**, choisissez celui à laisser de côté. Vous pouvez utiliser les deux : « abonnés Pro » sans « équipe interne », par exemple.
3. Une ligne en haut de la page rappelle la cohorte choisie. « Retirer le filtre » revient à tout le monde.

Le filtre vous suit d'une page à l'autre : aperçu, tendances, événements, entonnoirs, rétention, parcours, tableaux de bord et replays. Il est aussi dans l'adresse de la page, donc un lien partagé avec un collègue ouvre la même vue. Une analyse ajoutée à un tableau de bord garde sa cohorte.

Les erreurs et les heatmaps n'ont pas ce filtre : leurs chiffres ne sont pas gardés par utilisateur. La page le dit quand une cohorte est choisie.

Le filtre porte sur les membres actuels de la cohorte, même si vous regardez une période ancienne.

Par l'API : \`filters.cohortIds\` pour garder et \`filters.excludeCohortIds\` pour exclure dans les analyses, \`cohortIds\` et \`excludeCohortIds\` dans la liste des sessions.`,
    },
    {
      id: 'dynamic',
      title: 'Créer une cohorte dynamique',
      body: `Une cohorte dynamique se recalcule à partir de règles.

1. Dans [Cohortes](/cohorts), cliquez sur « Nouvelle cohorte », donnez un nom, laissez le type **Dynamique**.
2. **Correspondance** : « Toutes les règles » (intersection) ou « Une règle » (union).
3. **Propriétés de la personne** : filtres sur les propriétés enregistrées par \`identify\`, par exemple \`plan\` est \`pro\`. Mêmes opérateurs que partout : est, n'est pas, contient, >, >=, <, <=, dans la liste, est défini, n'est pas défini.
4. **Comportement** : « Ajouter un comportement », puis un événement, un comparateur (>=, >, est, <=, <), un nombre et une durée. Exemple : \`purchase\`, >=, 2 fois sur les 30 derniers jours. La durée va de 1 à 400 jours.
5. Enregistrez. La cohorte est calculée tout de suite et ouverte.

Exemple complet : « Acheteurs Pro actifs » = correspondance « Toutes les règles », propriété \`plan\` est \`pro\`, comportement \`purchase\` >= 1 fois sur les 30 derniers jours.`,
    },
    {
      id: 'static',
      title: 'Créer une cohorte statique',
      body: `Une cohorte statique est une liste fixe d'identifiants (les identifiants utilisateur passés à \`identify\`).

1. « Nouvelle cohorte », type **Statique**.
2. Choisissez un fichier CSV ou collez les identifiants : un par ligne. Une première ligne \`distinct_id\` est ignorée, les doublons aussi. Le nombre d'identifiants détectés s'affiche.
3. Enregistrez.

Pour changer la liste plus tard, ouvrez la cohorte et utilisez « Remplacer les membres par un fichier CSV » : la nouvelle liste remplace l'ancienne.`,
    },
    {
      id: 'manage',
      title: 'Suivre et maintenir une cohorte',
      body: `La page d'une cohorte montre son type, son nombre de membres, la date du dernier calcul et la liste des membres (« Charger plus » pour la suite).

- **Recalculer** (cohortes dynamiques) relance le calcul immédiatement. Sinon, toutes les cohortes dynamiques sont recalculées automatiquement toutes les heures.
- Modifier les règles puis « Enregistrer » recalcule aussitôt.
- **Exporter en CSV** télécharge les identifiants des membres.
- **Supprimer** retire la cohorte. Les analyses filtrées dessus ne correspondront plus.`,
    },
    {
      id: 'limits',
      title: 'Pièges et limites',
      body: `- Les membres d'une cohorte dynamique sont **figés entre deux calculs**. Un utilisateur qui remplit les conditions n'entre dans la cohorte qu'au prochain recalcul, au plus une heure plus tard.
- Une cohorte contient au plus 100 000 membres. Au-delà, le calcul est refusé.
- Les règles de comportement comptent les événements. Elles ne peuvent pas retrouver les personnes qui n'ont **jamais** fait un événement. Avec « < », « <= » ou « est », la comparaison ne porte que sur les personnes qui l'ont fait au moins une fois : « < 3 fois » signifie 1 ou 2 fois.
- Les règles sur les propriétés de la personne ne voient que les utilisateurs identifiés, avec les propriétés envoyées par \`identify\`. Cela suppose le consentement « Personnalisation » : voir Identifier les utilisateurs.
- Les identifiants d'une cohorte statique doivent être exactement ceux envoyés à \`identify\` (majuscules comprises).
- Si votre rôle ne donne pas accès aux données personnelles, vous ne pouvez filtrer qu'avec les cohortes bâties sur des événements. Les listes fixes et les règles sur les propriétés désignent des personnes précises.
- Dans un flag, une cohorte exige une évaluation côté serveur : le flag n'est alors pas envoyé aux SDK.`,
    },
  ],
  related: ['retention', 'replays', 'feature-flags', 'identifier-utilisateurs', 'parcours'],
};

export default guide;
