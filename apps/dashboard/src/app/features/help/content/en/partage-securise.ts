import type { Guide } from '../../guide.model';

const guide: Guide = {
  slug: 'partage-securise',
  category: 'privacy',
  title: 'Secure replay sharing',
  summary: 'Give read-only access to a replay through a link that expires, and revoke it when it is no longer needed.',
  sections: [
    {
      id: 'creer',
      title: 'Create a share link',
      body: `- 1. Open a session from [Replays](/sessions).
- 2. Click **Share**.
- 3. In **Expires after**, pick 1, 7 or 30 days (7 by default).
- 4. Click **Create link**, then copy it.

The link is shown **only once**. SheepTrack only keeps a fingerprint of the token: if you lose the link, create another one.

The member, admin and owner roles can create a link. A viewer can see the list of the project's links, without the tokens.

The link looks like \`https://your-instance/share/TOKEN\`. Whoever opens it needs no account: they see a "Read-only" page with "Expires ...".`,
    },
    {
      id: 'mot-de-passe',
      title: 'Password, start time and ticket text',
      body: `In the **Share** window, before **Create link**:

- **Start at 1:23** (the current position of the replay): on by default when the replay is past 0:00. The shared page opens at that moment. Untick it to start from the beginning.
- **Ask for a password**: type at least 8 characters. Whoever opens the link sees only a password form, nothing of the session (not even its date or page) until the password is right. Send the password another way than the link, for example by phone.

The password is stored hashed, like account passwords, and is never shown again. After 10 wrong tries in 15 minutes the link refuses every try for the rest of the 15 minutes, even the right password. Once typed, the password opens the link for 12 hours in that browser tab.

Once the link is created, **Copy text for a ticket** copies a few lines ready to paste in a support ticket: the page, the date, the first problem found and the link. The password is never in it; when the link has one, the text says it is sent separately.

The list in [Settings, Share links](/settings/share) shows which links ask for a password. Links created before this option keep working without one.`,
    },
    {
      id: 'portee',
      title: 'What the link gives access to',
      body: `- A link created from a session opens **that session only**: metadata, the event timeline (clicks, errors, network requests, console, custom events) and the replay.
- It gives access to no other dashboard page, no other project, and no action that changes anything.
- The API can also create a **project-wide** link (\`targetKind\` set to \`project\`): it gives the list of the project's sessions and their replays, read-only. The dashboard does not offer this type of link.

The link reads live data. If the session is deleted, or deleted by retention, the link shows nothing any more. See the guide "GDPR and data retention".

Input fields are masked in replays by default, but other page content can show. Watch the session before sharing it.`,
    },
    {
      id: 'expiration',
      title: 'Expiry and denied access',
      body: `The duration goes from 1 to 90 days through the API; the dashboard offers 1, 7 and 30 days. A link cannot be extended: create a new one.

An unknown, expired or revoked link gets the same answer: "This link is not valid. It may have expired or been revoked. Ask the sender for a new one."

Public access is rate limited per IP address, with a stricter quota for invalid tokens. Responses are not cached, are excluded from search engines and send no referrer.`,
    },
    {
      id: 'revocation',
      title: 'Revoke a link',
      body: `A revoked link stops working immediately.

Open [Settings, Share links](/settings/share): the list shows each link, its expiry date and its status (**Active**, **Expired** or **Revoked**). Click **Revoke** and confirm. A member can revoke the links they created, an admin or owner any link.

Through the API, with a dashboard session:

\`\`\`
GET    /api/v1/projects/PROJECT_ID/share-links            # list: id, scope, dates, status
DELETE /api/v1/projects/PROJECT_ID/share-links/LINK_ID    # revoke
\`\`\`

Creation and revocation are recorded in the audit log of the [organization](/organization), with the link id and its expiry date.

Good practice:

- Choose the shortest duration that is enough.
- Send the link to one person or to a restricted channel.
- Revoke it when the exchange is over.`,
    },
  ],
  related: ['replays', 'rgpd-et-retention', 'equipe-et-roles', 'auto-hebergement'],
};

export default guide;
