import type { Guide } from '../../guide.model';

const fence = '```';

const guide: Guide = {
  slug: 'prise-en-main',
  category: 'start',
  title: 'Get started in 5 minutes',
  summary: 'Create a project with your site address, install the SDK (or let an AI agent do it) and watch the first event arrive.',
  sections: [
    {
      id: 'creer-un-projet',
      title: '1. Create the project',
      body: `A project groups the data of one site or app. You need to be an owner or admin of the organization to create one.

On first sign-in, [Projects](/projects) shows the **Welcome to SheepTrack** form straight away. Later, use **+ New project** in the project menu at the top of the page.

- **Name**: anything, for example the site name.
- **Site address (production)**: paste the address as shown in the browser (\`www.example.com\`, \`https://example.com/pricing\`…). SheepTrack keeps its origin, here \`https://www.example.com\`.
- **Development address** (optional): for example \`localhost:5173\`, to test locally.

These addresses become the **allowed origins**: the server refuses events from any other site. Click **Create and install**: the project's install page opens.`,
    },
    {
      id: 'installer-le-sdk',
      title: '2. Install the SDK',
      body: `[Settings > Installation](/settings/install) shows three numbered steps. A finished step turns green.

**Step 1, Allow your site**: check the address list. Your site is missing, or \`www.\` is? Add it right there.

**Step 2, Install the SDK**: under **Your site is built with**, pick your tool (WordPress, Shopify, Webflow, Google Tag Manager, HTML, Vue, Android…), then click **Copy the code**. For no-code tools, the steps with the menu names appear below. For an HTML site, paste the code in the \`<head>\` of your pages:

${fence}html
<script src="https://YOUR-HOST/sdk/sheeptrack.js" data-key="pk_xxx" data-host="https://YOUR-HOST" defer></script>
${fence}

The snippet already holds the public key (\`pk_…\`) and your instance address. That key can only send data, so it may sit in the site code. Private keys (\`sk_…\`) never go in a browser.

Using a coding agent (Claude Code, Cursor…)? Click **Copy the prompt for an AI** and paste it there: it detects your stack, installs the SDK and checks the installation. See [Install with an AI agent](/help/installer-avec-un-agent).`,
    },
    {
      id: 'voir-le-premier-evenement',
      title: '3. See the first event',
      body: `Deploy, then load a page of your site. **Accept the consent banner**: with the default banner, a visit only counts after it is accepted. In step 3, **Installation check** goes from "Waiting for the first event…" to **First events received**, without reloading. The SDK sends events in batches, every 5 seconds or from 20 events.

The first event shows up (name, page, time, device) with a **See the overview** button, followed by three **What next?** suggestions: track a key action, create a funnel, review the consent banner. With no event after 15 minutes, checking stops and offers to start again.

If nothing arrives, open **Nothing arriving?**:

- the exact page address must be listed in step 1 (\`www.example.com\` and \`example.com\` are two addresses);
- in the browser Network tab, \`/i/v1/events\` must answer 202 (401: key, 403: origin);
- an ad blocker can block sending;
- the \`curl\` command shown runs a full diagnosis, with the fix for each point.`,
    },
    {
      id: 'ouvrir-un-replay',
      title: '4. Open a replay',
      body: `A replay is only recorded with the **Session replay** consent. A new project starts with the default consent banner already published, so there is nothing to set up first (you can adjust it in [Settings, Consent](/settings/consent)).

- Reload your site. The banner appears: click **Accept all**.
- Browse for a few seconds, then open [Replays](/sessions) and click the session. The player shows the replay and the event timeline.

By default the banner is shown everywhere in the world (the **Display regions** setting is **Everywhere**). With **EU only**, visitors outside the EU see no banner, so they have no replay either. A project created before this change keeps the setting it published.

If the session has no replay, the player shows "No replay for this session": sampling, consent or quota may be the cause.`,
    },
  ],
  related: ['concepts', 'installer-avec-un-agent', 'installer-sdk-web', 'installer-android'],
};

export default guide;
