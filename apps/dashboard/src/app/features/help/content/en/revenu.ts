import type { Guide } from '../../guide.model';

const guide: Guide = {
  slug: 'revenu',
  category: 'analytics',
  title: 'Revenue',
  summary: 'See how much your traffic sources, campaigns, funnels and A/B tests bring in.',
  sections: [
    {
      id: 'questions',
      title: 'What it answers',
      body: `Once revenue is set up, SheepTrack shows buyers and amounts next to the visits:

- in the [overview](/overview), per source and per campaign;
- in [funnels](/funnels), for the people who reached the last step, and for each group of a breakdown;
- in the Attribution tab of [Paths](/paths), on first and last touch;
- in [experiments](/experiments), with the **Revenue** goal.`,
    },
    {
      id: 'configurer',
      title: 'Set it up',
      body: `You need to be an owner or an administrator. Open [Settings, Project](/settings/project), section **Revenue**. If your project already receives an event that looks like a purchase (\`purchase\`, \`order_completed\`, \`checkout_completed\`...), the overview and the funnels offer it too.

1. **Which event is a purchase?** Click one of the events received, or type its name.
2. **Where is the amount?** Pick one of the numbers sent with that event.
3. **In which currency?** Pick a currency if you always sell in the same one, or the piece of the event that holds it.

The total of the last 30 days shows before you save. Compare it with the one in your shop: if it is a hundred times too large, the amount is probably sent in cents.`,
    },
    {
      id: 'envoyer',
      title: 'When no amount is offered',
      body: `The purchase has to be sent with its amount. To pass on to whoever runs your site:

\`\`\`
track('purchase', { amount: 19.9, currency: 'EUR' });
\`\`\`

The amount can be a number, or a text that is only a number, with a point (\`"19.90"\`). The currency is its three-letter code. For a refund, send the same event with a negative amount. See [Custom events](/help/evenements-personnalises).`,
    },
    {
      id: 'lire',
      title: 'Read the figures',
      body: `- **Buyers**: people with at least one purchase. A refund alone does not make a buyer.
- **Revenue**: sum of the amounts, refunds deducted. Each currency has its own line: they are never added together or converted.
- **Overview**: the purchase counts for the last visit that came from a source, up to 30 days before it. A source without a visit in the period can therefore show buyers.
- **Funnels**: purchases made between the person's first step and the end of the conversion window. Only people who reached the last step count.`,
    },
    {
      id: 'limits',
      title: 'Pitfalls and limits',
      body: `- An amount that is missing, written with a comma (\`"19,90"\`) or followed by its currency (\`"19.90 €"\`) is ignored. The preview says how many events are in that case.
- A purchase whose currency is not a known code shows on an "unknown currency" line.
- Sales to visitors who refuse audience measurement are not received: the total is lower than in your accounts.
- If you keep only a share of the events (sampling), revenue covers that share only.
- Changing the setting recomputes every screen, past periods included. An experiment keeps the one it had when it was created.`,
    },
  ],
  related: ['entonnoirs', 'parcours', 'experiences', 'evenements-personnalises'],
};

export default guide;
