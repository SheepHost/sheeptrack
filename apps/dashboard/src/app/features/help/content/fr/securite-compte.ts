import type { Guide } from '../../guide.model';

const guide: Guide = {
  slug: 'securite-compte',
  category: 'admin',
  title: 'Sécurité du compte',
  summary: 'Activez ou désactivez la double authentification TOTP, comprenez la connexion et la vérification de l\'e-mail, et liez votre identité SSO à votre compte.',
  sections: [
    {
      id: 'totp',
      title: 'Activer la double authentification',
      body: `La double authentification (TOTP) demande, en plus du mot de passe, un code à 6 chiffres qui change toutes les 30 secondes. Une application d'authentification le génère sur votre téléphone.

- 1. Ouvrez [Mon compte](/account) (en bas de la barre latérale). Le badge indique « Désactivée ».
- 2. Cliquez sur **Activer la double authentification**.
- 3. Scannez le QR code avec votre application. Sans caméra, saisissez la clé affichée sous « Ou saisissez cette clé manuellement ».
- 4. Saisissez le code à 6 chiffres affiché par l'application, puis **Confirmer et activer**.

Le badge passe à « Activée ». Le secret est stocké chiffré sur le serveur. Le serveur accepte le code de la période courante, de la précédente et de la suivante, ce qui absorbe un léger décalage d'horloge.

**Codes de secours.** À l'activation du TOTP, SheepTrack affiche 10 codes de secours, une seule fois. Chacun fonctionne une seule fois à la place du code à 6 chiffres, à la connexion et pour désactiver le TOTP. Copiez-les ou téléchargez-les et gardez-les en lieu sûr, par exemple dans un gestionnaire de mots de passe. Les tirets, les espaces et les majuscules n'ont pas d'importance à la saisie.

La page du compte indique combien il en reste. **Générer de nouveaux codes** (avec un code actuel de votre application) remplace tout le jeu : les anciens codes cessent de fonctionner. Désactiver le TOTP les supprime.`,
    },
    {
      id: 'desactiver',
      title: 'Désactiver la double authentification',
      body: `- 1. Dans [Mon compte](/account), saisissez un **code actuel** de votre application.
- 2. Cliquez sur **Désactiver**.

Le secret et les codes de secours sont supprimés. Vous pouvez aussi confirmer avec un code de secours non utilisé. Un code faux est refusé et les essais sont limités (5 par tranche de 5 minutes environ).

Activer ou désactiver le TOTP déconnecte vos autres appareils ; celui que vous utilisez reste ouvert. Changer ou réinitialiser votre mot de passe fait de même.`,
    },
    {
      id: 'connexion',
      title: 'Se connecter',
      body: `- 1. Saisissez l'e-mail et le mot de passe sur la page de [connexion](/login).
- 2. Avec le TOTP activé, le dashboard demande le code à 6 chiffres ou un code de secours (« Authentification à deux facteurs »).
- 3. Une session de 7 jours est ouverte dans un cookie protégé.

Le mot de passe fait 10 caractères au minimum. Après trop d'essais, la connexion répond « Trop de tentatives. Réessayez plus tard. » : la limite est de 10 essais par adresse et de 30 par adresse IP sur 15 minutes.

Pour changer votre mot de passe : [Mon compte](/account), bloc **Mot de passe**, **Changer mon mot de passe**. L'actuel vous est demandé.

Si votre organisation a son propre SSO, saisissez votre e-mail sur la page de connexion, puis cliquez sur le bouton SSO : pas besoin de mot de passe. Si elle l'impose pour votre domaine, la connexion par mot de passe est refusée et la page affiche **Continuer avec le SSO**. Voir le guide « SSO par organisation ».`,
    },
    {
      id: 'email',
      title: 'Vérification de l\'e-mail',
      body: `Sur une instance multi-organisations avec inscription libre, un compte doit confirmer son adresse avant la première connexion.

- Après l'inscription, la page indique « Vérifiez votre boîte mail » : un lien a été envoyé.
- Le lien est à **usage unique** et valable **48 heures**. Ouvrez-le pour activer le compte, puis connectez-vous.
- Lien expiré, déjà utilisé ou perdu : **Envoyer un nouveau lien**. L'ancien lien cesse de fonctionner. Les demandes sont limitées (3 par heure pour une adresse, 5 par heure pour une adresse IP), et la réponse est la même que l'adresse existe ou non.
- Sans serveur d'e-mail configuré, aucun lien ne peut être envoyé, ni pour confirmer une adresse ni pour changer un mot de passe oublié : la page le dit. Contactez la personne qui gère l'instance.

Sur une instance à organisation unique, l'adresse est considérée comme vérifiée dès la création du compte. Un compte créé par invitation ou par SSO est aussi vérifié d'office.`,
    },
    {
      id: 'oidc',
      title: 'Lier votre identité SSO ou Google',
      body: `Quand l'instance a un fournisseur SSO, la page de connexion affiche **Se connecter avec le SSO**. Si ce fournisseur est Google, le bouton s'appelle **Continuer avec Google**, sur la connexion et sur l'inscription, et le bloc de Mon compte s'appelle **Compte Google**. Google ne peut créer un compte que pour une adresse @gmail.com ou Google Workspace : avec une autre adresse, créez le compte avec un mot de passe, puis liez Google.

- Si aucun compte n'existe pour votre adresse, il est créé à la première connexion SSO, à condition que l'inscription soit autorisée et que le fournisseur confirme votre e-mail.
- Si un compte existe déjà avec **un mot de passe ou un TOTP**, le SSO refuse de s'y rattacher tout seul. Connectez-vous avec votre mot de passe, puis liez l'identité vous-même.

Pour la lier : [Mon compte](/account), bloc **Identité SSO**, **Lier mon identité SSO**. Vous passez par le fournisseur puis revenez sur le dashboard. La page confirme la liaison, et le bloc affiche alors « Liée ». Une identité déjà liée à un autre compte est refusée. Ce bloc n'apparaît que si l'instance a un fournisseur SSO ou si une identité est déjà liée.

Si votre compte a le TOTP, la connexion SSO demande aussi le code à 6 chiffres après le passage chez le fournisseur : vous avez 5 minutes pour le saisir.`,
    },
  ],
  related: ['sso-organisation', 'equipe-et-roles', 'auto-hebergement'],
};

export default guide;
