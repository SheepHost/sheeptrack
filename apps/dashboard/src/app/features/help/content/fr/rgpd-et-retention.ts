import type { Guide } from '../../guide.model';

const guide: Guide = {
  slug: 'rgpd-et-retention',
  category: 'privacy',
  title: 'RGPD et rétention des données',
  summary: 'Exportez ou effacez les données d\'une personne, réglez la durée de conservation par projet et sachez ce que SheepTrack supprime, quand, et ce qui reste dans les sauvegardes.',
  sections: [
    {
      id: 'personne',
      title: 'Exporter ou effacer les données d\'une personne',
      body: `Ouvrez [Paramètres, Données personnelles](/settings/persons) (rôle **administrateur** ou **propriétaire**). Cherchez la personne par une partie de son identifiant ou de son e-mail. L'identifiant est son \`distinct_id\`, celui que vous passez à \`identify\`. Une personne connue seulement par ses événements n'apparaît pas dans la liste : saisissez son identifiant exact, puis **Utiliser l'identifiant exact**.

- **Exporter** (droit d'accès) télécharge en JSON la fiche de la personne, ses liens d'identité, ses sessions, l'index de ses fragments de replay, ses cohortes et ses événements (100 000 au plus ; \`eventsTruncated\` vaut \`true\` si l'export est coupé).
- **Effacer** (droit à l'effacement) demande de saisir EFFACER, puis supprime définitivement ses événements, ses sessions, ses fragments de replay (fichiers du stockage objet inclus), sa fiche, ses liens d'identité et ses appartenances aux cohortes.

Les mêmes actions existent dans l'API, avec une **session** de dashboard (une clé API privée ne peut pas les appeler) : \`GET /api/v1/projects/PROJECT_ID/persons/ID/export\` et \`DELETE /api/v1/projects/PROJECT_ID/persons/ID\`.

Les deux actions couvrent aussi les identifiants liés à cette personne : l'identifiant anonyme fusionné lors d'un \`identify\`, et ceux qui ont été fusionnés avec lui. Après un effacement, un message donne le nombre d'événements, de sessions et de fichiers de replay supprimés. Le journal d'audit de l'[organisation](/organization) note qu'un effacement a eu lieu, sans écrire l'identifiant.

Ce que l'effacement ne touche pas : le **journal de consentement**. Il est rattaché à un identifiant de consentement anonyme, pas au \`distinct_id\`, et il sert de preuve. Il est supprimé à l'échéance de sa propre durée (voir plus bas).

Pour supprimer une seule session de replay, un administrateur peut aussi appeler \`DELETE /api/v1/projects/PROJECT_ID/sessions/SESSION_ID\` : elle retire les fragments, les événements et la session.

Un visiteur qui retire son consentement n'efface rien côté serveur : le SDK supprime ses données locales et arrête d'envoyer, mais ce qui a déjà été reçu reste jusqu'à l'échéance de rétention ou jusqu'à un effacement.`,
    },
    {
      id: 'retention',
      title: 'Régler la rétention par projet',
      body: `Ouvrez [Paramètres, Projet](/settings/project), section **Conservation des données** (propriétaire ou administrateur).

- **Rétention des événements (jours)** : 395 par défaut.
- **Rétention des replays (jours)** : 30 par défaut.
- Valeurs de 1 à 3650 jours. Les données plus anciennes sont supprimées automatiquement. Réduire une durée demande une confirmation : ce qui dépasse la nouvelle durée est perdu.

Le réglage est propre à chaque projet. Le journal de consentement a une durée distincte, valable pour toute l'instance : 395 jours par défaut, réglée par l'exploitant (variable \`CONSENT_LOG_RETENTION_DAYS\`).

Exemple : un projet de démonstration avec 30 jours d'événements et 7 jours de replay, un projet de production avec 395 jours et 30 jours.`,
    },
    {
      id: 'suppression',
      title: 'Ce qui est supprimé, et quand',
      body: `Une tâche quotidienne tourne à **02:30** (heure du serveur). Dans l'ordre :

- 1. Création des partitions d'événements des mois à venir.
- 2. Suppression des partitions mensuelles d'événements plus anciennes que la rétention la plus longue de tous les projets de l'instance.
- 3. Suppression, projet par projet, des événements plus anciens que la rétention du projet.
- 4. Suppression des fragments de replay plus vieux que la rétention des replays : le fichier du stockage objet d'abord, puis la ligne en base. Une session qui n'a plus de fragment n'est plus marquée comme ayant un replay.
- 5. Suppression des lignes du journal de consentement plus vieilles que \`CONSENT_LOG_RETENTION_DAYS\`.
- 6. Suppression des organisations dont le délai de grâce est écoulé (voir plus bas).

Les fiches de session (métadonnées) restent tant que la plus longue des deux rétentions, événements ou replays, n'est pas dépassée.

À 03:00, une tâche de réconciliation supprime les fichiers de replay sans ligne en base et les lignes sans fichier (les objets de moins de 24 h sont ignorés).

L'adresse IP n'est jamais enregistrée : seul le pays en est déduit.`,
    },
    {
      id: 'projet-orga',
      title: 'Supprimer un projet ou une organisation, et les sauvegardes',
      body: `**Projet.** [Paramètres, Projet](/settings/project), zone dangereuse : « Supprimer le projet ». Les événements, les lignes liées et les fichiers de replay du projet sont supprimés, de façon irréversible. Si le nettoyage du stockage objet échoue, la réconciliation de 03:00 le termine.

**Organisation.** [Organisation](/organization?tab=data), onglet **Données** (propriétaire) : **Supprimer l'organisation**, puis saisissez son nom pour confirmer.

- Un délai de grâce s'applique : 14 jours par défaut (variable \`ORG_DELETION_GRACE_DAYS\`). Pendant ce délai, tous les membres voient la date de suppression en haut de la page Organisation, et un propriétaire peut l'annuler dans le même onglet.
- Un abonnement encore actif bloque la suppression : résiliez-le d'abord depuis l'onglet **Plan**.
- L'opérateur de l'instance peut aussi programmer ou annuler une suppression dans Administration, Organisations. Sur une instance à organisation unique, l'onglet ne propose pas la suppression.
- Ensuite, la tâche de 02:30 supprime les fichiers, les événements et tout le reste de l'organisation, archives d'export comprises. Seule la preuve d'acceptation du contrat de traitement des données reste, pendant cinq ans.

**Exporter toute l'organisation.** Dans le même onglet, **Créer un export** prépare une archive JSON compressée : membres, projets, sessions, événements (1 million au plus) et le reste des données. Les fichiers de replay n'y sont pas, l'archive en donne la liste. Une grande organisation demande plusieurs minutes ; l'archive apparaît ensuite dans la liste, prête à télécharger. Faites-le avant de supprimer l'organisation. Une archive est une copie : effacer une personne plus tard ne la modifie pas.

Les routes de l'API (\`/api/v1/organizations/ORG_ID/deletion\` et \`/export\`) n'acceptent que la session d'un propriétaire connecté. Une clé d'API est refusée (403).

**Sauvegardes.** Une sauvegarde de la base est faite chaque jour à 04:15 dans le stockage objet (\`backups/\`) et conservée 14 jours. Une donnée effacée ou expirée reste donc dans les sauvegardes jusqu'à 14 jours, et revient si vous restaurez une sauvegarde antérieure à l'effacement. Les fichiers de replay ne sont pas dans la sauvegarde de la base : ils sont dans le stockage objet. Voir le guide « Auto-hébergement ».`,
    },
    {
      id: 'contrat',
      title: 'Signer le contrat de traitement des données',
      body: `Quand SheepTrack héberge vos données, un contrat de traitement des données les couvre (article 28 du RGPD). Si vous hébergez SheepTrack vous-même, vous n'avez rien à signer et cet onglet n'existe pas.

Ouvrez [Organisation](/organization?tab=privacy), onglet **Contrats et confidentialité**. Les admins peuvent lire le contrat, et seul un **propriétaire** peut l'accepter.

- 1. Choisissez la langue et lisez le texte. La liste des sous-traitants est en dessous.
- 2. Remplissez le nom légal, l'adresse et le pays de votre entreprise, puis le nom et la fonction de la personne qui signe. Le numéro d'immatriculation est facultatif.
- 3. Cochez la case, puis **Accepter le contrat**. Une copie du texte part à votre adresse e-mail.

**Copie signée** ouvre une page à imprimer ou à enregistrer en PDF. **Texte exact** télécharge le fichier que vous avez accepté, même après la publication d'une nouvelle version.

Une nouvelle organisation accepte le contrat avant de créer son premier projet. Une organisation plus ancienne voit une bannière, et rien ne s'arrête. Quand une nouvelle version sort, vous restez lié par celle que vous avez acceptée jusqu'à ce qu'un propriétaire accepte la nouvelle.

Si le texte est marqué comme brouillon, vous pouvez le lire, mais personne ne peut encore l'accepter.`,
    },
    {
      id: 'modeles',
      title: 'Modèles de documents',
      body: `Le dépôt contient trois modèles dans \`docs/privacy\`. Chacun a des champs entre crochets à compléter.

- \`privacy-policy.md\` : modèle de politique de confidentialité pour le mode SaaS (responsable de traitement, données collectées, finalités, durées, destinataires, droits, sécurité).
- \`data-processing-agreement.md\` : modèle de contrat de sous-traitance (article 28 du RGPD) entre le client et l'éditeur, avec les annexes. Les délais (objection aux sous-traitants ultérieurs, notification d'une violation, restitution des données) sont des valeurs à fixer.
- \`processing-register.md\` : modèle de fiche pour le registre des traitements (article 30).

Ces modèles reprennent le comportement décrit plus haut. Si vous changez la rétention ou le consentement, mettez-les à jour avant de les signer ou de les publier. Faites-les relire par un juriste : SheepTrack ne garantit pas leur conformité à votre situation.`,
    },
  ],
  related: ['consentement', 'partage-securise', 'equipe-et-roles', 'auto-hebergement'],
};

export default guide;
