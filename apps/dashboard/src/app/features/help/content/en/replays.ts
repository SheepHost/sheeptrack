import type { Guide } from '../../guide.model';

const guide: Guide = {
  slug: 'replays',
  category: 'replay',
  title: 'Session replays',
  summary: 'Find a session with filters, play it back, spot key moments, mask sensitive data and share a link.',
  sections: [
    {
      id: 'list',
      title: 'Find a session',
      body: `[Replays](/sessions) lists the project's sessions over the period chosen at the top of the page, 25 per page (Previous / Next). A session can exist without a replay: its "Replay" badge tells whether it was recorded.

Sort by **Date**, **Duration**, **Errors** or **Frustration**, ascending or descending. **Live**, **Frustrated visitor** and **Not viewed** are one click away; "Filters" opens the others. They all combine, apply as soon as they are chosen, and their count is displayed.

- **Country**, **Browser**, **System**, **Platform**, **Duration**: pick from a list.
- **Event**: the session contains this event.
- **Flag**: the session received this value of the flag.
- **With errors**, **With repeated clicks**, **With failed clicks**, **With replay**: a first click keeps the sessions that have them, a second one those that do not ("Without errors"), a third one removes the filter.
- Under "More criteria", **Page or screen**: the session visited an address containing this text. **Visitor**: exact identifier. **Error message**: an error of the session contains this text. **Device**: contains this text. **Clicked selector**: exact CSS selector, as captured.

Some useful searches:

- Where people get frustrated: **Frustrated visitor**, or **With repeated clicks**.
- An error followed by a failed click: **With failed clicks**.
- What happened to a specific customer: **Visitor**.
- Long problematic sessions: sort by **Errors**, descending.`,
    },
    {
      id: 'player',
      title: 'Watch a session',
      body: `Click a row to open the session. At the top, the problems of the visit and the pages it went through; below, the player on the left and the story of the visit on the right. The arrow of a problem starts playback 2 seconds before it; a page moves the replay to that page.

**Player**
- Play / pause, progress bar, speed 0.5×, 1×, 2×, 4× or 8×, "Skip inactivity", fullscreen.
- Keyboard: space (play/pause), left and right arrows (5 seconds), \`[\` and \`]\` (speed), \`f\` (fullscreen), \`l\` (back to live).
- The "Network and console" panel lists the session's requests and console messages.
- **Markers** on the progress bar flag the problems (errors, failed requests with status 400 and above or no response, repeated clicks, clicks with no effect and failed clicks) and your notes. Click a marker to jump there.

**Story** (right): what the visitor did, page by page, in plain sentences. **Problems** keeps only what went wrong, **Notes** holds your team's comments. Clicking a row moves playback to 2 seconds before it. "Show the technical detail", below the story, lists the raw events, requests and console messages. The story is limited to 5,000 events per session.

From an [error](/errors) ("Watch replay") or from an event ("Open the session"), playback starts at the time of the event. From a [funnel](/funnels), "Open replay" opens the dropped user's last session.`,
    },
    {
      id: 'live',
      title: 'Follow a visit live',
      body: `A visit in progress has the **Live** badge in the list. The **Live** filter keeps only those, whatever the period. Open one: the player shows the visitor's screen a few seconds behind, and the story fills in by itself (pages, clicks, errors). The live view is included from the Premium plan; without it, the badge stays visible and the session opens as a plain replay.

- **Going back**: pause or move along the bar, the visit keeps being recorded. "Back to live", in the player, or the \`l\` key returns to the latest moment.
- **Visitor inactive**: shown after 30 seconds without a gesture. A visitor who is reading, switched tabs or left all look the same from here.
- **End of the visit**: after 2 minutes with nothing received, the page becomes a plain replay, without a reload. If the visitor comes back, the live view resumes.
- **Connection lost**: the page retries by itself and catches up.

Watching a visit records nothing more: it is the same data as the replay, with the same masking and the same consent. You need the right to view replays, and a share link never shows the live view. To turn it off for a project: [Settings, Project](/settings/project), Session replay section, **Live view**. Mention it in your privacy policy if your team uses it.`,
    },
    {
      id: 'privacy',
      title: 'Masking and privacy',
      body: `Replay records the screen, not just events: set up masking before turning it on.

In [Settings](/settings/project), "Session replay" section:
- **Enable replay** and **Sessions recorded (%)**: share of sessions recorded. It combines with the project's session sampling.
- **Mask all form inputs**: on by default. Typed values never leave the browser. Turned off, checkboxes, radio buttons and the other non-text fields are recorded as they are; text, password, email, phone, search, URL, number, text area and drop-down fields stay masked.
- **Blocked elements (CSS selector)**: these elements are never recorded, like with the \`data-pt-block\` attribute set in your code.

What is recorded without any setting: the visible text of the page, the addresses of images (not their pixels) and the page structure. Only form fields are masked by default. Mask or block anything else that is sensitive (account pages, names, addresses, messages) with the two attributes below or the blocked selector.

In your code, \`data-pt-mask\` replaces an element's text with asterisks while keeping it in the layout. \`data-pt-block\` keeps the element from being recorded (an empty frame replaces it) and its clicks from being captured.

The SDK also strips from snapshots: field values, attributes whose name suggests a password, token, email or card, credentials and anchors in addresses, and sensitive URL parameters.

**Canvas** (charts, maps, editors): not recorded by default. The **Record canvases** option captures them as WebP images, 2 per second, quality 0.4. A full-screen animated canvas adds 40 to 120 KB per second to the replay; a still canvas costs one image. A canvas under \`data-pt-block\` or your blocked selector is not captured. If your site's CSP forbids \`blob:\` workers, replay goes on without canvases. **Mask all form inputs** does not apply to canvas pixels: if a canvas draws what the visitor types (a drawing or text editor, a signature pad), its images show that text. Block the canvases that display sensitive content, or leave canvas recording off.

**Iframes**: same-origin iframes are recorded. For an iframe on another origin (another domain, but also another port or scheme of the same host), turn on **Record cross-origin iframes**, load the SDK in the iframe's page with the same project key (the visitor must have accepted replay there), and list the parent page's origin, for example \`https://www.example.com\`. The iframe's SDK then sends its events to the parent page, which adds them to its session. With no origin listed, a page shown in an iframe records its own session. The iframe's origin must also be in the project's **Allowed origins**: the parent origin list only lets the iframe forward its events, it does not authorize its requests to the server. The SDK checks the parent page's origin with \`location.ancestorOrigins\`. Browsers that do not expose it (Firefox) forward nothing: there the iframe records its own session.

Replay is recorded only if the visitor accepted the "Session replay" category of the [consent banner](/settings/consent); the server rejects the data otherwise. On Android, the screen is recorded as images. \`EditText\` fields, password fields, \`WebView\`s and masked views are blacked out; all other text and images are visible. Jetpack Compose fields are not detected automatically: add \`Modifier.sheepMask()\` to each sensitive one. \`SheepTrack.mask(view)\` masks a view, \`SheepTrack.noCapture(activity)\` a whole screen.`,
    },
    {
      id: 'share',
      title: 'Share and delete',
      body: `**Share**: on a session page, "Share", link duration (1, 7 or 30 days), "Create link". Copy it right away: it is shown only once. Anyone with the link watches this session read-only until it expires, without an account. [Settings, Share links](/settings/share) lists the links and revokes them. Deleting the session revokes its links. You can also ask for a password and open the link at the current moment: see the guide "Secure replay sharing".

**Delete**: the "Delete" button removes the session, its replay and its events, permanently. It is reserved for admins and owners.`,
    },
    {
      id: 'limits',
      title: 'Pitfalls and limits',
      body: `- **No replay for this session**: the session page gives the reason when it is known. Possible causes: replay disabled, no consent banner published (without one the SDK measures without cookies and never records), "Session replay" consent refused, session not picked by sampling, a recording trigger that never fired, recording paused by the site, recorder script blocked (ad blocker, Content-Security-Policy, or the SDK files served without CORS from another domain), monthly replay quota reached, recording too large, or retention elapsed. On Android, recording can also wait for Wi-Fi.
- **Incomplete replay**: part of the visit is missing when a recording stopped on the way (quota reached during the visit, recording paused, a chunk refused or lost).
- **Retention**: 30 days by default for replays, 395 for events; adjustable in [Settings, Project](/settings/project), Data retention section. With these values, the replay disappears long before the session's events.
- **The replay stays blank** (self-hosting): the player needs a second domain, see "PLAYER_ORIGIN" in the self-hosting guide.
- **Different fonts**: the player loads the site's own web fonts from the site, and browsers refuse a font from another domain unless its server allows it. Without the \`Access-Control-Allow-Origin\` header on the font files (\`*\`, or the player's origin), the text shows in a default font. The recording itself is complete.
- **Two windows side by side**: a visitor who keeps two windows of the site visible at once has a single session, and the replay switches between them.
- The period filters on the session start. A collection lists all its sessions, whatever the period, environment, version and cohort.
- Content filters (URL, event, error...) search the session's events, ±10 minutes around it.
- A shared link gives access to the recorded content. Check masking before distributing it.`,
    },
  ],
  related: ['erreurs-et-sourcemaps', 'heatmaps', 'consentement', 'rgpd-et-retention', 'partage-securise'],
};

export default guide;
