import type { Guide } from '../../guide.model';

const guide: Guide = {
  slug: 'entonnoirs',
  category: 'analytics',
  title: 'Funnels',
  summary: 'Measure how many users get through each step of a journey and where they drop off.',
  sections: [
    {
      id: 'questions',
      title: 'What it answers',
      body: `A funnel follows users through a sequence of events. It answers:

- What share of visitors goes all the way (sign-up, purchase)?
- Which step loses the most people?
- How long does conversion take?
- Who dropped off, and what happened in their session?

The screen is [Funnels](/funnels).`,
    },
    {
      id: 'build',
      title: 'Build a funnel',
      body: `Example: sign-up → first project → first event.

1. Open [Funnels](/funnels). Type \`signup\` in step 1 and \`project_created\` in step 2. Suggested event names come from your project.
2. "Add step" for the third: \`first_event_sent\`. A funnel has 2 to 10 steps. The ↑ ↓ arrows reorder, × removes.
3. "Filters" on a step keeps only matching events, for example \`plan\` is \`pro\`. A **Page view** step (\`$pageview\`, step 1 by default) also has a URL field: \`/pricing\` keeps only pages whose address contains \`/pricing\`.
4. Tick **Optional** on a middle step that some users may skip. The first and last steps cannot be optional. In strict order, an optional step counts only when the user did it in order: after the previous step and before the next required step. Done only after the next required step, it is skipped, and the user still goes on. Several optional steps in a row must also happen in their own order: with steps a, b, c, d (b and c optional) and events a, c, b, d, b counts and c is skipped.
5. Unfold **Options** (its summary shows the current settings) and set the **Conversion window** (minutes, hours or days). It is 14 days by default, 90 days at most. In strict order it starts at the user's first step 1 event in the period: a later attempt does not restart it. With a one-hour window, someone who views a product on Monday, then comes back and buys within ten minutes on Tuesday is not converted.
6. Pick the **Step order**:
   - **Strict**: steps must happen in the given order. Other events may happen in between.
   - **Any order**: all steps must happen within the window, in any order.
7. In the same options: "Breakdown by property" (for example \`country\`, suggested from the properties seen in the project) compares groups, and "Compare with previous period" adds a marker on each bar. Both periods get the same time to convert: if the period on screen ended two days ago, the previous one also stops two days after its end.

The result updates on every change. Each user is counted once, from their first step 1 event in the period.`,
    },
    {
      id: 'read',
      title: 'Read the result',
      body: `- **Entered**: users who did step 1. **Converted**: those who did the last step. **Conversion**: the ratio of the two. **Median time to convert**: median duration between the first and the last step.
- Each bar shows the number of users at the step and their share of step 1. The hatched area is what was lost since the previous step. Under the bar: the loss as a count and a percentage, then the median time since step 1.
- With a breakdown, a selector picks the displayed group and a table compares groups (5 values at most, \`(none)\` for events without the property).
- **Revenue** and **Buyers** show when the project says which event is a purchase: see [Revenue](/help/revenu).
- **Click a step (from step 2) to list the users lost before it**: identifier, last event and an "Open replay" link to their last session. This is the fastest way to understand a drop-off. A replay exists only if the session was recorded: see Replays.
- Above that list, **Problems they met** tells how many of these users had an error, a failed request or rage clicks in the session where they stopped, with the three most frequent errors and requests. Click an error to open it. A problem in the session is not always the reason they left: watch one or two replays to check. Errors marked as ignored are not counted. Above 2,000 drops, the figures cover the 2,000 most recent.
- The dropped-users table loads 100 rows at a time ("Load more").`,
    },
    {
      id: 'limits',
      title: 'Pitfalls and limits',
      body: `- Step 1 must fall inside the **period** chosen at the top of the page. The next steps may happen after the end of the period, as long as they fit in the conversion window. A user whose step 1 happened before the period is counted at their first event inside the period.
- Identity is unified: an anonymous visitor who later identifies is a single person.
- The conversion window is a duration from step 1, not a duration between two steps.
- You cannot list users lost at an optional step.
- "Strict" does not mean "consecutive": only the following steps are constrained.
- A step without a name is ignored. With fewer than two named steps nothing is computed.
- "Add to dashboard" saves the funnel, period included: see Dashboards.`,
    },
  ],
  related: ['tendances-et-evenements', 'replays', 'retention', 'tableaux-de-bord'],
};

export default guide;
