import type { Guide } from '../../guide.model';

const guide: Guide = {
  slug: 'usage-et-plan',
  category: 'admin',
  title: 'Consommation, quotas et plan',
  summary: 'Suivez la consommation mensuelle de l\'organisation, comprenez les limites du plan et ce qui se passe quand un quota est atteint.',
  sections: [
    {
      id: 'usage',
      title: 'Lire l\'usage du mois',
      body: `Ouvrez [Organisation](/organization), onglet **Consommation**. Tous les rôles peuvent le voir.

La page affiche la **période** (le mois civil, en UTC, par exemple \`2026-11\`) et une carte par compteur :

- **Événements** : événements acceptés depuis le début du mois.
- **Sessions de replay** : sessions qui ont envoyé au moins un fragment ce mois-ci.
- **Volume de replay** : taille des fragments reçus, en Go.
- **Évaluations de flags** : évaluations faites par le serveur, c'est-à-dire les appels \`POST /i/v1/flags\` (chaque appel compte autant que de flags actifs évalués). Ce compteur n'a pas de limite.
- **Projets** : nombre de projets de l'organisation.

Chaque carte indique « Limite : n » ou « Sans limite ». Le graphique « Part des limites du plan consommée » montre, pour les compteurs qui ont une limite, le pourcentage atteint.

Les compteurs sont agrégés en mémoire et enregistrés toutes les 10 secondes : ils peuvent avoir quelques secondes de retard. Une tâche de contrôle compare chaque nuit les compteurs aux données stockées.`,
    },
    {
      id: 'serie',
      title: 'La série journalière',
      body: `Sous les cartes, **Consommation par jour** trace un compteur au choix (**Compteur affiché**) pour chaque jour du mois, du 1er à aujourd'hui, jours UTC.

- Les jours sans activité valent 0.
- La série est recalculée à chaque ouverture à partir des données stockées.
- **Évaluations de flags** vaut toujours 0 dans la série : ce compteur n'existe que par mois.

Exemple : le graphique montre un pic le 12 à 14 000 événements. Ouvrez [Événements](/events) sur cette journée pour voir quel événement l'explique.`,
    },
    {
      id: 'plan',
      title: 'Plans et limites',
      body: `L'onglet **Plan** affiche le nom du plan de l'organisation, ou « Limites par défaut » si elle n'en a pas, avec ces limites :

- **Projets**
- **Événements par mois**
- **Sessions de replay par mois**
- **Volume de replay par mois** (en octets)
- **Débit d'ingestion** (requêtes par seconde pour toute l'organisation)

Une limite absente du plan veut dire **sans limite**. Sans plan, seul le débit d'ingestion est limité, à 1000 requêtes par seconde.

Sans facturation en ligne, les plans sont créés et attribués par l'**opérateur de l'instance**, c'est-à-dire les adresses listées dans \`OPERATOR_EMAILS\`. Les propriétaires d'organisation ne modifient pas leurs limites : « Les modifications sont faites par l'opérateur de l'instance. » Un changement de plan s'applique en 30 secondes environ, sans redémarrage.

Un plan peut aussi activer ou non des fonctions. Par exemple, sans la fonction SSO, le SSO d'organisation est refusé (voir le guide « SSO par organisation »).`,
    },
    {
      id: 'abonnement',
      title: 'Changer de plan (abonnement)',
      body: `Quand l'instance propose la facturation en ligne, l'onglet **Plan** d'[Organisation](/organization) affiche une carte **Abonnement** sous les limites, avec les plans en vente :

- **Gratuit** : 1 projet, les quotas gratuits, aucun module premium.
- **Starter** : 5 projets, des quotas plus larges que le plan gratuit, aucun module premium. Un prix fixe par mois, sans siège. Il n'apparaît que si l'instance le vend.
- **Premium** : projets illimités, les résumés IA des sessions (avec une limite mensuelle fixée par l'opérateur de l'instance), suivi des visites en direct, replays longue durée et export vers S3, avec des quotas plus larges. Un prix fixe par mois.
- **Entreprise** : tout Premium, plus le SSO et le journal d'audit avancé, avec les quotas les plus larges. Le prix est **par siège** et par mois.

Sur chaque carte : le prix, les quotas, les modules inclus et un bouton.

- **Consommation du mois** : une barre par quota (événements, sessions de replay, stockage des replays) et une pour les projets, face aux limites. La barre d'un quota devient orange à partir de 80 % et rouge à 100 %. Sans limite, aucune barre n'est tracée.
- **Devise** : choisissez parmi les devises proposées par l'instance. Un plan sans prix dans la devise choisie est signalé et son bouton est désactivé. Une fois l'abonnement commencé, la devise ne change plus.
- **Sièges** (plan Entreprise) : un siège est un membre de l'organisation. Il en faut **au moins 3**, et jamais moins que le nombre de membres. Le total mensuel suit le nombre de sièges. Si tous les sièges payés sont pris (membres et invitations en attente), une nouvelle invitation est refusée avec le message « Tous les sièges du plan Entreprise sont utilisés » : ajoutez des sièges ici, puis réinvitez.
- **Choisir Starter**, **Choisir Premium** ou **Choisir Entreprise** ouvre la page de paiement sécurisée de Stripe ; au retour, l'abonnement s'applique en quelques secondes.
- **Passer à un plan supérieur** (Starter vers Premium, Premium vers Entreprise) ou **ajouter des sièges** : facturé tout de suite au prorata, sans repasser par la page de paiement, et appliqué dès que le paiement passe. Si le paiement échoue, rien ne change.
- **Passer à un plan inférieur** (Entreprise vers Premium, Premium vers Starter) ou **retirer des sièges** : appliqué à la fin de la période déjà payée, sans remboursement. Vous gardez le plan actuel jusqu'à cette date, et la carte l'indique. D'ici là, **Garder** suivi du nom du plan annule le changement, sans frais.
- **Projets en trop** : si vous avez plus de projets que le nouveau plan n'en comprend, aucun n'est supprimé ni arrêté. Ils continuent tous de collecter ; vous ne pouvez plus en créer tant que vous n'êtes pas repassé sous la limite.
- **Résilier** se fait dans le portail Stripe (**Gérer l'abonnement et les factures**, qui sert aussi aux moyens de paiement et aux factures). Le plan reste actif jusqu'à la fin de la période payée, puis l'organisation revient au plan gratuit. Tant que la date n'est pas passée, le bouton **Reprendre l'abonnement** annule la résiliation.
- **Statut** : Actif, Essai, Paiement en retard (le plan reste actif pendant que Stripe réessaie), Résilié.

Un module hors de votre plan n'est pas caché : l'écran qui en a besoin (journal d'audit) affiche une carte **Module premium** avec un lien vers cet onglet.

Seul le **propriétaire** de l'organisation souscrit ou gère l'abonnement ; les autres membres voient le plan et le statut. Sur une instance auto-hébergée sans facturation, la carte indique que la facturation n'est pas activée, et les plans sont attribués par l'opérateur.`,
    },
    {
      id: 'limites',
      title: 'Quand une limite est atteinte',
      body: `Les quotas mensuels se remettent à zéro au changement de mois UTC.

**Avertissements** : quand un quota (événements, sessions de replay, stockage des replays) atteint 80 %, puis 100 %, les propriétaires et administrateurs de l'organisation reçoivent un e-mail, une fois par mois et par quota, dans la langue choisie dans le tableau de bord. Un bandeau en haut de chaque page montre le même état à tous les membres tant que le quota ne change pas ; on peut le masquer.

- **Événements** : une fois la limite atteinte, les envois d'événements reçoivent une erreur 429 (réessayer dans une heure). Ces événements ne sont pas enregistrés.
- **Sessions et volume de replay** : le contrôle se fait au premier fragment de chaque session. Une session déjà commencée continue ; les nouvelles sont refusées jusqu'au mois suivant.
- **Quota replay du projet** : en plus du plan, chaque projet peut limiter ses sessions de replay par mois dans [Paramètres, Projet](/settings/project) (section Conservation des données). Vide veut dire « Illimité ».
- **Projets** : créer un projet au-delà de la limite du plan (1 avec Gratuit, 5 avec Starter) est refusé. Les projets existants ne sont jamais arrêtés pour cette raison.
- **Débit d'ingestion** : au-delà du débit autorisé, les requêtes reçoivent une erreur 429 avec un délai avant nouvel essai. Par ailleurs, une clé publique est limitée à 100 requêtes par seconde.

**Crédits** : avec Premium et Entreprise, le propriétaire peut activer « utiliser les crédits au-delà des quotas » dans [Organisation, Plan](/organization?tab=plan). La collecte continue alors au-delà d'un quota tant que le solde de crédits est au-dessus de zéro, et cet usage est payé en points (achetés par packs, par carte ; les points n'expirent jamais). La page Plan montre le solde, les tarifs, l'usage supplémentaire du mois et l'historique.

Les SDK réessaient avec un délai croissant après un 429, jamais sur les autres erreurs 4xx.

Une organisation que l'opérateur a **suspendue** n'accepte plus aucun envoi (erreur 403).`,
    },
  ],
  related: ['projets-et-cles', 'replays', 'rgpd-et-retention', 'equipe-et-roles'],
};

export default guide;
