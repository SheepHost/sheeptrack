import type { Guide } from '../../guide.model';

const guide: Guide = {
  slug: 'equipe-et-roles',
  category: 'admin',
  title: 'Équipe et rôles',
  summary: 'Les quatre rôles et leurs droits réels, le rôle par projet, et les invitations par lien valable 7 jours.',
  sections: [
    {
      id: 'roles',
      title: 'Les quatre rôles',
      body: `Chaque membre a un rôle dans l'organisation. Les droits ci-dessous sont ceux appliqués par le serveur.

**Lecteur**
- Lit les analyses, les sessions et leurs replays, les flags, les expériences, les cohortes et les tableaux de bord, ainsi que l'usage de l'organisation.
- Ne peut rien modifier. Ne voit pas les clés API, la page Consentement, les membres ni le journal d'audit.

**Membre** : tout ce que fait le lecteur, plus
- créer et modifier les flags **dev**, les expériences (créer, démarrer, supprimer), les cohortes, les tableaux de bord et les tendances ;
- créer des liens de partage de replay.

**Administrateur** : tout ce que fait le membre, plus
- modifier les flags **prod** et **arrêter** une expérience ;
- créer, modifier et supprimer des projets, gérer les clés API et renouveler la clé publique ;
- gérer le consentement, exporter ou effacer les données d'une personne, supprimer une session ;
- inviter, changer le rôle et retirer des membres (sauf les propriétaires), voir le journal d'audit ;
- changer le nom de l'organisation.

**Propriétaire** : tout ce que fait l'administrateur, plus
- accorder ou retirer le rôle propriétaire, inviter un propriétaire ;
- configurer le SSO de l'organisation, exporter l'organisation, demander sa suppression, accepter le contrat de traitement des données ;
- donner au support un accès pour une durée limitée, et le retirer ([Organisation](/organization?tab=privacy), onglet **Contrats et confidentialité**) ;
- souscrire un abonnement et gérer la facturation (si l'instance la propose).

Une organisation garde toujours au moins un propriétaire : le dernier ne peut ni être rétrogradé ni retiré.

Une clé API privée agit au plus comme un **membre** (si elle a le périmètre « write ») ou comme un lecteur. Elle n'atteint jamais les actions réservées aux administrateurs.

Le dashboard n'affiche que les boutons permis par votre rôle sur le projet sélectionné : un lecteur ne voit pas « Nouveau tableau de bord », « Partager » ou « Supprimer ». Le serveur applique les mêmes règles, quel que soit l'outil utilisé.`,
    },
    {
      id: 'projet',
      title: 'Changer le rôle sur un seul projet',
      body: `Dans [Organisation, Membres](/organization), la colonne **Rôle sur ce projet** (projet sélectionné en haut de page) remplace, pour ce projet seulement, le rôle d'organisation d'un membre. « Hérité » signifie qu'il garde son rôle d'organisation.

Exemple : une personne membre de l'organisation peut être administratrice du projet « Site vitrine » et lectrice sur les autres projets, ou l'inverse.

- Les rôles possibles sont lecteur, membre et administrateur. Le rôle d'un propriétaire ne se surcharge pas.
- Le rôle du projet s'applique aux actions du projet : flags, consentement, clés, etc.
- Les écrans de l'[organisation](/organization) (membres, journal d'audit) utilisent le rôle d'organisation.
- Retirer un membre de l'organisation supprime aussi ses rôles par projet.`,
    },
    {
      id: 'inviter',
      title: 'Inviter quelqu\'un',
      body: `Réservé aux administrateurs et propriétaires. Ouvrez [Organisation](/organization), onglet **Membres**, puis **Inviter quelqu'un**.

- 1. Saisissez l'adresse e-mail et choisissez le rôle.
- 2. Cliquez sur **Envoyer l'invitation**.

La personne reçoit un lien **à usage unique, valable 7 jours**. Si l'instance n'a pas de serveur d'e-mail configuré (\`SMTP_URL\`), rien n'est envoyé : le dashboard affiche le lien une seule fois, juste après l'invitation ou le renvoi. Copiez-le et transmettez-le vous-même.

Quand la personne ouvre le lien, la page indique l'organisation qui l'invite et l'adresse invitée :
- sans compte, elle choisit un mot de passe (10 caractères au minimum) et rejoint l'organisation ;
- avec un compte, elle se connecte d'abord, avec **la même adresse e-mail que l'invitation** ; sinon le dashboard propose de se déconnecter ;
- si son organisation impose le SSO, la page propose **Continuer avec le SSO** puis revient à l'invitation.

Seul un propriétaire peut inviter un propriétaire.`,
    },
    {
      id: 'suivre',
      title: 'Renvoyer, révoquer, retirer',
      body: `La liste **Invitations en attente** montre l'e-mail, le rôle et la date d'expiration.

- **Renvoyer** envoie un nouveau lien et repart pour 7 jours, même si l'invitation a expiré. L'ancien lien cesse de fonctionner. Les renvois sont limités : 3 par heure pour une invitation, 10 par heure pour l'organisation.
- **Révoquer** supprime l'invitation : le lien envoyé cesse de fonctionner.

Dans la liste des membres :
- le sélecteur **Rôle** change le rôle ; seul un propriétaire peut toucher au rôle propriétaire ;
- **Retirer** enlève la personne : elle perd l'accès à l'organisation et à ses projets.

Chaque invitation, changement de rôle et retrait est inscrit au journal d'audit de l'organisation.`,
    },
  ],
  related: ['projets-et-cles', 'feature-flags', 'sso-organisation', 'securite-compte'],
};

export default guide;
