import type { Guide } from '../../guide.model';

const guide: Guide = {
  slug: 'tendances-et-evenements',
  category: 'analytics',
  title: 'Trends and events',
  summary: 'Inspect events one by one, then count how they evolve over time with one or more series.',
  sections: [
    {
      id: 'questions',
      title: 'What it answers',
      body: `Two complementary views:

- **[Events](/events)** lists the raw events received. Use it to check that an event arrives and to see its properties.
- **Trends** counts an event per hour, day or week. Use it to answer "how many sign-ups per day?" or "how many different users bought this week?".

The [Trends](/trends) page has its own entry in the sidebar, Analyze group.`,
    },
    {
      id: 'events',
      title: 'Explore events',
      body: `1. Open [Events](/events). The list follows the period, environment, version and [cohort](/help/cohortes) selected at the top of the page (last 7 days by default).
2. Fill in one or more fields: **Event name**, **User**, **Session**. Names autocomplete from the events of the last 7 days.
3. To filter on a property, pick the property, an operator (**is**, **is not**, **contains**, **is set**, **is not set**) and a value, then "Add filter". Filters combine.
4. Click "Apply". The list loads 50 rows at a time; "Load more" shows the next ones.
5. Click a row to see the full event as JSON. If it belongs to a session, "Open the session" takes you to its replay.

"Live events" shows new events as they arrive, within about two seconds. The Filter field narrows what is displayed, Pause freezes the list. The feed follows the environment, not the period or the version. Use it right after installing the SDK to check that everything arrives.

Event names starting with \`$\` come from the SDK (\`$pageview\`, \`$autocapture\`, \`$error\`...). Your own events have no \`$\`.`,
    },
    {
      id: 'build',
      title: 'Build an insight',
      body: `Example: compare sign-ups to visits to get a conversion rate.

1. In "Trends", series **A** is prefilled with \`$pageview\`. Replace it with \`signup\` (use your own event names).
2. Pick the **Aggregate**:
   - **Total count**: how many times the event happened.
   - **Unique users**: how many different people triggered it.
   - **Sum**, **Average**, **Minimum**, **Maximum**, **Median (p50)**, **p90**, **p99**: computed on a numeric property. Type its name in "Numeric property", for example \`amount\`.
3. "Filters" (under the series) restricts the series to some events, for example \`plan\` is \`pro\`.
4. "Add series" adds B, C, D, E (5 series at most). Add \`$pageview\` as B.
5. With at least two series, the **Formula** field appears. Type \`A/B*100\`: the result is an extra line, here the percentage of visits that sign up. Operators: \`+ - * /\` and parentheses. Letters follow the order of the series on screen.
6. Pick the **Interval** (Hour, Day, Week) and the **Chart** type (Line, Area, Bars).
7. "Breakdown by property" splits each series by the values of a property, for example \`country\`. Only the 5 most frequent values are kept. Events without the property form the value \`(none)\`. The formula is disabled while a breakdown is active.
8. "Compare with previous period" adds the previous period as dashed lines: the same days shifted back, up to the same time when the period is still running.

The analysis recomputes on every change. The page address contains the query: copy it to share exactly the same view.`,
    },
    {
      id: 'read',
      title: 'Read the result',
      body: `- Hover the chart (or use the arrow keys) to see each series' values at a date. Annotations from the [dashboard](/dashboards) appear on the chart.
- Days and weeks follow the project time zone. A week starts on Monday.
- "Last 7 days" is today and the 6 days before, each from midnight: the last point is the day in progress, so it is often lower. "Last 24 hours" goes back from the current time.
- For **Total count**, **Sum** and **Unique users**, a period with no event is 0. For an average, minimum, maximum or percentile it stays empty: there is nothing to compute.
- A user identified with \`identify\` counts as one person, even if seen earlier under an anonymous id.
- The table under the chart exports the values as CSV.
- "Add to dashboard" saves the insight as a widget.`,
    },
    {
      id: 'limits',
      title: 'Pitfalls and limits',
      body: `- The **Total** column of the table adds up the displayed values. For "Unique users", a user active on three days is counted three times. For an average, the sum is meaningless. Read those series on the chart.
- Numeric aggregates ignore events whose property is missing or is not a number (the text \`"12"\` is not counted).
- A series with an empty event name, or a numeric aggregate without a property, is silently ignored.
- The period is capped at 400 days; a longer one is shortened, and a message says so. The "Hour" interval over 90 days produces thousands of points: keep it for short periods.
- Only events still retained are counted. Retention is 395 days by default and is set in [Settings, Project](/settings/project), Data retention section.
- Events dropped by the project's sampling ("Events kept (%)") do not exist: the figures are then lower than reality.`,
    },
  ],
  related: ['entonnoirs', 'tableaux-de-bord', 'evenements-personnalises', 'concepts'],
};

export default guide;
