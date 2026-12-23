import type { Guide } from '../../guide.model';

const fence = '```';

const guide: Guide = {
  slug: 'evenements-personnalises',
  category: 'install',
  title: 'Custom events',
  summary: 'Send your own events with track, name them consistently and know the SDK reserved events.',
  sections: [
    {
      id: 'envoyer',
      title: 'Send an event',
      body: `Call \`track\` with the event name and, if needed, a properties object.

${fence}ts
// Web
import { track } from '@sheeptrack/web';
track('plan_selected', { plan: 'pro', seats: 5 });
${fence}

${fence}kotlin
// Android
SheepTrack.track("purchase", mapOf("amount" to 12, "currency" to "EUR"))
${fence}

With the HTML script: \`window.SheepTrack?.track('signup_clicked')\`.

To track a click without writing JavaScript, add \`data-pt-event\` to the element (or to one of its parents). Each click sends an event with the given name (100 characters at most), with the \`selector\` property:

${fence}html
<button data-pt-event="cta_click">Try it</button>
${fence}

On the web, a \`track\` called before \`init\` is ignored. With exempt measurement, a \`track\` (or a \`data-pt-event\`) from a visitor who has not accepted audience measurement yet is not sent, neither now nor later; the \`debug\` option says so once in the console. Events are sent in batches, then show up in [Live events](/events/live).`,
    },
    {
      id: 'proprietes',
      title: 'Properties',
      body: `- Use **flat** properties: \`{ plan: 'pro' }\`. Dashboard filters and breakdowns read top-level keys; a nested object cannot be filtered.
- Send amounts and counters as **numbers** (\`12\`, not \`"12"\`). The sum, average, minimum, maximum and percentile aggregates in [Trends](/trends) only read numbers.
- Avoid reserved names: \`url\`, \`referrer\`, \`lang\`, \`viewport_w\`, \`viewport_h\`, \`os\`, \`os_version\`, \`browser\`, \`browser_version\`, \`device_model\`, \`platform\`, \`app_version\`, \`app_build\`, \`network\`, \`orientation\` and \`utm_*\`. The SDK fills them itself, and a property of yours with the same name takes their place.
- Do not send personal data (email, name, address) in event properties. Use \`identify\` to link the event to a person.

The event name must be 1 to 200 characters long. The server refuses an event whose name is empty or longer, or whose properties are not an object.`,
    },
    {
      id: 'nommage',
      title: 'Naming conventions',
      body: `These rules are recommendations, not product constraints. Their purpose is to keep names you will still understand in six months.

- Write in lowercase \`snake_case\`, in English or in French, but keep the same language everywhere.
- Name events \`object_action\` in the past tense: \`signup_completed\`, \`invoice_paid\`, \`plan_selected\`.
- Never start with \`$\`: this prefix is reserved for the SDK.
- Put what varies in properties, not in the name: \`plan_selected\` with \`plan: 'pro'\`, not \`plan_pro_selected\`.
- Put no id, date or personal data in the name.
- Keep a name stable. Renaming it cuts the history: funnels and trends count by name.

Keep the list of your events in a shared document, with their properties.`,
    },
    {
      id: 'reserves',
      title: 'Reserved events',
      body: `The SDK sends these events itself. Names starting with \`$\` are reserved: do not create your own.

- \`$pageview\`: a page view, on load and on each URL change (History API and back navigation), whenever the cleaned URL changes. Properties: \`url\`, \`referrer\`, \`utm_*\`.
- \`$screen\`: an Android screen (\`name\` property).
- \`$autocapture\`: a click. Properties: \`selector\`, \`x\`, \`y\`, \`tag\`, \`pt_event\`. The element text is never recorded. Feeds the [Heatmaps](/heatmaps).
- \`$scroll_depth\`: the maximum scroll depth (\`max_pct\`), once per page view.
- \`$rageclick\`: at least 3 clicks within one second in a 30 pixel radius.
- \`$deadclick\`: a click on a link, a button or a \`data-pt-event\` element that changes neither the page nor the address within one second.
- \`$errorclick\`: a click followed by a \`$error\` within one second. Properties: the click position, and the error \`fingerprint\` and \`type\`.
- \`$error\`: an uncaught JavaScript error, an unhandled promise rejection (20 per page load at most) or an Android crash. Properties: \`message\`, \`stack\`, \`type\`, \`fingerprint\`, \`release\`. See [Errors](/errors).
- \`$web_vitals\`: the page \`lcp\`, \`inp\` and \`cls\`.
- \`$network\`: a \`fetch\` or XHR call (\`method\`, \`url\`, \`status\`, \`duration_ms\`). Calls to SheepTrack are excluded.
- \`$console\`: a console message (\`level\`, \`message\`), \`warn\` and \`error\` by default.
- \`$identify\`: a call to \`identify\`.
- \`$feature_flag_called\`: the first evaluation of a flag in a session.
- \`$session_end\`: the end of an Android session.

The \`pageviews\`, \`autocapture\`, \`errors\`, \`network\`, \`vitals\`, \`frustration\` and \`console\` options of \`init\` each turn off part of these events.`,
    },
  ],
  related: ['installer-sdk-web', 'installer-android', 'identifier-utilisateurs', 'tendances-et-evenements', 'entonnoirs'],
};

export default guide;
