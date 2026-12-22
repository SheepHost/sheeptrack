import type { Guide } from '../../guide.model';

const guide: Guide = {
  slug: 'tableaux-de-bord',
  category: 'analytics',
  title: 'Dashboards',
  summary: 'Gather saved analyses on one page, with annotations to date important events.',
  sections: [
    {
      id: 'questions',
      title: 'What it answers',
      body: `A dashboard keeps in view the figures you check often: sign-ups per day, the activation funnel, 7-day retention. Each block is a **widget**, that is a saved analysis with its settings. Results are recomputed every time you open it.

The screen is [Dashboards](/dashboards).`,
    },
    {
      id: 'build',
      title: 'Create a dashboard and add widgets',
      body: `1. Build an analysis in [Trends](/trends), [Funnels](/funnels) or [Retention](/retention). All three can be saved.
2. Click "Add to dashboard".
3. Give a **widget title**, then choose an existing dashboard or "New dashboard..." and type its name.
4. Save. The widget appears at the end of the chosen dashboard.

You can also create an empty dashboard from [Dashboards](/dashboards) ("New dashboard"), then add widgets the same way.

On a dashboard, each widget has buttons to:

- move it up or down the list (↑ ↓);
- display it at full width (⇔);
- rename it (✎);
- delete it (×), after confirmation.

The "Open →" link reopens the analysis in its own screen with its settings, so you can edit it. Click the dashboard name to rename it. "Delete" removes the dashboard and all its widgets, after confirmation.`,
    },
    {
      id: 'period',
      title: 'The period is saved with the widget',
      body: `A widget keeps the analysis settings **as they were when added**, top bar filters included: period, environment, app version.

- Relative periods (24 hours, last 7, 30 or 90 days) stay relative: the widget always shows the latest days up to now.
- "Last hour" and "Custom range" are saved with fixed dates. The widget then always shows the same range.
- Changing the period at the top of a dashboard page does not change the widgets.

To change a widget's period, open it ("Open →"), adjust the analysis, add it again, then delete the old widget.`,
    },
    {
      id: 'annotations',
      title: 'Annotations',
      body: `Annotations mark a date on charts: a release, a campaign, an incident.

1. On a dashboard, click "Annotations".
2. Pick the **Date**, type the note (500 characters at most), save.
3. A marker appears at that date on trend charts, in dashboards and on the Trends page; its note shows on hover.

Annotations belong to the project, not to a dashboard. They are dated to the day (midnight UTC) and can be deleted with ×.`,
    },
    {
      id: 'limits',
      title: 'Pitfalls and limits',
      body: `- A dashboard holds at most 50 widgets.
- From the interface, only trends, funnels and retention can be saved. The tabs of [Paths](/paths) (lifecycle, stickiness, correlation, attribution) cannot be added.
- The chart type (line, area, bars) is saved with a trend. An older widget is displayed as a line: add it again to change its type.
- If the dashboard changed since it was displayed (a colleague, another tab), your change is refused and the page is updated: make it again.
- A compact widget summarises the analysis: a funnel shows its bars (with a breakdown, the conversion of each group), retention its average curve, a correlation its first 6 rows. Open the analysis for the detail.
- If a widget fails (parameters that became invalid), it shows its error without preventing the others from displaying.
- Results are computed on opening: a dashboard full of widgets over long periods opens slowly.`,
    },
  ],
  related: ['tendances-et-evenements', 'entonnoirs', 'retention', 'partage-securise'],
};

export default guide;
