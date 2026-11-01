import type { Guide } from '../../guide.model';

const fence = '```';

const guide: Guide = {
  slug: 'prise-en-main',
  category: 'start',
  title: 'Get started in 10 minutes',
  summary: 'Create a project, install the SDK, watch the first event arrive, then open a replay.',
  sections: [
    {
      id: 'create-a-project',
      title: 'Create a project',
      body: `A project holds the data of one website or app. You must be an owner or admin of the organization to create one.

- Open [Projects](/projects) and click **New project**.
- Enter the **Name**.
- In **Allowed origins**, enter your site address, for example \`https://example.com\`. Separate several origins with commas. During development, leave the field empty: every origin is accepted.
- Click **Create project**.

The dashboard then opens [Settings > Installation](/settings/install) for this project.`,
    },
    {
      id: 'copy-the-key',
      title: 'Copy the public key',
      body: `The **public key** starts with \`pk_\`. It can only send data, so it is safe to put in your site code.

You can find it in the **Public key** column of [Projects](/projects). It is also already written in the snippet on [Settings > Installation](/settings/install).

Do not mix it up with private keys (\`sk_\`), which read data and never go in a browser.`,
    },
    {
      id: 'install-the-sdk',
      title: 'Install the SDK',
      body: `On [Settings > Installation](/settings/install), pick your **Stack** (HTML, npm, Astro, Angular, React or Android), then click **Copy snippet**.

For an HTML site, paste the snippet in the \`<head>\` of your pages:

${fence}html
<script src="https://YOUR-HOST/sdk/sheeptrack.js" data-key="pk_xxx" data-host="https://YOUR-HOST" defer></script>
${fence}

The snippet shown in the dashboard already contains your key and your instance address. Deploy the page. The install guides cover each stack in detail.`,
    },
    {
      id: 'see-the-first-event',
      title: 'See the first event',
      body: `Load a page of your site. On [Settings > Installation](/settings/install), the **Installation check** block changes from "Waiting for the first event…" to **First events received**.

Then open [Live events](/events/live): a \`$pageview\` event shows up within seconds. The SDK sends events in batches, every 5 seconds or from 20 events.

If nothing arrives:

- Check that your site origin is listed in **Allowed origins** ([Settings > Project](/settings/project)). Otherwise the server answers 403.
- Check that the snippet key belongs to the project selected in the header.
- Open the browser console and network tab: calls to \`/i/v1/events\` must answer 202.`,
    },
    {
      id: 'open-a-replay',
      title: 'Open a replay',
      body: `A replay is only recorded with the **Session replay** consent. A new project has no banner yet: the SDK then only measures in memory and records no replay.

- Open [Consent](/consent) and click **Publish**.
- Reload your site. The banner appears: click **Accept all**.
- Browse for a few seconds, then open [Sessions](/sessions) and click the session. The player shows the replay and the event timeline.

By default the banner is shown to browsers in a European time zone (the **Display regions** setting is **EU only**). Outside Europe, pick **Everywhere**.

If the session has no replay, the player shows "No replay for this session": sampling, consent or quota may be the cause.`,
    },
  ],
  related: ['concepts', 'installer-sdk-web', 'installer-android'],
};

export default guide;
