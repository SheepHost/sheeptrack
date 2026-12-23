import type { Guide } from '../../guide.model';

const guide: Guide = {
  slug: 'experiences',
  category: 'flags',
  title: 'Expériences (tests A/B)',
  summary: 'Comparez les variantes d\'un flag sur un objectif mesurable, lisez les résultats et déployez la gagnante.',
  sections: [
    {
      id: 'principe',
      title: 'Comment ça marche',
      body: `Une expérience repose sur un **flag multivarié** : un flag avec au moins deux variantes (voir le guide « Feature flags »). Le flag répartit les utilisateurs entre les variantes ; l'expérience compte combien d'entre eux atteignent un **objectif**.

- **Exposition** : la première fois qu'un utilisateur évalue le flag, le SDK envoie l'événement \`$feature_flag_called\`. Cet utilisateur est rangé dans la variante qu'il a vue. Un utilisateur qui a vu plusieurs variantes pendant l'expérience est exclu des deux côtés.
- **Conversion** : l'utilisateur déclenche l'objectif après son exposition.
- Seuls comptent les événements de l'environnement du flag : une expérience sur un flag \`prod\` ignore ce qui vient de \`dev\`. Utilisez une clé de flag réservée à l'expérience.
- Un visiteur qui refuse la mesure d'audience n'envoie pas ces événements : il n'est pas compté. Voir le guide « Consentement et bannière ».`,
    },
    {
      id: 'creer',
      title: 'Créer et lancer une expérience',
      body: `Ouvrez [Expériences](/experiments) puis **Nouvelle expérience**.

- 1. **Nom** de l'expérience.
- 2. **Flag à deux versions ou plus** : la liste n'affiche que les flags avec au moins deux variantes (voir ci-dessous pour un flag activé ou désactivé). Le champ « Répartition » rappelle les poids définis dans le flag ; ils se règlent dans le flag, pas ici.
- 3. **Objectif** :
- **Événement** : le nom d'un événement, par exemple \`purchase\`.
- **Entonnoir** : de 2 à 10 étapes, un événement par ligne. L'utilisateur convertit s'il suit les étapes dans l'ordre après son exposition.
- **Revenu** : ce que rapporte en moyenne chaque utilisateur exposé. Il faut d'abord avoir configuré le [revenu](/help/revenu). Si vous vendez en plusieurs devises, choisissez celle à comparer : les achats dans une autre sont laissés de côté.
- 4. **Durée (jours)** : de 1 à 365, 14 par défaut. C'est un repère : l'expérience ne s'arrête pas toute seule, la page affiche « N jours restants ».
- 5. **Effet minimal détectable %** : la plus petite différence relative qui vous intéresse, de 0,1 à 1000, 10 par défaut. Elle sert à calculer l'échantillon minimal.
- 6. **Hypothèse** : texte libre, pour garder la raison du test.

**Avez-vous assez de visiteurs ?** Dès que le flag et l'objectif sont choisis, la fenêtre indique combien de personnes il faut dans chaque version et combien de jours cela prendra au rythme actuel. Le calcul part des 30 derniers jours, dans l'environnement du flag. Si la durée choisie est trop courte, un message le dit. Si personne n'a encore atteint l'objectif, vous pouvez saisir le taux que vous attendez. C'est un ordre de grandeur : avec un flag qui cible une partie des visiteurs, cela peut prendre plus longtemps.

L'expérience est créée en **Brouillon**. **Démarrer** la passe **En cours** et fixe la date de départ : seules les expositions à partir de cet instant comptent. Tout rôle membre ou supérieur peut créer et démarrer une expérience. Le bouton **Supprimer** efface un brouillon ou une expérience terminée, avec ses résultats ; une expérience en cours doit d'abord être arrêtée.

Exemple : le flag \`bouton-achat\` a deux variantes, \`control\` et \`vert\`. L'objectif est l'événement \`purchase\`, la durée 14 jours, l'effet minimal 10 %.`,
    },
    {
      id: 'flag-simple',
      title: 'Tester un flag activé ou désactivé',
      body: `Un flag qui est seulement activé ou désactivé ne peut pas être comparé tel quel. Quand quelqu'un ne voit pas la nouveauté, le SDK enregistre la même chose que la raison soit le tirage au sort, le ciblage ou un flag coupé. Les personnes exclues par le ciblage compteraient à tort dans le groupe témoin.

Dans **Nouvelle expérience**, ouvrez **Un flag manque dans la liste ?**, choisissez le flag et cliquez sur **Créer la version à deux variantes**. La copie s'appelle \`nom-du-flag-ab\` :

- tout le public visé entre dans le test ;
- le pourcentage de déploiement de l'ancien flag devient la part de la nouvelle version (50/50 s'il était à 0 ou à 100) ;
- les conditions de ciblage sont reprises, les groupes exclus (0 %) le restent, les autres pourcentages par groupe sont retirés ;
- le flag d'origine ne change pas.

Il reste un changement dans le code : remplacez la lecture de l'ancien flag par \`getVariant('nom-du-flag-ab') === 'variant'\` (même nom sur le web et sur Android). La copie d'un flag de production est réservée aux propriétaires et administrateurs.`,
    },
    {
      id: 'resultats',
      title: 'Lire les résultats',
      body: `Ouvrez l'expérience et utilisez **Actualiser** pour recalculer pendant qu'elle tourne.

- **Utilisateurs exposés** et **Conversions** : totaux sur toutes les variantes.
- **Échantillon minimal par variante** : le nombre d'utilisateurs nécessaires pour détecter l'effet minimal choisi, avec un seuil de 5 % (partagé entre les variantes, voir plus bas) et une puissance de 80 %. La barre montre l'avancement de la plus petite variante. Tant qu'elle n'est pas pleine, la carte dit combien de personnes manquent et environ combien de jours il faut encore : les chiffres sont trop fragiles pour décider.
- **Verdict** : « X est en tête » quand la meilleure variante est significative face au contrôle, ou que sa probabilité d'être la meilleure dépasse 95 %. Il faut aussi assez de conversions dans chaque variante. Sinon « Pas de décision à ce stade ». Le **Chi²** donne la valeur p globale entre toutes les variantes.

Le tableau, une ligne par variante :

- **Conversion** : conversions divisées par utilisateurs exposés.
- **Gain relatif** : écart de conversion avec le **contrôle**, en proportion du taux du contrôle.
- **Intervalle à 95 % (écart)** : fourchette de l'écart absolu avec le contrôle. Si elle contient 0, rien n'est prouvé.
- **p** et **Significatif** : test de comparaison de deux proportions, seuil 5 %. « oui » veut dire p inférieur à 0,05, avec assez de conversions pour que le test soit fiable.
- Avec **plusieurs variantes face au contrôle**, le seuil est partagé entre elles : pour deux variantes, p doit être inférieur à 0,025 et la colonne devient « Intervalle à 97,5 % ». Une ligne sous le tableau le rappelle.
- **P(meilleure)** : probabilité estimée que cette variante ait le meilleur taux réel (approche bayésienne).

Le **contrôle** est la variante nommée \`control\` si elle existe, sinon la première variante du flag.

Un avertissement s'affiche si **la répartition observée ne suit pas les poids du flag** : l'affectation ou le suivi a un problème, ne vous fiez pas aux résultats tant qu'il n'est pas corrigé.

Avec un objectif **Revenu**, le tableau compare le **revenu par personne** : la somme des achats faits après l'exposition, remboursements déduits, divisée par le nombre d'utilisateurs exposés. Ceux qui n'achètent rien comptent pour zéro. Le test est celui de Welch, adapté à des montants très dispersés. Aucun verdict n'est donné sous 30 acheteurs par variante, et l'échantillon minimal est souvent bien plus grand que pour une conversion.

Deux règles simples : attendez l'échantillon minimal avant de conclure, et ne vous fiez pas à un « Significatif » isolé sur quelques dizaines d'utilisateurs.`,
    },
    {
      id: 'terminer',
      title: 'Arrêter et déployer la gagnante',
      body: `**Arrêter** est réservé aux propriétaires et administrateurs, car cela peut modifier un flag de production.

- 1. Cliquez sur **Arrêter**.
- 2. Choisissez une **Variante gagnante**, ou laissez vide pour ne rien changer au flag.
- 3. Confirmez. Pour un flag de production avec une gagnante, retapez la clé du flag.

Les résultats sont alors **figés** à cet instant. S'ils ne peuvent pas être calculés tout de suite, l'expérience s'arrête quand même et **Réessayer** les calcule ensuite, sur les données jusqu'à l'arrêt. Une expérience arrêtée ne peut pas être relancée ; créez-en une nouvelle si besoin.

Si vous avez choisi une gagnante, le flag est mis à jour : actif, déploiement 100 %, poids 100 sur la gagnante et 0 sur les autres. Les conditions de ses règles de ciblage restent, mais les pourcentages et les variantes forcées par groupe sont retirés pour que la gagnante atteigne tout le monde ; un groupe à 0 % reste exclu. Le changement est une nouvelle version dans l'historique du flag, donc vous pouvez revenir en arrière (voir le guide « Feature flags »). Le flag peut ensuite être supprimé du code quand la gagnante est stable.`,
    },
  ],
  related: ['feature-flags', 'entonnoirs', 'evenements-personnalises', 'consentement'],
};

export default guide;
