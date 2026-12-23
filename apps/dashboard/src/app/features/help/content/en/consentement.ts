import type { Guide } from '../../guide.model';

const guide: Guide = {
  slug: 'consentement',
  category: 'privacy',
  title: 'Consent and banner',
  summary: 'Configure the consent banner, publish it by version, export the journal of choices and understand what the SDK does depending on the visitor\'s answer.',
  sections: [
    {
      id: 'reglages',
      title: 'Set up the banner',
      body: `The [Settings, Consent](/settings/consent) tab is reserved for owners and administrators. The **Banner** tab has four blocks: Behaviour, Categories, Texts, Appearance. The live preview shows the first visit and the preferences screen, in a light or dark theme.

**Behaviour**

- **Show the banner**: if you turn it off and publish, the SDK asks nothing and measures without cookies or storage (see below). For visitors in the EU this needs consent: without a banner, turn on exempt measurement, which then runs as strict measurement. The editor warns as long as neither is published.
- **Display regions**: "Everywhere" (default) or "EU only". The SDK guesses the EU from the browser time zone (\`Europe/...\`). Outside the chosen regions, the visitor is not asked: these visits are measured without cookies, with no replay and no identified user, and with strict measurement if exempt measurement is on.
- **Respect Global Privacy Control** (on by default): a GPC signal from the browser, or Do Not Track turned on, counts as a refusal of optional categories. The banner is not shown.
- **Audience measurement exempt from consent** (off by default): strict measurement with no cookie and no persistent id, while the visitor has not accepted audience measurement, before they choose and after a refusal. Only page views, clicks and scroll depth are sent. Campaign parameters (\`utm_*\`, \`gclid\`, \`fbclid\`...) are removed, the referrer is cut to its site and the server keeps only the major browser and OS version. Custom events (\`track\`, \`data-pt-event\`), errors, console, network and Web Vitals are not sent, not even later; flags return their default. A GPC signal (or Do Not Track) stops it if the option above is on, and the banner adds a small "Also refuse audience measurement" link; \`SheepTrack.optOut()\` stops it too. Events are kept 760 days at most (25 months): a longer duration can no longer be chosen in the project settings. Check with your legal adviser that your use falls under the exemption and mention this measurement in your privacy policy.
- **Choice validity (days)**: 1 to 395, 180 by default. After this period, the banner comes back.

**Categories.** "Strictly necessary" is always on. The other four can be left out of the banner: Audience measurement, Session replay, Personalisation, Marketing.`,
    },
    {
      id: 'textes',
      title: 'Texts and appearance',
      body: `Texts exist per language. French and English are required, and the banner holds 20 languages at most. Each visitor sees the language of their browser: the exact variant first (\`pt-BR\`), else the language (\`pt\`), else another variant of it, else English.

**Adding a language.** In the Texts block, click **Add a language**. German, Spanish, Italian, Dutch, Portuguese and Polish come with ready-made texts that say the same thing as the default French and English ones. They are a starting point: read them, or have them read, before publishing. For another language, type its code (\`sv\`, \`pt-BR\`) and fill in the fields. **Remove this language** deletes its texts.

The editor points out a language with empty texts, and a language whose texts are older than the French or English ones. If you read them and they are still right, click **These texts are still right**. With exempt measurement, the sentence added to the message is in English for a language without ready-made texts.

For each language:

- **Title** (200 characters at most) and **Message** (3000).
- The labels of the buttons **Accept all**, **Reject all**, **Customise**, **Save choices**, and of the **Manage** link (200 characters each).
- For each category, a name (200) and a description (1000).

The default texts put "Reject all" at the same level as "Accept all". In the message, \`{days}\` is replaced by the validity of the choice, so the text follows the setting. An older text that says "6 months" is flagged in the editor. With exempt measurement, a sentence is added at the end of the message to say what goes on without consent; the preview shows it. The label of the **Also refuse audience measurement** link (200 characters, optional: a default is used) is edited with the buttons.

**Appearance**

- Button, background and text colours: a CSS colour, for example \`#007c80\` or \`teal\`. An unknown colour is refused. A warning shows when the text contrast is below 4.5:1.
- **Font**, **Logo URL** (an https address) and **Position**: Bottom, Bottom left, Centre.

**With no setting, the banner takes the site's look**: its font, the page text and background colours, and the colour and corner radius of its first button. What you choose here wins. The site can also set the style in its own CSS with variables, without touching the dashboard:

\`\`\`
:root {
  --pt-primary: #c8005a; --pt-primary-text: #fff;  /* buttons */
  --pt-bg: #fff; --pt-text: #222; --pt-border: #ddd;
  --pt-font: "Inter", sans-serif; --pt-radius: 6px;
}
\`\`\`

Precedence: dashboard settings, then the site's \`--pt-*\` variables, then the look read from the page, then the default light or dark theme.`,
    },
    {
      id: 'publication',
      title: 'Draft, publication and versions',
      body: `What you edit is a **draft**. There is only one at a time.

- 1. **Save draft**: the status reads for example "Draft v3". Visitors do not see anything yet.
- 2. **Publish**: the version goes live and the SDK receives it within the next minute. The status becomes "Published v3".

A new project is created with the default banner already published (version 1), so visitors are asked for their choice from the first page view. Edit it whenever you like: your changes stay a draft until you publish. A project created before this default existed has no banner until you publish one: the editor shows "Defaults, not saved", and the SDK receives no banner. To use the default values, save then publish.

**Every publication creates a new version, and all visitors are asked again**: a choice is only valid for the version it was made on. Publish when the meaning of the banner really changes (new category, new purpose), not for a typo.

Published versions are counted ("3 published versions") and kept. To go back to an earlier text, edit the draft and publish: this creates a new version.

When a configuration is published, the server also checks what is sent: a replay chunk is refused without a valid "replay" consent, and an identified-user event is ignored without "personalisation" consent. The proof is the latest journal line for that visitor, on the current version and within its validity period. With no published configuration, the server trusts the SDK.`,
    },
    {
      id: 'sdk',
      title: 'What the SDK does depending on the choice',
      body: `- **No choice yet** (banner on): the SDK waits. It keeps at most 100 events in memory, sends nothing and writes nothing in the browser. With exempt measurement it does not wait: the strict in-memory measurement starts at once (unless a GPC or Do Not Track signal is present).
- **Closing the banner without choosing** (Escape key): nothing is recorded. Silence counts as a refusal.
- **Audience measurement refused**: the persistent id, the queue and the flag cache are erased, and no more events are sent. Exception: with exempt measurement, the strict in-memory measurement goes on (no cookie, no storage, no replay, no identification), unless a GPC or Do Not Track signal is present or the visitor also refused audience measurement.
- **Accepted later**: the full measurement resumes and the current page view is counted once.
- **Audience measurement accepted**: the SDK writes a persistent anonymous id in \`localStorage\` and sends events.
- **Session replay**: starts only with the "replay" category. Removing that category stops the recording in progress.
- **\`identify\`**: applied only with the "personalisation" category. Otherwise the call is kept on hold and runs if the visitor accepts later. Removing the category makes the user anonymous again.
- **No banner** (turned off or outside the regions): in-memory measurement only, with no cookie or persistent storage; strict measurement if exempt measurement is on. Exempt measurement does not remove the banner: it comes on top of it.

**Visitors can change their mind or withdraw consent at any time** (GDPR: withdrawing must be as easy as giving).

- Once a choice is made, a small round **Manage my cookies** button stays at the bottom left of every page and reopens the preferences.
- To replace it with your own link (in the footer for instance), add the \`data-pt-consent-open\` attribute to any element: the floating button goes away and a click on the element reopens the preferences, no code needed.

\`\`\`
<a href="#" data-pt-consent-open>Manage my cookies</a>
\`\`\`

From code:

\`\`\`
SheepTrack.consent.open();          // reopens the preferences ("Manage my cookies")
SheepTrack.optIn(['analytics']);    // records a choice from code
SheepTrack.optOut();                // withdrawal: erases local data and stops the strict measurement too
\`\`\`

**Drive your other tools** (PostHog, gtag, pixels loaded from npm or in JS) from the SheepTrack choice, with no second banner:

\`\`\`
SheepTrack.consent.get();           // { analytics: true, marketing: false, ... } or null while nothing is chosen
SheepTrack.consent.onChange((c) => { if (c?.marketing) loadPixel(); });  // on every change
addEventListener('pt:consent', (e) => console.log(e.detail));            // same, usable before the SDK loads
\`\`\`

Floating button, \`data-pt-consent-open\`, \`--pt-*\` variables, \`consent.get\` and \`consent.onChange\` need \`@sheeptrack/web\` 0.2.0 or later.

**Third-party scripts.** A script declared with \`type="text/plain"\` and \`data-pt-category\` only runs if the category is accepted:

\`\`\`
<script type="text/plain" data-pt-category="marketing" src="https://example.com/pixel.js"></script>
\`\`\``,
    },
    {
      id: 'journal',
      title: 'Journal of choices and CSV export',
      body: `The **Journal** tab keeps the proof of every choice: one line per decision, appended and never modified. Columns: Date, Visitor (anonymous consent id), Version, Source, Country, Choices.

Possible sources: **Banner** (\`banner\` in the export, click in the banner), **Site code (API)** (\`api\`, an \`optIn\` call), **Android sheet** (\`sheet\`, the Android SDK consent sheet), **Withdrawal** (\`withdraw\`, withdrawal of an earlier choice). The country is deduced from the IP address, which is not kept.

**Filters**: From, To, Source, Country (two-letter ISO code), Policy version, Visitor id (in full, as shown in the table). Dates are those of your time zone. The **Acceptance and refusal** block counts, among the loaded entries, each visitor's latest decision: "Accepted everything" and "Refused everything". A category that visitor's banner did not offer counts neither way.

**Export CSV** downloads \`consent-log.csv\` with the same filters, 100,000 lines at most, with the columns \`id\`, \`ts\`, \`consent_id\`, \`policy_version\`, \`source\`, \`country\`, then one column per category. The export is recorded in the organization's audit log.

Journal lines are deleted after 395 days by default. The instance operator sets this period with the \`CONSENT_LOG_RETENTION_DAYS\` variable (see the guide "GDPR and data retention").`,
    },
  ],
  related: ['rgpd-et-retention', 'replays', 'identifier-utilisateurs', 'installer-sdk-web'],
};

export default guide;
