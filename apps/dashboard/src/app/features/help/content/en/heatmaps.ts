import type { Guide } from '../../guide.model';

const guide: Guide = {
  slug: 'heatmaps',
  category: 'analytics',
  title: 'Heatmaps',
  summary: 'See where visitors click, how far they scroll a page and which elements frustrate them.',
  sections: [
    {
      id: 'questions',
      title: 'What it answers',
      body: `Heatmaps answer:

- Where do visitors click on this page? Is the main button seen and used?
- How far do they scroll? Is the important content below the fold?
- On which pages and elements do frustrated clicks happen?

The screen is [Heatmaps](/heatmaps). It has three views: **Clicks**, **Scroll** (scroll depth) and **Frustration** (rage, dead and error clicks).`,
    },
    {
      id: 'build',
      title: 'Show a heatmap',
      body: `1. Set the period at the top of the page. Heatmaps only use the period, not the environment or the version.
2. Type a **page or screen** in the "Page or screen (URL pattern)" field, or click a row of the "Pages" table at the bottom of the screen. Examples: \`/pricing\`, \`/products/*\`. The pattern applies to the path, without domain or parameters. \`*\` stands for one segment, \`**\` for anything.
3. Pick the view.
4. For clicks and scroll, pick the **device**: Desktop or Mobile. A phone and a computer lay the same page out differently, so their clicks are not mixed on one map (except for days computed before the split, which are all filed under Desktop until they are rebuilt). The labels show the number of clicks per device for the period.

**Clicks**: a density map of clicks. If a replay of this page exists, it is drawn over the page snapshot ("Show the page snapshot" checkbox). The snapshot comes from a replay made on the same kind of device and is shown at the width it was recorded at (a phone page stays phone-sized). Otherwise you see a density grid on a blank page.

**Scroll**: the number of measured page views, the share of views that reached 25, 50, 75 and 100% of the page, and a curve in 5% steps.

**Frustration**: a table per page, sorted by number of frustrated clicks, with the most affected elements (CSS selector). Click a page to open its click map.`,
    },
    {
      id: 'definitions',
      title: 'What the SDK measures',
      body: `- **Click**: every click on the page, with its position in the document. The text is never recorded.
- **Rage click**: at least 3 clicks within one second, less than 30 pixels apart.
- **Dead click**: a click on a link, button or equivalent element, with no page change or navigation in the following second.
- **Error click**: a click followed by a JavaScript error within one second.
- **Scroll**: the maximum depth reached, measured as a percentage of the document height, sent when the visitor leaves or changes page.

An element carrying \`data-pt-block\` (or inside one) is not captured. Turning automatic capture off (\`autocapture: false\`) removes clicks and scroll; \`frustration: false\` only removes rage, dead and error clicks. One page load sends at most 500 clicks.`,
    },
    {
      id: 'limits',
      title: 'Pitfalls and limits',
      body: `- **One-day delay**: click and scroll maps are computed every night (around 2:30 am, server time) for yesterday and the day before, in the project time zone. Today's clicks do not show up before tomorrow. The "Pages" table stays empty until a first computation has run. The frustration view is computed on demand.
- Clicks are placed on a 500 × 500 grid proportional to the document size. For a page whose height varies a lot (dynamic content, responsive layout), the map is approximate.
- **Mobile** means a viewport narrower than 768 px (or a native app); anything wider counts as Desktop, tablets included. Heatmap data computed before the device split is all filed under Desktop until the days are rebuilt.
- Click heatmaps come from the web SDK (position and document size). A mobile app does not produce them.
- The scroll map only counts views where a depth was received. A visitor who closes the tab abruptly may not be measured.
- The "Pages" table lists at most 200 pages; the frustration view at most 50.
- The page snapshot comes from a replay of the last 30 days: its version of the site may differ from the current page.
- A "dead" click is not always a defect: a button that does nothing visible (copy to clipboard) triggers one.`,
    },
  ],
  related: ['replays', 'erreurs-et-sourcemaps', 'parcours', 'installer-sdk-web'],
};

export default guide;
