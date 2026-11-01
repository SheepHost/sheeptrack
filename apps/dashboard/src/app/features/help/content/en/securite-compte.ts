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

- 1. Open [Settings, Account](/settings/account). The badge reads "Off".
- 2. Click **Enable two-factor**.
- 3. Scan the QR code with your app. With no camera, enter the key shown under "Or enter this key manually".
- 4. Enter the 6-digit code the app shows, then **Confirm and enable**.

The badge turns to "On". The secret is stored encrypted on the server. The server accepts the code of the current period, the previous one and the next one, which absorbs a small clock offset.

**There are no backup codes.** If you lose the app, you cannot sign in on your own. Keep the manual key in a password manager, or add the account to two devices when you turn it on.`,
    },
    {
      id: 'desactiver',
      title: 'Turn off two-factor authentication',
      body: `- 1. In [Settings, Account](/settings/account), enter a **current code** from your app.
- 2. Click **Disable**.

The secret is deleted. A wrong code is refused and attempts are limited (about 5 per 5 minutes).

Turning TOTP on or off does not sign out your other devices: a session stays valid for 7 days. If you suspect unauthorised access, change your password too.`,
    },
    {
      id: 'connexion',
      title: 'Sign in',
      body: `- 1. Enter the email and password on the [sign-in](/login) page.
- 2. With TOTP on, the dashboard asks for the 6-digit code ("Two-factor authentication").
- 3. A 7-day session is opened in a protected cookie.

The password is at least 10 characters long. After too many attempts, sign-in answers "Too many attempts. Try again later.": the limit is 10 attempts per address and 30 per IP address over 15 minutes.

If the organization requires SSO for your domain, password sign-in is refused. See the guide "Organization SSO".`,
    },
    {
      id: 'email',
      title: 'Email verification',
      body: `On a multi-organization instance with open sign-up, an account must confirm its address before the first sign-in.

- After sign-up, the page says "Check your inbox": a link was sent.
- The link is **single-use** and valid for **48 hours**. Open it to activate the account: you are signed in afterwards.
- Link expired, already used or lost: **Send a new link**. The old link stops working. Requests are limited (3 per hour per address, 5 per hour per IP address), and the answer is the same whether the address exists or not.
- With no email server configured, the link is written in the server logs.

On a single-organization instance, the address counts as verified as soon as the account is created. An account created by invitation or through SSO is also verified from the start.`,
    },
    {
      id: 'oidc',
      title: 'Link your SSO identity',
      body: `When the instance has an SSO provider, the sign-in page shows **Sign in with SSO**.

- If no account exists for your address, one is created at the first SSO sign-in, provided sign-up is allowed and the provider confirms your email.
- If an account already exists with **a password or a TOTP**, SSO refuses to attach itself to it. Sign in with your password, then link the identity yourself.

To link it: [Settings, Account](/settings/account), **SSO identity** block, **Link my SSO identity**. You go through the provider and come back to the dashboard. An identity already linked to another account is refused. This block only shows if the instance has an SSO provider.

If your account has TOTP, SSO sign-in also asks for the 6-digit code after the provider step: you have 5 minutes to enter it.`,
    },
  ],
  related: ['sso-organisation', 'equipe-et-roles', 'auto-hebergement'],
};

export default guide;
