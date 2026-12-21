import type { Guide } from '../../guide.model';

const guide: Guide = {
  slug: 'sso-organisation',
  category: 'admin',
  title: 'SSO par organisation',
  summary: 'Connectez le fournisseur d\'identité de votre entreprise à votre organisation, prouvez vos domaines par DNS et, si vous le voulez, interdisez le mot de passe pour ces domaines.',
  sections: [
    {
      id: 'principe',
      title: 'Ce que c\'est',
      body: `Chaque organisation peut avoir sa propre connexion SSO (OpenID Connect) avec le fournisseur d'identité de l'entreprise. Elle est liée à un ou plusieurs **domaines d'e-mail** que vous prouvez posséder par un enregistrement DNS.

C'est distinct du SSO de toute l'instance, que l'exploitant configure avec les variables \`OIDC_*\` et qui fait apparaître le bouton « Se connecter avec le SSO » (voir le guide « Sécurité du compte »).

Le SSO d'organisation se configure **par l'API**, avec une session de dashboard. Il n'y a pas d'écran de réglage dans le dashboard. Toutes les opérations ci-dessous demandent le rôle **propriétaire** (un administrateur peut seulement lire la configuration). Remplacez \`ORG_ID\` par l'identifiant de l'organisation.

Le plan de l'organisation doit inclure le SSO. Sinon la configuration est refusée.`,
    },
    {
      id: 'connexion',
      title: '1. Déclarer le fournisseur',
      body: `Chez le fournisseur, créez une application OpenID Connect avec cette **URL de redirection** :

\`\`\`
https://votre-instance/api/v1/auth/sso/callback
\`\`\`

Le serveur demande les scopes \`openid email profile\` et utilise PKCE. Puis, côté SheepTrack :

\`\`\`
PUT /api/v1/organizations/ORG_ID/sso
{ "issuer": "https://id.exemple.com", "clientId": "...", "clientSecret": "...", "enabled": true }
\`\`\`

- \`issuer\` doit être une URL en \`https\`, sur un hôte public (les adresses privées et les redirections sont refusées).
- \`clientSecret\` est obligatoire à la première configuration. Il est chiffré avec \`ENCRYPTION_KEY\` et n'est jamais renvoyé ; ne changez donc pas cette clé après coup.
- \`GET\` sur la même adresse renvoie la connexion et les domaines.`,
    },
    {
      id: 'domaine',
      title: '2. Prouver un domaine par DNS',
      body: `\`\`\`
POST /api/v1/organizations/ORG_ID/sso/domains
{ "domain": "exemple.com" }
\`\`\`

La réponse donne l'enregistrement à créer : un TXT sur \`_sheeptrack-verify.exemple.com\` dont la valeur est \`sheeptrack-verification=\` suivi d'un jeton. Créez-le chez votre hébergeur DNS, attendez la propagation, puis :

\`\`\`
POST /api/v1/organizations/ORG_ID/sso/domains/exemple.com/verify
\`\`\`

Tant que l'enregistrement n'est pas visible, la réponse est « TXT record not found yet » : réessayez plus tard. Un domaine ne peut être vérifié que par **une seule** organisation.`,
    },
    {
      id: 'comportement',
      title: 'Ce qui se passe à la connexion',
      body: `Quand le SSO est imposé sur le domaine, la page de connexion et la page d'invitation affichent **Continuer avec le SSO** dès que la connexion par mot de passe est refusée. Sinon, communiquez à vos équipes l'adresse directe : \`/api/v1/auth/sso/login?email=prenom@exemple.com\` (ajoutez \`&redirect=/chemin\` pour ouvrir une page précise ensuite).

Si l'adresse appartient à un domaine vérifié d'une organisation qui a un SSO actif, il est envoyé chez le fournisseur. Si la connexion n'aboutit pas, il revient à la page de connexion, qui explique pourquoi.

Au retour, le serveur exige que :
- le fournisseur confirme l'e-mail (\`email_verified\`) ;
- cet e-mail appartienne à un domaine vérifié **de cette organisation**.

Ensuite :
- l'utilisateur est créé s'il n'existe pas, avec une adresse considérée comme vérifiée ;
- il est ajouté à l'organisation avec le rôle **membre** s'il n'en fait pas partie. Un rôle existant (propriétaire par exemple) n'est jamais abaissé ;
- si un compte existe déjà avec un mot de passe ou un TOTP, il n'est rattaché au SSO que si l'organisation **impose** le SSO sur ce domaine et que la personne en est déjà membre ;
- avec le TOTP activé, le code à 6 chiffres est demandé après le fournisseur.

Chaque connexion SSO est inscrite au journal d'audit de l'organisation.`,
    },
    {
      id: 'imposer',
      title: 'Imposer le SSO, retirer',
      body: `\`\`\`
PATCH /api/v1/organizations/ORG_ID/sso/domains/exemple.com
{ "ssoEnforced": true }
\`\`\`

L'imposition exige un domaine vérifié et une connexion active. Une fois imposée, **la connexion par mot de passe est refusée** pour toutes les adresses du domaine, y compris celles des propriétaires.

Avant d'imposer :
- 1. Connectez-vous une fois par le SSO avec un compte du domaine, pour vérifier que tout fonctionne.
- 2. Vérifiez que votre propre compte propriétaire passe aussi par le SSO.

Pour retirer :
- \`DELETE /api/v1/organizations/ORG_ID/sso/domains/exemple.com\` retire un domaine ;
- \`DELETE /api/v1/organizations/ORG_ID/sso\` supprime la connexion et **désactive l'imposition** sur tous les domaines, pour que personne ne reste sans moyen de se connecter.`,
    },
  ],
  related: ['securite-compte', 'equipe-et-roles', 'auto-hebergement'],
};

export default guide;
