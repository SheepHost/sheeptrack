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
      id: 'abonnement',
      title: 'Change plan (subscription)',
      body: `When the instance offers online billing, the **Plan** tab of [Organization](/organization) shows a **Subscription** card under the limits, with the plans on sale:

- **Free**: 1 project, the free quotas, no premium module.
- **Starter**: 5 projects, larger quotas than the free plan, no premium module. One fixed price per month, no seats. It only appears when the instance sells it.
- **Premium**: unlimited projects, AI summaries of sessions (with a monthly limit set by the instance operator), live view of visits, extended replay and S3 export, with larger quotas. One fixed price per month.
- **Enterprise**: everything in Premium, plus SSO and the advanced audit log, with the largest quotas. The price is **per seat** per month.

Each card shows the price, the quotas, the included modules and one button.

- **This month's usage**: one bar per quota (events, replay sessions, replay storage) and one for the projects, against the limits. The bar of a quota turns orange from 80% and red at 100%. With no limit, no bar is drawn.
- **Currency**: pick one of the currencies the instance offers. A plan with no price in the chosen currency is flagged and its button is disabled. Once the subscription has started, the currency no longer changes.
- **Seats** (Enterprise plan): a seat is a member of the organization. You need **at least 3**, and never fewer than the number of members. The monthly total follows the number of seats. When every paid seat is taken (members and pending invitations), a new invitation is refused with "All Enterprise seats are in use": add seats here, then invite again.
- **Choose Starter**, **Choose Premium** or **Choose Enterprise** opens Stripe's secure payment page; back in the dashboard, the subscription applies within seconds.
- **Moving to a higher plan** (Starter to Premium, Premium to Enterprise) or **adding seats**: billed pro rata right away, without going through the payment page again, and applied as soon as the payment goes through. If the payment fails, nothing changes.
- **Moving to a lower plan** (Enterprise to Premium, Premium to Starter) or **removing seats**: applied at the end of the period already paid, with no refund. You keep the current plan until then, and the card says so. Until that date, **Keep** followed by the plan name takes the change back, at no charge.
- **Too many projects**: if you have more projects than the new plan includes, none is deleted or stopped. They all keep collecting; you cannot create new ones until you are back under the limit.
- **Cancelling** is done in the Stripe portal (**Manage subscription and invoices**, which also holds payment methods and invoices). The plan stays active until the end of the paid period, then the organization returns to the free plan. Until that date, **Resume the subscription** takes the cancellation back.
- **Status**: Active, Trial, Payment overdue (the plan stays active while Stripe retries), Cancelled.

A module outside your plan is not hidden: the screen that needs it (audit log) shows a **Premium module** card with a link to this tab.

Only the organization **owner** subscribes or manages the subscription; other members see the plan and the status. On a self-hosted instance without billing, the card says billing is not enabled, and plans are assigned by the operator.`,
    },
    {
      id: 'limites',
      title: 'When a limit is reached',
      body: `Monthly quotas reset when the UTC month changes.

**Warnings**: when a quota (events, replay sessions, replay storage) reaches 80%, then 100%, the owners and admins of the organization get an e-mail, once per month and per quota, in the language they chose in the dashboard. A banner at the top of every page shows the same state to all members until the quota changes; it can be hidden.

- **Events**: once the limit is reached, event submissions get a 429 error (retry in one hour). Those events are not stored.
- **Replay sessions and storage**: the check happens at the first chunk of each session. A session already started continues; new ones are refused until next month.
- **Project replay quota**: besides the plan, each project can limit its replay sessions per month in [Settings, Project](/settings/project) (Data retention section). Empty means "Unlimited".
- **Projects**: creating a project beyond the plan's limit (1 on Free, 5 on Starter) is refused. Existing projects are never stopped for that reason.
- **Ingestion rate**: above the allowed rate, requests get a 429 error with a wait before the next try. A public key is also limited to 100 requests per second.

**Credits**: on Premium and Enterprise, the owner can switch on "use credits beyond the quotas" in [Organization, Plan](/organization?tab=plan). Collection then goes on past a quota while the credit balance is above zero, and that usage is paid in points (bought in packs by card; points never expire). The Plan page shows the balance, the rates, this month's extra usage and the history.

SDKs retry with a growing delay after a 429, and never on other 4xx errors.

An organization that the operator has **suspended** no longer accepts any submission (403 error).`,
    },
  ],
  related: ['projets-et-cles', 'replays', 'rgpd-et-retention', 'equipe-et-roles'],
};

export default guide;
