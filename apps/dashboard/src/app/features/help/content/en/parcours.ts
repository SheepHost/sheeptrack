import type { Guide } from '../../guide.model';

const guide: Guide = {
  slug: 'parcours',
  category: 'analytics',
  title: 'Paths, lifecycle and attribution',
  summary: 'See which pages sessions go through, and analyse lifecycle, regularity, correlations and where conversions come from.',
  sections: [
    {
      id: 'questions',
      title: 'What it answers',
      body: `The [Paths](/paths) screen has five tabs:

- **Paths**: which pages sessions go through, from one page to the next.
- **Lifecycle**: how many users are new, returning, resurrecting or dormant.
- **Stickiness**: on how many days (or weeks) users come back.
- **Correlation**: which properties or events set apart those who succeed from those who fail.
- **Attribution**: which source or campaign gets credit for a conversion.`,
    },
    {
      id: 'paths',
      title: 'Paths tab',
      body: `1. Open [Paths](/paths). The diagram (Sankey) computes by itself over the period chosen at the top of the page.
2. **Start page**: keep only sessions that visit this page. The path starts at their first visit. Example: \`/pricing\`.
3. **End page**: the path stops at the first visit of this page. Example: \`/checkout\`.
4. **Steps** (2 to 10) sets the number of columns. **Max flows** (10, 20, 40 or 80) limits the number of links per step.
5. **URL grouping** merges similar pages, one pattern per line: \`/products/*\` groups \`/products/1\` and \`/products/2\`.

Page patterns: \`*\` stands for one segment (\`/products/*\`), \`**\` for anything (\`/docs/**\`).

Under the diagram, two tables list entry and exit pages. Only \`$pageview\` and \`$screen\` events count, grouped by session. Reloads and pages visited twice in a row count once. The address is reduced to its path, without domain, parameters or anchor.`,
    },
    {
      id: 'lifecycle',
      title: 'Lifecycle and stickiness',
      body: `**Lifecycle**: pick Day or Week and, if needed, an "Activity event" (any event by default). The bar chart counts, for each period:

- **New**: first activity in the project.
- **Returning**: active this period and the previous one.
- **Resurrecting**: back after a pause, already seen before.
- **Dormant**: active the previous period, silent now.

**Stickiness**: same settings. Each bar shows how many users were active on exactly 1, 2, 3... periods of the chosen range. A 30-day range gives 30 bars. Bars concentrated on the left mean few users come back often.`,
    },
    {
      id: 'correlation',
      title: 'Correlation',
      body: `1. **Cohort event**: what all analysed users did, for example \`$pageview\` or \`signup\`.
2. **Success event**: what defines success, for example \`purchase\`.
3. The summary tells how many users reached success and how many did not.
4. The table ranks properties of the starting event (\`plan = pro\`, \`browser = Safari\`...) and events that happened afterwards by **odds ratio**. Above 1, the value is associated with success; below 1, with failure. The Succeeded and Failed columns give the number of users concerned in each group.

A correlation is not a cause. It tells you where to look, then you must check, for example with an [experiment](/experiments). Values seen by fewer than 5 users are dropped, and only the first 30 rows are shown. The analysis covers the 14 days following the cohort event.`,
    },
    {
      id: 'attribution',
      title: 'Attribution',
      body: `1. **Conversion event**: for example \`purchase\`.
2. **Dimension**: Source, Medium, Campaign, or Source / medium / campaign.
3. **Look-back window**: 7, 14, 30 or 90 days before the conversion.

The chart and table compare, for each value, the conversions credited to the user's **first touch** and **last touch**.

When [revenue](/help/revenu) is set up, the table adds the buyers and amounts of each value.

A touch is an event carrying a \`utm_source\` or a referrer from a site other than yours (the hosts your site is served from, such as \`shop.example.com\` and \`checkout.example.com\`, do not count). Without a touch, the conversion goes to \`(direct)\`. \`utm_\` parameters are read from the page URL by the SDK. Once the visitor has accepted measurement, the SDK keeps them for the tab (30 minutes of inactivity at most), so the next pages of a multi-page site still carry the campaign. Without consent they are only read on the landing page.`,
    },
    {
      id: 'limits',
      title: 'Pitfalls and limits',
      body: `- A path like \`/products/42?ref=x\` is reduced to \`/products/42\`. Without grouping, each product id creates its own node: add a pattern.
- A session without a session id is grouped by user.
- Lifecycle "New" only knows the data still retained in the project.
- The Lifecycle, Stickiness, Correlation and Attribution tabs cannot be added to a dashboard from the interface (the API allows it).
- The settings of each tab are kept in the page address.`,
    },
  ],
  related: ['entonnoirs', 'retention', 'cohortes', 'heatmaps'],
};

export default guide;
