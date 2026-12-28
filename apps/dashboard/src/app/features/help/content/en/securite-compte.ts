import type { Guide } from '../../guide.model';

const guide: Guide = {
  slug: 'securite-compte',
  category: 'admin',
  title: 'Account security',
  summary: 'Turn two-factor authentication (TOTP) on or off, understand sign-in and email verification, and link your SSO identity to your account.',
  sections: [
    {
      id: 'totp',
      title: 'Turn on two-factor authentication',
      body: `Two-factor authentication (TOTP) asks, besides your password, for a 6-digit code that changes every 30 seconds. An authenticator app generates it on your phone.

- 1. Open [My account](/account) (bottom of the sidebar). The badge reads "Off".
- 2. Click **Enable two-factor**.
- 3. Scan the QR code with your app. With no camera, enter the key shown under "Or enter this key manually".
- 4. Enter the 6-digit code the app shows, then **Confirm and enable**.

The badge turns to "On". The secret is stored encrypted on the server. The server accepts the code of the current period, the previous one and the next one, which absorbs a small clock offset.

**Backup codes.** When you turn TOTP on, SheepTrack shows 10 backup codes, once. Each works a single time in place of the 6-digit code, at sign-in and to turn TOTP off. Copy or download them and keep them somewhere safe, such as a password manager. Dashes, spaces and capitals do not matter when you type one.

The account page shows how many are left. **Generate new codes** (with a current code from your app) replaces the whole set: the old codes stop working. Turning TOTP off deletes them.`,
    },
    {
      id: 'desactiver',
      title: 'Turn off two-factor authentication',
      body: `- 1. In [My account](/account), enter a **current code** from your app.
- 2. Click **Disable**.

The secret and the backup codes are deleted. You can also confirm with an unused backup code. A wrong code is refused and attempts are limited (about 5 per 5 minutes).

Turning TOTP on or off signs out your other devices; the one you are using stays open. Changing or resetting your password does the same.`,
    },
    {
      id: 'connexion',
      title: 'Sign in',
      body: `- 1. Enter the email and password on the [sign-in](/login) page.
- 2. With TOTP on, the dashboard asks for the 6-digit code or a backup code ("Two-factor authentication").
- 3. A 7-day session is opened in a protected cookie.

The password is at least 10 characters long. After too many attempts, sign-in answers "Too many attempts. Try again later.": the limit is 10 attempts per address and 30 per IP address over 15 minutes.

To change your password: [My account](/account), **Password** block, **Change my password**. You are asked for the current one.

If your organization has its own SSO, enter your email on the sign-in page, then click the SSO button: no password needed. If it requires SSO for your domain, password sign-in is refused and the page shows **Continue with SSO**. See the guide "Organization SSO".`,
    },
    {
      id: 'email',
      title: 'Email verification',
      body: `On a multi-organization instance with open sign-up, an account must confirm its address before the first sign-in.

- After sign-up, the page says "Check your inbox": a link was sent.
- The link is **single-use** and valid for **48 hours**. Open it to activate the account, then sign in.
- Link expired, already used or lost: **Send a new link**. The old link stops working. Requests are limited (3 per hour per address, 5 per hour per IP address), and the answer is the same whether the address exists or not.
- With no email server configured, no link can be sent, neither to confirm an address nor to reset a forgotten password: the page says so. Contact the person who runs the instance.

On a single-organization instance, the address counts as verified as soon as the account is created. An account created by invitation or through SSO is also verified from the start.`,
    },
    {
      id: 'oidc',
      title: 'Link your SSO or Google identity',
      body: `When the instance has an SSO provider, the sign-in page shows **Sign in with SSO**. If that provider is Google, the button is **Continue with Google**, on both sign-in and sign-up, and the block in My account is called **Google account**. Google can only create an account for an @gmail.com or Google Workspace address: with any other address, create the account with a password, then link Google.

- If no account exists for your address, one is created at the first SSO sign-in, provided sign-up is allowed and the provider confirms your email.
- If an account already exists with **a password or a TOTP**, SSO refuses to attach itself to it. Sign in with your password, then link the identity yourself.

To link it: [My account](/account), **SSO identity** block, **Link my SSO identity**. You go through the provider and come back to the dashboard. The page confirms the link, and the block then shows "Linked". An identity already linked to another account is refused. This block only shows if the instance has an SSO provider or if an identity is already linked.

If your account has TOTP, SSO sign-in also asks for the 6-digit code after the provider step: you have 5 minutes to enter it.`,
    },
  ],
  related: ['sso-organisation', 'equipe-et-roles', 'auto-hebergement'],
};

export default guide;
