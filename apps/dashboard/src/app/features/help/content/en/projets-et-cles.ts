import type { Guide } from '../../guide.model';

const guide: Guide = {
  slug: 'projets-et-cles',
  category: 'admin',
  title: 'Projects, keys and environments',
  summary: 'Create a project, understand the public key and private keys, restrict allowed origins, separate prod and dev and rotate keys.',
  sections: [
    {
      id: 'projet',
      title: 'Create a project',
      body: `A project matches a site or an app. It has its own events, replays, flags, consent banner and retention.

- 1. In the project menu at the top of the page, pick **+ New project** (or **Manage projects…** to open the [list](/projects)).
- 2. Enter the **Name** and the **Site address (production)**; it becomes an allowed origin. The development address is optional. Click **Create and install**.
- 3. On the installation page, copy the snippet with **Copy snippet** and paste it in the \`<head>\` of your site.

Creating a project needs the admin or owner role. The organization plan can limit the number of projects (see the guide "Usage, quotas and plan").

Settings live in [Settings](/settings/project): Project, Installation, Keys, Share links, Consent, Personal data, AI agents. The **Project** tab holds the name, origins, mobile app identifiers, time zone, default environment, sampling, replay, data retention and the danger zone (project deletion).`,
    },
    {
      id: 'publique',
      title: 'The public key (pk_...)',
      body: `Every project has a public key starting with \`pk_\`. It is in the snippet, so every visitor of your site can see it. It is only used to **send** data (events, replays, consent) and to read the configuration and the flags. It does not let anyone read your analytics.

It is not secret. What protects the project is the **allowed origins** list.`,
    },
    {
      id: 'origines',
      title: 'Allowed origins',
      body: `In [Settings, Project](/settings/project), one origin per line:

- \`https://www.example.com\`: exactly this origin, with a port if needed (\`https://example.com:8443\`);
- \`https://*.example.com\`: all subdomains;
- no path: \`https://example.com/app\` is refused;
- \`*\` accepts everything.

The server compares the \`Origin\` header of each browser request. An origin that is not in the list gets a 403 error.

- **Empty list**: every browser is refused (browsers always send an \`Origin\`). Only requests without \`Origin\` get through (server script, \`curl\`). To test locally, add \`http://localhost:5173\` (or your port).
- **Mobile apps**: they send no \`Origin\`. List their identifiers (package name or bundle id), one per line, in **Mobile app identifiers**; the SDK sends them in the \`X-App-Id\` header.

The origin check stops browsers on other sites. A server-side script can write any \`Origin\`, so do not treat it as a secret.`,
    },
    {
      id: 'privees',
      title: 'Private keys (sk_...)',
      body: `Private keys are used to call the API from a server or a script. They **never** go in a browser or in a distributed app.

In [Settings, Keys](/settings/keys) (admin or owner): **New key**, a name, then at least one **scope**:

- \`read\`: read analytics and sessions;
- \`write\`: manage flags and configuration;
- \`export\`: export data;
- \`sourcemaps\`: upload source maps;
- or, under **Limit to one area**, \`flags:read\`, \`flags:write\`, \`analytics:read\`…: the key only touches that area (see the [Use the API](/help/utiliser-l-api) guide).

The secret is shown **once**, when the key is created. Copy it right away: if you lose it, rotate the key. Only its fingerprint is kept; the table shows the prefix, the last use date and the status.

Usage:

\`\`\`
curl -H "Authorization: Bearer sk_..." https://your-instance/api/v1/projects
\`\`\`

A key is tied to **one project** and only sees that project. With \`write\`, it acts as a member: it cannot change production flags or do admin-only actions.

- **Rotate**: the key gets a new secret with the same name and scopes. The old secret stops working immediately.
- **Revoke**: the key stops working immediately. This cannot be undone.`,
    },
    {
      id: 'rotation',
      title: 'Rotate the public key',
      body: `In [Settings, Keys](/settings/keys), **Public key** section (admin or owner), click **Rotate key** and pick how long the previous key keeps working. Through the API, with an admin session:

\`\`\`
POST /api/v1/projects/PROJECT_ID/rotate-public-key
{ "overlapDays": 7 }
\`\`\`

The old key keeps working for that time (0 to 30 days, 7 by default; 0 cuts it at once), the time to redeploy your sites and apps. A second rotation during that period removes the previous key immediately.

Then: put the new key in the snippet of every site or app, deploy, and check that events arrive. The operation is recorded in the audit log.`,
    },
    {
      id: 'environnements',
      title: 'Prod and dev',
      body: `Each project separates two environments, \`prod\` and \`dev\`.

- The SDK tags its events with its environment: the \`environment\` option, or \`data-env="dev"\` on the script tag. Without an option, the web SDK states none and the server applies the project's **Default environment** (\`prod\` unless you changed it). The Android SDK picks \`dev\` for a debuggable build and \`prod\` otherwise.
- Flags exist separately in each environment. A \`dev\` flag changes nothing in \`prod\`.
- In analytics, the **Environment** filter lets you see \`prod\`, \`dev\` or **All environments** (the default).

Example: the test site's snippet carries \`data-env="dev"\`, the public site's carries nothing. You try a flag in \`dev\`, then recreate it in \`prod\` when it is ready.`,
    },
  ],
  related: ['installer-sdk-web', 'equipe-et-roles', 'feature-flags', 'usage-et-plan'],
};

export default guide;
