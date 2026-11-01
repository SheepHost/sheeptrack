import type { Guide } from '../../guide.model';

const guide: Guide = {
  slug: 'retention',
  category: 'analytics',
  title: 'Retention',
  summary: 'Find out what share of users come back after their first visit, day after day or week after week.',
  sections: [
    {
      id: 'questions',
      title: 'What it answers',
      body: `Retention answers: "among the people who started on a given day, how many come back afterwards?". It tells you whether the product is used over time, not just tried once.

The screen is [Retention](/retention).`,
    },
    {
      id: 'build',
      title: 'Build an analysis',
      body: `Example: among people who sign up, who comes back to create a project?

1. Open [Retention](/retention).
2. **Starting event**: \`signup\`. It sets each person's cohort.
3. **Returning event**: \`project_created\`. This is what counts as "came back". Keep \`$pageview\` to measure plain return visits.
4. **Period**: Day or Week. **Columns**: 4, 8, 12 or 26 following periods.
5. Open "Filters on the starting event" to narrow the cohorts, for example \`plan\` is \`pro\`. These filters apply to the starting event only.
6. "Add to dashboard" saves the analysis.`,
    },
    {
      id: 'read',
      title: 'Read the matrix',
      body: `- Each row is a cohort: the people whose **first** starting event in the period falls on that day (or week). The "Users" column gives its size.
- Columns \`D0, D1, D2...\` (or \`W0, W1...\`) count periods elapsed since the start. \`D0\` is the same day, \`D1\` the next day.
- A cell shows the percentage of the cohort that did the returning event in that period. Hover it to see the number of people. The darker the colour, the higher the rate, relative to the best rate in the matrix.
- The first row, "Average", and the chart above give the average retention per column, weighted by cohort size.
- An empty cell is a period that has not happened yet: it is not a zero.`,
    },
    {
      id: 'limits',
      title: 'Pitfalls and limits',
      body: `- Cohorts are formed inside the **period** chosen at the top of the page. Make it long enough to get several cohorts: 7 days gives 7 rows in Day mode, 1 or 2 in Week mode.
- A person belongs to a single cohort, the one of their first starting event in the period.
- The return is counted from the starting period. If the returning event differs from the starting event, \`D0\` is therefore not necessarily 100%: it measures those who also did the returning event that day.
- Days and weeks follow the project time zone; weeks start on Monday.
- With few people per cohort, percentages swing a lot: look at the sizes before concluding.`,
    },
  ],
  related: ['cohortes', 'parcours', 'entonnoirs', 'tendances-et-evenements'],
};

export default guide;
