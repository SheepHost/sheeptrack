import type { Guide } from '../../guide.model';

const guide: Guide = {
  slug: 'feature-flags',
  category: 'flags',
  title: 'Feature flags',
  summary: 'Activez une fonctionnalité pour une partie des utilisateurs, avec des règles, un pourcentage, des variantes, une planification et un retour arrière.',
  sections: [
    {
      id: 'creer',
      title: 'Créer un flag et le lire dans le code',
      body: `Ouvrez [Feature flags](/flags) puis **Nouveau flag**.

- **Clé** : 1 à 100 caractères, lettres, chiffres et \`_ . : -\`. Elle sert dans votre code et ne change plus ensuite.
- **Environnement** : \`prod\` ou \`dev\`. Le même nom de clé peut exister dans les deux, avec des réglages séparés.
- Un nouveau flag est **inactif**, avec un déploiement de 100 %. Tant qu'il est inactif, il vaut « faux » pour tout le monde.

Le SDK lit l'environnement avec lequel il a été initialisé : option \`environment\`, ou \`data-env="dev"\` sur la balise script. Sans rien, c'est l'**Environnement par défaut** du projet ([Paramètres, Projet](/settings/project)), \`prod\` sauf si vous l'avez changé.

Dans le code (balise script) :

\`\`\`
if (SheepTrack.flags.isEnabled('nouveau-paiement')) { /* ... */ }
const variante = SheepTrack.flags.getVariant('couleur-bouton');
const payload = SheepTrack.flags.getPayload('couleur-bouton');
\`\`\`

Avec le paquet npm, importez \`flags\` depuis \`@sheeptrack/web\`.

**Qui peut modifier quoi**

- Lire les flags : tous les rôles, lecteur compris.
- Modifier un flag **dev** : membre, administrateur, propriétaire.
- Modifier un flag **prod** : administrateur ou propriétaire seulement. Les autres voient le message « Les flags de production ne peuvent être modifiés que par les propriétaires et administrateurs ».
- Le rôle pris en compte est celui que vous avez sur le projet. Un rôle défini dans [Organisation, Membres](/organization) remplace celui de l'organisation.
- Une clé API privée agit au plus comme un membre : elle ne peut pas modifier la production.

En prod, activer ou désactiver demande une confirmation, et enregistrer demande de retaper la clé du flag. Le changement arrive aux visiteurs en quelques dizaines de secondes (voir la dernière section).`,
    },
    {
      id: 'regles',
      title: 'Règles de ciblage',
      body: `Une règle est un **groupe** de conditions. Les conditions d'un groupe doivent **toutes** être vraies (ET). Les groupes sont testés dans l'ordre : le **premier qui correspond décide** (OU entre groupes). Sans aucun groupe, tout le monde est éligible.

Une condition porte sur une propriété de l'utilisateur ou de l'événement, par exemple \`$platform\`, \`app_version\` ou \`country\`. Opérateurs disponibles :

- **égal à**, **différent de**
- **est parmi**, **n'est pas parmi** : liste séparée par des virgules (\`a, b, c\`)
- **contient**, **ne contient pas** : sans tenir compte des majuscules
- **correspond à la regex**
- **supérieur à**, **supérieur ou égal**, **inférieur à**, **inférieur ou égal** : comparaison numérique
- **version au moins**, **version inférieure à** : comparaison de versions, par exemple \`app_version\` au moins \`2.4.0\`
- **est défini**, **n'est pas défini**

Si la propriété est absente, toute condition est fausse, sauf « n'est pas défini ».

Limites à l'enregistrement : 20 groupes par flag, 50 conditions par groupe. Une regex est refusée si elle dépasse 200 caractères, si elle est invalide, si elle contient une référence arrière ou une répétition imbriquée comme \`(a+)+\`. Une propriété de plus de 1024 caractères ne correspond jamais à une regex.

**Cohortes.** Cliquez sur **Ajouter une cohorte** pour cibler les membres d'une [cohorte](/cohorts) (opérateurs « est parmi » et « n'est pas parmi »). Un flag qui utilise une cohorte est évalué côté serveur (voir la dernière section).

**Vérifier.** Dans la section **Qui est inclus ?**, saisissez un identifiant utilisateur et des propriétés en JSON, puis **Évaluer**. Le résultat est « Inclus » ou « Exclu ». L'aperçu évalue la version enregistrée : enregistrez avant de tester.`,
    },
    {
      id: 'pourcentage',
      title: 'Déploiement en pourcentage et variantes',
      body: `Le champ **Déploiement** donne la part des utilisateurs qui reçoivent le flag. Le tirage est **stable** : il dépend de la clé du flag et de l'identifiant de l'utilisateur, donc la même personne obtient toujours le même résultat. Passer de 10 % à 25 % ajoute des utilisateurs sans retirer ceux qui l'avaient déjà.

Chaque groupe peut avoir son propre **Déploiement du groupe %**. Vide (« Hériter »), il reprend le pourcentage du flag.

Le tirage utilise l'identifiant courant. Avant \`identify\`, c'est l'identifiant anonyme ; après, c'est le vôtre. Une même personne peut donc changer de résultat à ce moment-là. Voir le guide sur l'identification des utilisateurs.

**Variantes.** Laissez la liste vide pour un flag booléen. Sinon, ajoutez des variantes (20 au plus) avec une clé unique et un poids ; les poids doivent totaliser 100. **Répartir équitablement** remplit les poids pour vous. Un groupe peut **forcer une variante** pour ses utilisateurs.

**Payloads.** Un payload est un JSON associé à une variante (100 Ko au plus au total). Pour un flag booléen, utilisez la clé \`true\`. Le code le lit avec \`getPayload\`.

Exemple : variantes \`control\` 50 et \`rond\` 50, déploiement 100 %. La moitié des utilisateurs voit \`control\`, l'autre \`rond\`. Pour mesurer l'effet, créez ensuite une expérience (guide « Expériences (tests A/B) »).`,
    },
    {
      id: 'planification',
      title: 'Dépendance et planification',
      body: `**Dépend de (doit être actif).** Choisissez un autre flag du même environnement. Le flag n'est servi actif que si le flag parent l'est, et le parent peut lui-même dépendre d'un autre. Un cycle est refusé. Si le parent est inactif ou introuvable, le flag dépendant est inactif. La liste affiche « bloqué par dépendance ».

**Planification.** Renseignez **Activer le** et/ou **Désactiver le**.

- Le serveur applique les dates en vérifiant chaque minute. Une date passée s'applique donc à la minute suivante.
- Une date appliquée est effacée. Si les deux dates sont échues en même temps, la plus récente l'emporte.
- Les deux dates doivent être différentes.
- L'application est enregistrée dans l'historique, auteur « planification ».

Exemple : activer le 1er décembre à 08:00 et désactiver le 8 décembre à 08:00 pour une opération limitée dans le temps.`,
    },
    {
      id: 'historique',
      title: 'Historique et retour arrière',
      body: `Chaque enregistrement crée une version (v1, v2...). L'onglet **Historique** liste les 200 dernières, avec la date, l'auteur (début de son identifiant) et la différence avant/après champ par champ. Les changements automatiques de la planification et ceux d'une expérience terminée y figurent aussi.

**Revenir à cette version** remet le flag dans l'état qu'il avait après cette version. C'est enregistré comme une **nouvelle version** : rien n'est effacé. Les dates de planification déjà passées ne sont pas restaurées.

Deux personnes qui modifient le même flag en même temps : la seconde reçoit « Le flag a été modifié ailleurs ». Rechargez la page et refaites votre changement.

Les créations, modifications, bascules, retours arrière et suppressions apparaissent aussi dans le journal d'audit de l'[organisation](/organization). **Supprimer le flag** est définitif ; les SDK reviennent à leur valeur par défaut (faux).`,
    },
    {
      id: 'evaluation',
      title: 'Évaluation côté SDK ou côté serveur',
      body: `**Par défaut, le SDK évalue dans le navigateur.** Il télécharge les définitions des flags, les évalue localement et les rafraîchit toutes les 30 secondes (option \`flagsPollMs\`), seulement quand l'onglet est visible. Un changement est donc visible environ 30 secondes au plus après l'enregistrement.

**Flags « server_only ».** Si une règle utilise une cohorte, une liste d'identifiants (propriété \`distinct_id\`) ou une adresse e-mail (propriété \`email\`), le flag passe en \`server_only\` automatiquement. Le badge s'affiche dans l'éditeur : « Évalué côté serveur uniquement ». Ses règles ne sont **jamais envoyées au navigateur**, ce qui évite d'exposer des listes de personnes. Le SDK demande alors le résultat au serveur (\`POST /i/v1/flags\`) en envoyant l'identifiant et les propriétés. Cet appel n'a lieu que si le SDK a le droit d'envoyer des données (voir le guide « Consentement et bannière »).

Votre propre serveur peut aussi appeler \`POST /i/v1/flags\` avec la clé publique du projet, un \`distinct_id\`, un \`environment\` et des \`properties\`. Il reçoit le résultat de tous les flags actifs du projet. Ces appels comptent dans « Évaluations de flags » de l'usage de l'organisation.

À la première évaluation d'un flag, le SDK envoie l'événement \`$feature_flag_called\`. Les expériences s'appuient sur lui.

**Avec la mesure exemptée**, tant que le visiteur n'a pas accepté la mesure d'audience, le SDK ne télécharge pas les flags : chaque flag renvoie sa valeur par défaut et aucune exposition n'est comptée. Ils sont évalués dès que le visiteur accepte.`,
    },
  ],
  related: ['experiences', 'cohortes', 'equipe-et-roles', 'consentement'],
};

export default guide;
