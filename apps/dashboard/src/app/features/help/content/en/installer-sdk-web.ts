import type { Guide } from '../../guide.model';

const fence = '```';

const guide: Guide = {
  slug: 'installer-sdk-web',
  category: 'install',
  title: 'Install the web SDK',
  summary: 'Add SheepTrack to a website with a script tag or the npm package, and set the collection options.',
  sections: [
    {
      id: 'balise-script',
      title: 'With a script tag',
      body: `Paste the tag in the \`<head>\` of every page. Replace the host and key with those from [Settings > Installation](/settings/install), which gives you the snippet already filled in.

${fence}html
<script src="https://YOUR-HOST/sdk/sheeptrack.js" data-key="pk_xxx" data-host="https://YOUR-HOST" defer></script>
${fence}

- \`data-key\`: the project public key. With it, the script initializes itself.
- \`data-host\`: your instance address. Without it, the SDK uses the script origin.
- \`data-env="dev"\`: sends events to the \`dev\` environment (default: the project "Default environment").

The script loads \`replay.js\`, \`consent.js\`, \`fingerprint.js\` and \`hints.js\` on demand, from the same folder. Serve these files together: the instance already does under \`/sdk/\`.

The script defines \`window.SheepTrack\`. Because it loads deferred, call it with \`?.\` or from an event handler:

${fence}html
<script>window.SheepTrack?.track('signup_clicked')</script>
${fence}

Without \`data-key\`, call \`SheepTrack.init('pk_xxx', { host: 'https://YOUR-HOST' })\` yourself.`,
    },
    {
      id: 'sans-code',
      title: 'WordPress, Shopify, Webflow and Google Tag Manager',
      body: `[Settings > Installation](/settings/install) lists these tools first under **Your site is built with**. Pick yours: the code and the steps appear, and **Copy a message to send** packs it all for whoever runs the site.

**WordPress and WooCommerce**

- 1. Plugins > Add Plugin: install and activate **WPCode**.
- 2. Code Snippets > Header & Footer.
- 3. Paste the tag in the **Header** box, then **Save Changes**. Empty the site cache if it has one.

**Shopify**

- 1. Online Store > Themes.
- 2. "…" menu of the live theme > **Edit code**.
- 3. In \`layout/theme.liquid\`, paste the tag just before \`</head>\`, then **Save**.

Shopify's checkout, thank you and order status pages do not run theme code: purchases are not seen there.

**Webflow**

- 1. Site settings, **Custom code** tab.
- 2. Paste the tag in **Head code**, then **Save changes**.
- 3. **Publish**: the code only works on the published site.

Custom code needs a paid Webflow plan (an active Site plan or a paid Workspace).

**Google Tag Manager**

Google Tag Manager strips \`data-…\` attributes from script tags: do not paste the HTML tag, paste this instead.

\`\`\`html
<script>
  (function () {
    var s = document.createElement('script');
    s.src = 'https://YOUR-HOST/sdk/sheeptrack.js';
    s.setAttribute('data-key', 'pk_xxx');
    s.setAttribute('data-host', 'https://YOUR-HOST');
    document.head.appendChild(s);
  })();
</script>
\`\`\`

- 1. Tags > New.
- 2. Tag Configuration > **Custom HTML**, paste the code.
- 3. Triggering: **All Pages**.
- 4. **Save**, then **Submit** and **Publish**.

**Try your install.** With the default banner, a visit only counts once it has been accepted: open the site, click **Accept all**, then look at step 3.`,
    },
    {
      id: 'origines',
      title: 'Allow your site origins',
      body: `The server only accepts events from a browser when the page origin is in the project list ([Settings > Project](/settings/project), "Allowed origins"). Empty list: every browser is refused (403 "Origin not allowed").

- Add each exact origin: \`https://www.example.com\` and \`https://example.com\` are two origins.
- Allow subdomains with a wildcard: \`https://*.example.com\`.
- During development, also add \`http://localhost:5173\` (or your dev server port).

To check an origin without a browser:

${fence}bash
curl "https://YOUR-HOST/i/v1/doctor?key=pk_xxx&origin=https://www.example.com"
${fence}

The response lists the checks (key, origin, consent, first event received) and the fix for each.`,
    },
    {
      id: 'npm',
      title: 'With npm',
      body: `${fence}bash
npm install @sheeptrack/web
${fence}

${fence}ts
import { init, track } from '@sheeptrack/web';

init('pk_xxx', { host: 'https://YOUR-HOST', environment: 'prod', release: '1.4.2' });
track('plan_selected', { plan: 'pro' });
${fence}

Call \`init\` once, before any \`track\`. A \`track\` called before \`init\` is ignored. Outside a browser (server-side rendering), \`init\` does nothing.

The package also exports \`identify\`, \`reset\`, \`optIn\`, \`optOut\`, \`consent\`, \`flags\` and \`replay\`.`,
    },
    {
      id: 'frameworks',
      title: 'Vue, Nuxt, Astro, Angular and React',
      body: `Initialize the SDK in the browser, once, when the app starts.

${fence}ts
// Vue, src/main.ts
import { init } from '@sheeptrack/web';
init(import.meta.env.VITE_ST_KEY, { host: import.meta.env.VITE_ST_HOST });
// createApp(App).use(router).mount('#app');
${fence}

${fence}ts
// Nuxt, plugins/sheeptrack.client.ts (app/plugins/ in Nuxt 4)
import { init } from '@sheeptrack/web';
export default defineNuxtPlugin(() => {
  init('pk_xxx', { host: 'https://YOUR-HOST' });
});
${fence}

${fence}astro
---
// src/layouts/Base.astro
---
<script>
  import { init } from '@sheeptrack/web';
  init(import.meta.env.PUBLIC_ST_KEY, { host: import.meta.env.PUBLIC_ST_HOST });
</script>
${fence}

${fence}ts
// Angular, src/main.ts (before bootstrapApplication)
import { init } from '@sheeptrack/web';
init('pk_xxx', { host: 'https://YOUR-HOST' });
${fence}

${fence}tsx
// React, src/main.tsx (before createRoot)
import { init, track } from '@sheeptrack/web';
init(import.meta.env.VITE_ST_KEY, { host: import.meta.env.VITE_ST_HOST });
// <button onClick={() => track('cta_click')}>
// or with no code: <button data-pt-event="cta_click">
${fence}

The SDK listens to the History API: route changes in a single-page app (including Astro's \`<ClientRouter />\`) produce \`$pageview\` events.`,
    },
    {
      id: 'options',
      title: 'Init options',
      body: `\`init(publicKey, options)\` accepts:

- \`host\` (required): instance address.
- \`environment\`: \`'prod'\` or \`'dev'\`. When omitted, the project's default environment setting applies, which is not necessarily \`prod\`.
- \`release\`: your app version. It is sent as \`app_version\` and with every \`$error\`.
- \`pageviews\`, \`autocapture\`, \`errors\`, \`network\`, \`vitals\`, \`frustration\`: \`false\` turns off, respectively, page views, clicks and scroll, errors, network calls, Web Vitals, and rage, dead and error clicks. Everything is on by default.
- \`console\`: console levels captured. Default: \`['warn', 'error']\`. \`false\` turns it off.
- \`sensitiveParams\`: extra URL parameters to strip from recorded URLs.
- \`batchInterval\` (default 5000 ms) and \`batchSize\` (default 20): how often events are sent.
- \`flagsPollMs\` (default 30000 ms): how often feature flags are refreshed.

The SDK already strips common parameters such as \`token\`, \`password\`, \`email\` or \`code\` from URLs.

The complete reference (every method, reserved event, limit, offline behaviour and framework recipe) is in the [web SDK reference](https://github.com/SheepHost/sheeptrack/blob/main/docs/sdk-web.md). To send events from your own code, see the [ingestion protocol](https://github.com/SheepHost/sheeptrack/blob/main/docs/ingestion-protocol.md).`,
    },
    {
      id: 'verifier-et-marquer',
      title: 'Check and mark elements',
      body: `Load a page: [Settings > Installation](/settings/install) shows **First events received**, and the \`$pageview\` event appears in [Live events](/events/live).

Three HTML attributes control collection:

- \`data-pt-event="name"\` on a clickable element: each click sends an event named \`name\`.
- \`data-pt-mask\`: the element text is masked in the replay.
- \`data-pt-block\`: the element is not recorded in the replay and its clicks are not captured.

Replays and identification require consent. Without a user choice, the SDK writes nothing in the browser (no cookie, no local storage) and keeps the anonymous id in memory.`,
    },
  ],
  related: ['prise-en-main', 'installer-android', 'identifier-utilisateurs', 'evenements-personnalises', 'consentement'],
};

export default guide;
