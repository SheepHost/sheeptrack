import type { Guide } from '../../guide.model';

const guide: Guide = {
  slug: 'revenu',
  category: 'analytics',
  title: 'Revenu',
  summary: 'Voir combien rapportent vos sources de trafic, vos campagnes, vos entonnoirs et vos tests A/B.',
  sections: [
    {
      id: 'questions',
      title: 'À quoi ça sert',
      body: `Une fois le revenu configuré, SheepTrack affiche des acheteurs et des montants à côté des visites :

- dans l'[aperçu](/overview), par source et par campagne ;
- dans les [entonnoirs](/funnels), pour les personnes arrivées à la dernière étape, et pour chaque groupe d'une répartition ;
- dans l'onglet Attribution de [Parcours](/paths), au premier et au dernier contact ;
- dans les [expériences](/experiments), avec l'objectif **Revenu**.`,
    },
    {
      id: 'configurer',
      title: 'Le configurer',
      body: `Il faut être propriétaire ou administrateur. Ouvrez [Paramètres, Projet](/settings/project), section **Revenu**. Si votre projet reçoit déjà un événement qui ressemble à un achat (\`purchase\`, \`order_completed\`, \`checkout_completed\`...), l'aperçu et les entonnoirs vous le proposent aussi.

1. **Quel événement est un achat ?** Cliquez sur l'un des événements reçus, ou saisissez son nom.
2. **Où est le montant ?** Choisissez parmi les nombres envoyés avec cet événement.
3. **Dans quelle devise ?** Choisissez une devise si vous vendez toujours dans la même, ou l'information de l'événement qui la contient.

Le total des 30 derniers jours s'affiche avant l'enregistrement. Comparez-le à celui de votre boutique : s'il est cent fois trop grand, le montant est sans doute envoyé en centimes.`,
    },
    {
      id: 'envoyer',
      title: 'Si aucun montant n\'est proposé',
      body: `L'achat doit être envoyé avec son montant. À transmettre à la personne qui gère votre site :

\`\`\`
track('purchase', { amount: 19.9, currency: 'EUR' });
\`\`\`

Le montant peut être un nombre ou un texte qui n'est qu'un nombre, avec un point (\`"19.90"\`). La devise s'écrit avec son code de trois lettres. Pour un remboursement, envoyez le même événement avec un montant négatif. Voir [Événements personnalisés](/help/evenements-personnalises).`,
    },
    {
      id: 'lire',
      title: 'Lire les chiffres',
      body: `- **Acheteurs** : personnes ayant fait au moins un achat. Un remboursement seul ne fait pas un acheteur.
- **Revenu** : somme des montants, remboursements déduits. Chaque devise a sa ligne : elles ne sont jamais additionnées ni converties.
- **Vue d'ensemble** : l'achat compte pour la dernière visite venue d'une source, jusqu'à 30 jours avant lui. Une source sans visite dans la période peut donc apparaître avec des acheteurs.
- **Entonnoirs** : achats faits entre la première étape de la personne et la fin de la fenêtre de conversion. Seules comptent les personnes arrivées à la dernière étape.`,
    },
    {
      id: 'limits',
      title: 'Pièges et limites',
      body: `- Un montant absent, écrit avec une virgule (\`"19,90"\`) ou suivi de sa devise (\`"19.90 €"\`) est ignoré. L'aperçu dit combien d'événements sont dans ce cas.
- Un achat dont la devise n'est pas un code connu apparaît sur une ligne « devise inconnue ».
- Les ventes des visiteurs qui refusent la mesure d'audience ne sont pas reçues : le total est plus bas que celui de votre comptabilité.
- Si vous n'enregistrez qu'une partie des événements (échantillonnage), le revenu ne porte que sur cette partie.
- Changer le réglage recalcule tous les écrans, y compris pour le passé. Une expérience garde celui qu'elle avait à sa création.`,
    },
  ],
  related: ['entonnoirs', 'parcours', 'experiences', 'evenements-personnalises'],
};

export default guide;
