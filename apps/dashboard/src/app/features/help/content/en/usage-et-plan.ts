import type { Guide } from '../../guide.model';

const guide: Guide = {
  slug: 'usage-et-plan',
  category: 'admin',
  title: 'Usage, quotas and plan',
  summary: 'Follow the organization\'s monthly consumption, understand the plan limits and what happens when a quota is reached.',
  sections: [
    {
      id: 'usage',
      title: 'Read this month\'s usage',
      body: `Open [Organization](/organization), **Usage** tab. Every role can see it.

The page shows the **period** (the calendar month, in UTC, for example \`2026-11\`) and one card per counter:

- **Events**: events accepted since the start of the month.
- **Replay sessions**: sessions that sent at least one chunk this month.
- **Replay storage**: size of the chunks received, in GB.
- **Flag evaluations**: evaluations done by the server, that is the \`POST /i/v1/flags\` calls (each call counts as many as the active flags evaluated). This counter has no limit.
- **Projects**: number of projects in the organization.

Each card shows "Limit: n" or "No limit". The "Share of plan limits used" chart shows, for the counters that have a limit, the percentage reached.

Counters are aggregated in memory and saved every 10 seconds: they can lag by a few seconds. A control task compares the counters to the stored data every night.`,
    },
    {
      id: 'serie',
      title: 'The daily series',
      body: `Below the cards, **Daily usage** plots a counter of your choice (**Counter shown**) for each day of the month, from the 1st to today, in UTC days.

- Days with no activity are 0.
- The series is recomputed every time you open it, from the stored data.
- **Flag evaluations** is always 0 in the series: this counter only exists per month.

Example: the chart shows a peak on the 12th at 14,000 events. Open [Events](/events) on that day to see which event explains it.`,
    },
    {
      id: 'plan',
      title: 'Plans and limits',
      body: `The **Plan** tab shows the name of the organization's plan, or "Default limits" if it has none, with these limits:

- **Projects**
- **Events per month**
- **Replay sessions per month**
- **Replay storage per month** (in bytes)
- **Ingestion rate** (requests per second for the whole organization)

A limit missing from the plan means **no limit**. With no plan, only the ingestion rate is limited, at 1000 requests per second.

Without online billing, plans are created and assigned by the **instance operator**, meaning the addresses listed in \`OPERATOR_EMAILS\`. Organization owners do not change their own limits: "Changes are made by the instance operator." A plan change takes effect in about 30 seconds, with no restart.

A plan can also switch features on or off. For example, without the SSO feature, organization SSO is refused (see the guide "Organization SSO").`,
    },
    {
      id: 'subscription',
      title: 'Change plan (subscription)',
      body: `When the instance offers online billing, the **Plan** tab of [Organization](/organization) shows a **Subscription** card under the limits. The **first project is free**: you only pay for the extra projects and the modules you need.

- **This month's usage**: three bars (events, replay sessions, replay storage) against the limits. A bar turns orange from 80% and red at 100%. With no limit, no bar is drawn.
- **Currency**: pick one of the currencies the instance offers. A currency with no price for a project or a module is flagged, and you cannot subscribe with it. Once the subscription has started, the currency no longer changes.
- **Paid projects**: the number of projects beyond the first (0 to 100), with "−" and "+" or by typing the number.
- **Premium modules**: one switch per module (replay AI summaries, extended replay, S3 export, SSO, advanced audit log), with its monthly price.
- **Monthly total**: recomputed on every change, in the chosen currency.
- **Subscribe** opens Stripe's secure payment page; back in the dashboard, the subscription applies within seconds. Once subscribed, the button becomes **Change subscription** and applies the new total without going through the payment page again.
- **Manage subscription and invoices**: payment method, invoices or cancellation, in the Stripe portal.
- **Status**: Active, Trial, Payment overdue (the subscription stays active while Stripe retries), Cancelled.
- When a subscription ends, the organization returns to the free offer.

A module you have not bought is not hidden: the screen that needs it (AI summaries, audit log) shows a **Premium module** card with a link to this tab.

Only the organization **owner** subscribes or manages the subscription; other members see the status and the selection. On a self-hosted instance without billing, the card says billing is not enabled, and plans are assigned by the operator.`,
    },
    {
      id: 'limites',
      title: 'When a limit is reached',
      body: `Monthly quotas reset when the UTC month changes.

- **Events**: once the limit is reached, event submissions get a 429 error (retry in one hour). Those events are not stored.
- **Replay sessions and storage**: the check happens at the first chunk of each session. A session already started continues; new ones are refused until next month.
- **Project replay quota**: besides the plan, each project can limit its replay sessions per month in [Settings, Project](/settings/project) (Data retention section). Empty means "Unlimited".
- **Projects**: creating a project beyond the limit is refused.
- **Ingestion rate**: above the allowed rate, requests get a 429 error with a wait before the next try. A public key is also limited to 100 requests per second.

SDKs retry with a growing delay after a 429, and never on other 4xx errors.

An organization that the operator has **suspended** no longer accepts any submission (403 error).`,
    },
  ],
  related: ['projets-et-cles', 'replays', 'rgpd-et-retention', 'equipe-et-roles'],
};

export default guide;
