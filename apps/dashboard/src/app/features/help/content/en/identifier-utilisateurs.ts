import type { Guide } from '../../guide.model';

const fence = '```';

const guide: Guide = {
  slug: 'identifier-utilisateurs',
  category: 'install',
  title: 'Identify users',
  summary: 'Link anonymous events to an account with identify, separate two users with reset and enrich the person with properties.',
  sections: [
    {
      id: 'principe',
      title: 'From anonymous visitor to account',
      body: `On the first visit, the SDK creates an anonymous id (\`anon_…\`) and attaches it to every event. When the user logs in, you call \`identify\` with their account id. Later events carry that id, and the server links the anonymous id to the account: events from before the login count for the same person in funnels, retention and cohorts.

Use the internal id from your database (a UUID, a number) rather than an email address. It can be 200 characters long at most.`,
    },
    {
      id: 'identify',
      title: 'Call identify',
      body: `Call \`identify\` right after login. The optional second argument holds the person properties.

${fence}ts
// Web
import { identify } from '@sheeptrack/web';
identify('user-42', { plan: 'pro' });
${fence}

${fence}kotlin
// Android
SheepTrack.identify("user-42", mapOf("plan" to "pro"))
${fence}

With the HTML script: \`window.SheepTrack?.identify('user-42', { plan: 'pro' })\`.

Each call sends a \`$identify\` event. The SDK remembers the id: after a page reload or an app restart, you do not need to call \`identify\` again. Call it again to change the id or update the properties.

**Consent required.** Identifying a person needs the **Personalisation** consent. Identified events sent without it are refused by the server.

- On the web, without this consent, the call is held and applied as soon as the visitor grants it. It is lost if the page reloads first.
- On Android, the call is ignored.
- If you manage consent outside SheepTrack, call \`optIn(['analytics', 'personalization'])\` (web) once you have the user's agreement.`,
    },
    {
      id: 'alias',
      title: 'There is no alias function',
      body: `The SDKs have no \`alias\` function. The merge between the anonymous id and the account happens inside \`identify\`: the \`$identify\` event carries the former anonymous id, and the server stores the link.

Two rules follow from this:

- The first link of an anonymous id is kept. If one browser identifies a second account without \`reset\`, the anonymous id stays attached to the first one.
- The same id used on two devices means the same person. The anonymous ids of both devices are linked to it.`,
    },
    {
      id: 'reset',
      title: 'Call reset on logout',
      body: `\`reset\` forgets the current user: the SDK generates a new anonymous id and starts a new session.

${fence}ts
import { reset } from '@sheeptrack/web';
reset();
${fence}

${fence}kotlin
SheepTrack.reset()
${fence}

Call it on logout, especially on a shared device: otherwise the next visitor would be counted as the previous one. \`reset\` deletes no data that was already sent.`,
    },
    {
      id: 'proprietes-de-personne',
      title: 'Person properties',
      body: `Properties passed to \`identify\` are stored on the person. On each new call, the keys received replace the old values and the other keys are kept.

They are used to:

- define cohorts with the **Person properties** rules ([Cohorts](/cohorts));
- target [feature flags](/flags), for example \`plan\` equal to \`pro\`.

Keep values simple (text, number, boolean) and few. Do not put in data that does not need to be there, such as a name, an email or an address: this personal data ends up in your analytics database and must be covered by your privacy policy.`,
    },
  ],
  related: ['concepts', 'evenements-personnalises', 'consentement', 'cohortes', 'rgpd-et-retention'],
};

export default guide;
