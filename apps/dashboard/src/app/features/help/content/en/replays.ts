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

Sort by **Date**, **Duration** or **Errors**, ascending or descending. Open "Filters": they all combine, and their count is displayed. Click "Apply" to run the search.

- **Page or screen**: the session visited an address containing this text.
- **Event**: the session contains an event with this exact name.
- **User**: exact identifier.
- **Error message**: an error of the session contains this text.
- **Countries**: ISO codes separated by commas (\`FR,DE\`).
- **Browser**, **Device**: contains this text. **System** and **Platform**: exact value (\`Android\`, \`web\`).
- **Flag (key=value)**: the session received this flag value, for example \`new-menu=variant-b\`.
- **Clicked selector**: exact CSS selector, as captured.
- **Min / Max duration (s)**: in seconds.
- **With errors**, **With rage clicks**, **With error clicks**, **With replay**: pick Yes (the session has them), No (it does not) or Any.

Some useful searches:

- Where people get frustrated: **With rage clicks** = Yes.
- An error followed by a failed click: **With error clicks** = Yes.
- What happened to a specific customer: **User**.
- Long problematic sessions: sort by **Errors**, descending.`,
    },
    {
      id: 'player',
      title: 'Watch a session',
      body: `Click a row to open the session. The player is on the left, the timeline on the right.

**Player**
- Play / pause, progress bar, speed 0.5×, 1×, 2×, 4× or 8×, "Skip inactivity", fullscreen.
- Keyboard: space (play/pause), left and right arrows (5 seconds), \`[\` and \`]\` (speed), \`f\` (fullscreen).
- The "Network and console" panel lists the session's requests and console messages.
- **Markers** on the progress bar flag clicks, errors, failed requests (status 400 and above, or no response), rage clicks, dead clicks and your events. Click a marker to jump there.

**Timeline** (right): all the events of the session, with a filter All / Clicks / Errors / Network / Custom / Frustration / Pages. Clicking a row starts playback 2 seconds before the event. The timeline does not detail error clicks: use the "Errors" filter. It is limited to 5,000 events per session.

From an [error](/errors) ("Watch replay") or from an event ("Open the session"), playback starts at the time of the event. From a [funnel](/funnels), "Open replay" opens the dropped user's last session.`,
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
      body: `**Share**: on a session page, "Share", link duration (1, 7 or 30 days), "Create link". Copy it right away: it is shown only once. Anyone with the link watches this session read-only until it expires, without an account. A link is revoked through the API (\`DELETE /api/v1/projects/:projectId/share-links/:linkId\`); the list is a \`GET\` at the same address.

**Delete**: the "Delete" button removes the session, its replay and its events, permanently. It is reserved for admins and owners.`,
    },
    {
      id: 'limits',
      title: 'Pitfalls and limits',
      body: `- **No replay for this session**: the session page gives the reason when it is known. Possible causes: replay disabled, no consent banner published (without one the SDK measures without cookies and never records), "Session replay" consent refused, session not picked by sampling, a recording trigger that never fired, recording paused by the site, recorder script blocked (ad blocker, Content-Security-Policy, or the SDK files served without CORS from another domain), monthly replay quota reached, recording too large, or retention elapsed. On Android, recording can also wait for Wi-Fi.
- **Incomplete replay**: part of the visit is missing when a recording stopped on the way (quota reached during the visit, recording paused, a chunk refused or lost).
- **Retention**: 30 days by default for replays, 395 for events; adjustable in [Settings, Project](/settings/project), Data retention section. With these values, the replay disappears long before the session's events.
- **The replay stays blank** (self-hosting): the player needs a second domain, see "PLAYER_ORIGIN" in the self-hosting guide.
- The period filters on the session start. A collection lists all its sessions, whatever the period, environment and version.
- Content filters (URL, event, error...) search the session's events, ±10 minutes around it.
- A shared link gives access to the recorded content. Check masking before distributing it.`,
    },
  ],
  related: ['erreurs-et-sourcemaps', 'heatmaps', 'consentement', 'rgpd-et-retention', 'partage-securise'],
};

export default guide;
