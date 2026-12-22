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
      title: 'The period is the one at the top of the page',
      body: `Every widget of a dashboard is computed with the filters of the top bar: period, environment, app version. Change the period, and every widget changes.

- The rest of the analysis (events, steps, property filters) comes from the settings saved with the widget.
- The period chosen when the widget was added is therefore not the one shown on the dashboard.`,
    },
    {
      id: 'annotations',
      title: 'Annotations',
      body: `Annotations mark a date on charts: a release, a campaign, an incident.

1. On a dashboard, click "Annotations".
2. Pick the **Date**, type the note (500 characters at most), save.
3. A marker appears at that date on trend charts, in dashboards and on the Trends page; its note shows on hover.

Annotations belong to the project, not to a dashboard. They are dated to the day (midnight in the project's time zone) and can be deleted with ×.`,
    },
    {
      id: 'reports',
      title: 'Sending by e-mail',
      body: `A dashboard can be e-mailed every week or every month (E-mail reports module).

1. On a dashboard, click "Schedule by e-mail".
2. Pick the frequency, the day, the hour and the time zone.
3. Tick the members who get it. Each one reads it in their own language, with the rights of their role.
4. Save. "Send me a test now" sends it now, to you only.

**People outside the organization** (administrators only): type an address and click "Add", 10 addresses at most per schedule and 50 per organization.

- The person first gets an e-mail that says who invites them and for which dashboard, with no data. They get the report only after clicking "Yes, send me this report". The link is valid for 7 days.
- Their report keeps only trends, funnels, retention, lifecycle, stickiness and the web traffic figures, with no breakdown, property filter or cohort. Paths, correlations, attribution and lists of pages or sources are left out: a page address or a value can hold an id or an e-mail. The report holds no link to SheepTrack.
- The list of schedules shows the state of each address: waiting, link expired, confirmed, unsubscribed. "Send the e-mail again" works once an hour, and 3 times a week at most for the same address.
- Someone who unsubscribed gets nothing more. To come back, they must be invited again and confirm.
- Deleting the schedule, the dashboard or the organization erases these addresses. An administrator who becomes a member or leaves the organization takes the addresses they added with them.

A dashboard with no widget sends nothing: the form and the list say so.`,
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
