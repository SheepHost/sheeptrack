import type { Guide } from '../../guide.model';

const guide: Guide = {
  slug: 'cohortes',
  category: 'analytics',
  title: 'Cohorts',
  summary: 'Group users by rules or by a list of identifiers, to filter the analyses and the replays, or to target feature flags.',
  sections: [
    {
      id: 'questions',
      title: 'What it answers',
      body: `A cohort is a named group of users: "Pro subscribers", "bought at least twice this month", "beta testers". Once created, it does two things: it shows what that group does in your analyses and replays, and it reserves a feature for that group in the rules of a [feature flag](/flags).

Cohorts are managed in [Cohorts](/cohorts).`,
    },
    {
      id: 'filter',
      title: 'Filter an analysis or the replays by cohort',
      body: `The short way: open the cohort, then click **See retention** or **See replays**. The filter is already set.

From an analysis:

1. Click "Filters" at the top of the page.
2. In **In cohort**, pick the group to keep. In **Not in cohort**, pick the one to leave out. You can use both: "Pro subscribers" without "internal team", for example.
3. A line at the top of the page names the chosen cohort. "Remove filter" goes back to everyone.

The filter follows you from page to page: overview, trends, events, funnels, retention, paths, dashboards and replays. It is also in the page address, so a link sent to a colleague opens the same view. An analysis added to a dashboard keeps its cohort.

Errors and heatmaps have no such filter: their figures are not kept per user. The page says so when a cohort is chosen.

The filter uses the current members of the cohort, even when you look at an old period.

Through the API: \`filters.cohortIds\` to keep and \`filters.excludeCohortIds\` to exclude in the analyses, \`cohortIds\` and \`excludeCohortIds\` in the session list.`,
    },
    {
      id: 'dynamic',
      title: 'Create a dynamic cohort',
      body: `A dynamic cohort is recomputed from rules.

1. In [Cohorts](/cohorts), click "New cohort", give it a name, keep the type **Dynamic**.
2. **Match**: "All rules" (intersection) or "Any rule" (union).
3. **Person properties**: filters on the properties saved by \`identify\`, for example \`plan\` is \`pro\`. Same operators as everywhere: is, is not, contains, >, >=, <, <=, in list, is set, is not set.
4. **Behaviour**: "Add behaviour", then an event, a comparator (>=, >, is, <=, <), a number and a duration. Example: \`purchase\`, >=, 2 times in the last 30 days. The duration goes from 1 to 400 days.
5. Save. The cohort is computed right away and opened.

Full example: "Active Pro buyers" = match "All rules", property \`plan\` is \`pro\`, behaviour \`purchase\` >= 1 time in the last 30 days.`,
    },
    {
      id: 'static',
      title: 'Create a static cohort',
      body: `A static cohort is a fixed list of identifiers (the user ids passed to \`identify\`).

1. "New cohort", type **Static**.
2. Pick a CSV file or paste the identifiers: one per line. A first line \`distinct_id\` is ignored, and so are duplicates. The number of detected identifiers is displayed.
3. Save.

To change the list later, open the cohort and use "Replace members with a CSV file": the new list replaces the old one.`,
    },
    {
      id: 'manage',
      title: 'Follow and maintain a cohort',
      body: `A cohort's page shows its type, member count, last computation date and the member list ("Load more" for the rest).

- **Recompute** (dynamic cohorts) runs the computation immediately. Otherwise all dynamic cohorts are recomputed automatically every hour.
- Editing the rules then "Save" recomputes at once.
- **Export CSV** downloads the member identifiers.
- **Delete** removes the cohort. Analyses filtered on it will no longer match.`,
    },
    {
      id: 'limits',
      title: 'Pitfalls and limits',
      body: `- The members of a dynamic cohort are **frozen between two computations**. A user who meets the conditions only joins at the next recompute, up to one hour later.
- A cohort holds at most 100,000 members. Beyond that the computation is refused.
- Behaviour rules count events. They cannot find people who have **never** done an event. With "<", "<=" or "is", the comparison only covers people who did it at least once: "< 3 times" means 1 or 2 times.
- Person-property rules only see identified users, with the properties sent by \`identify\`. This needs the "Personalization" consent: see Identify users.
- Static cohort identifiers must be exactly those sent to \`identify\` (case included).
- If your role has no access to personal data, you can only filter by cohorts built on events. Fixed lists and property rules point to specific people.
- In a flag, a cohort requires server-side evaluation: the flag is then not sent to SDKs.`,
    },
  ],
  related: ['retention', 'replays', 'feature-flags', 'identifier-utilisateurs', 'parcours'],
};

export default guide;
