import type { Guide } from '../../guide.model';

const guide: Guide = {
  slug: 'sso-organisation',
  category: 'admin',
  title: 'Organization SSO',
  summary: 'Connect your company\'s identity provider to your organization, prove your domains through DNS and, if you want, forbid passwords for those domains.',
  sections: [
    {
      id: 'principe',
      title: 'What it is',
      body: `Each organization can have its own SSO connection (OpenID Connect) with the company's identity provider. It is tied to one or more **email domains** that you prove you own with a DNS record.

This is separate from the instance-wide SSO, which the operator configures with the \`OIDC_*\` variables and which makes the "Sign in with SSO" button appear (see the guide "Account security").

Organization SSO is configured **through the API**, with a dashboard session. There is no settings screen in the dashboard. Every operation below needs the **owner** role (an admin can only read the configuration). Replace \`ORG_ID\` with the organization id.

The organization's plan must include SSO. Otherwise the configuration is refused.`,
    },
    {
      id: 'connexion',
      title: '1. Declare the provider',
      body: `At the provider, create an OpenID Connect application with this **redirect URL**:

\`\`\`
https://your-instance/api/v1/auth/sso/callback
\`\`\`

The server requests the scopes \`openid email profile\` and uses PKCE. Then, on the SheepTrack side:

\`\`\`
PUT /api/v1/organizations/ORG_ID/sso
{ "issuer": "https://id.example.com", "clientId": "...", "clientSecret": "...", "enabled": true }
\`\`\`

- \`issuer\` must be an \`https\` URL on a public host (private addresses and redirects are refused).
- \`clientSecret\` is required the first time. It is encrypted with \`ENCRYPTION_KEY\` and never returned; so do not change that key afterwards.
- \`GET\` on the same address returns the connection and the domains.`,
    },
    {
      id: 'domaine',
      title: '2. Prove a domain through DNS',
      body: `\`\`\`
POST /api/v1/organizations/ORG_ID/sso/domains
{ "domain": "example.com" }
\`\`\`

The response gives the record to create: a TXT record on \`_sheeptrack-verify.example.com\` whose value is \`sheeptrack-verification=\` followed by a token. Create it at your DNS host, wait for propagation, then:

\`\`\`
POST /api/v1/organizations/ORG_ID/sso/domains/example.com/verify
\`\`\`

While the record is not visible, the answer is "TXT record not found yet": try again later. A domain can be verified by **one** organization only.`,
    },
    {
      id: 'comportement',
      title: 'What happens at sign-in',
      body: `When SSO is enforced on the domain, the sign-in page and the invitation page show **Continue with SSO** as soon as password sign-in is refused. Otherwise, give your teams the direct address: \`/api/v1/auth/sso/login?email=first.last@example.com\` (add \`&redirect=/path\` to open a given page afterwards).

If the address belongs to a verified domain of an organization with an active SSO, they are sent to the provider. If the sign-in does not complete, they come back to the sign-in page, which explains why.

On return, the server requires that:
- the provider confirms the email (\`email_verified\`);
- that email belongs to a verified domain **of this organization**.

Then:
- the user is created if they do not exist, with an address counted as verified;
- they are added to the organization with the **member** role if they are not part of it. An existing role (owner for example) is never lowered;
- if an account already exists with a password or a TOTP, it is only attached to SSO if the organization **enforces** SSO on that domain and the person is already a member;
- with TOTP on, the 6-digit code is asked after the provider.

Every SSO sign-in is recorded in the organization's audit log.`,
    },
    {
      id: 'imposer',
      title: 'Enforce SSO, remove it',
      body: `\`\`\`
PATCH /api/v1/organizations/ORG_ID/sso/domains/example.com
{ "ssoEnforced": true }
\`\`\`

Enforcement needs a verified domain and an active connection. Once enforced, **password sign-in is refused** for every address of the domain, owners' addresses included.

Before enforcing:
- 1. Sign in once through SSO with an account of the domain, to check everything works.
- 2. Check that your own owner account goes through SSO too.

To remove:
- \`DELETE /api/v1/organizations/ORG_ID/sso/domains/example.com\` removes a domain;
- \`DELETE /api/v1/organizations/ORG_ID/sso\` deletes the connection and **turns enforcement off** on all domains, so nobody is left without a way to sign in.`,
    },
  ],
  related: ['securite-compte', 'equipe-et-roles', 'auto-hebergement'],
};

export default guide;
