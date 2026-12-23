import type { Guide } from '../../guide.model';

const guide: Guide = {
  slug: 'experiences',
  category: 'flags',
  title: 'Experiments (A/B tests)',
  summary: 'Compare the variants of a flag against a measurable goal, read the results and ship the winner.',
  sections: [
    {
      id: 'principe',
      title: 'How it works',
      body: `An experiment is built on a **multivariate flag**: a flag with at least two variants (see the guide "Feature flags"). The flag splits users between the variants; the experiment counts how many of them reach a **goal**.

- **Exposure**: the first time a user evaluates the flag, the SDK sends the \`$feature_flag_called\` event. That user is placed in the variant they saw. A user who saw several variants during the experiment is left out of every variant.
- **Conversion**: the user triggers the goal after their exposure.
- Only events from the flag's environment count: an experiment on a \`prod\` flag ignores what comes from \`dev\`. Use a flag key reserved for the experiment.
- A visitor who refuses audience measurement does not send these events and is not counted. See the guide "Consent and banner".`,
    },
    {
      id: 'creer',
      title: 'Create and start an experiment',
      body: `Open [Experiments](/experiments), then **New experiment**.

- 1. **Name** of the experiment.
- 2. **Flag with two or more versions**: the list only shows flags with at least two variants (see below for an on/off flag). The "Split" line reminds you of the weights set in the flag; you change them in the flag, not here.
- 3. **Goal**:
- **Event**: the name of an event, for example \`purchase\`.
- **Funnel**: 2 to 10 steps, one event per line. A user converts by going through the steps in order after their exposure.
- **Revenue**: what each exposed user brings in on average. [Revenue](/help/revenu) has to be set up first. If you sell in several currencies, pick the one to compare: purchases in another one are left out.
- 4. **Duration (days)**: 1 to 365, 14 by default. It is a guide: the experiment does not stop by itself, the page shows "N days left".
- 5. **Minimum detectable effect %**: the smallest relative difference you care about, from 0.1 to 1000, 10 by default. It is used to compute the minimum sample.
- 6. **Hypothesis**: free text, to keep the reason for the test.

**Do you have enough visitors?** Once the flag and the goal are chosen, the dialog says how many people each version needs and how many days that takes at your current traffic. It is based on the last 30 days in the flag's environment. It warns you when the duration you chose is too short. If nobody has reached the goal yet, you can type the rate you expect. Treat it as a rough figure: a flag that targets only some visitors may take longer.

The experiment is created as a **Draft**. **Start** moves it to **Running** and sets the start date: only exposures from that moment count. Any member role or higher can create and start an experiment. The **Delete** button removes a draft or a stopped experiment, with its results; a running one must be stopped first.

Example: the flag \`buy-button\` has two variants, \`control\` and \`green\`. The goal is the \`purchase\` event, the duration 14 days, the minimum effect 10%.`,
    },
    {
      id: 'flag-simple',
      title: 'Test an on/off flag',
      body: `A flag that is only on or off cannot be compared as it is. When someone does not see the new thing, the SDK records the same whether the random draw, the targeting or a switched-off flag decided it. People left out by the targeting would wrongly count in the control group.

In **New experiment**, open **A flag is missing from the list?**, choose the flag and click **Create the two-version flag**. The copy is named \`flag-name-ab\`:

- everyone targeted enters the test;
- the rollout percentage of the old flag becomes the share of the new version (50/50 if it was 0 or 100);
- the targeting conditions are kept, excluded groups (0%) stay excluded, other per-group percentages are removed;
- the original flag does not change.

One change remains in the code: replace the reading of the old flag with \`getVariant('flag-name-ab') === 'variant'\` (same name on web and Android). Copying a production flag is reserved for owners and administrators.`,
    },
    {
      id: 'resultats',
      title: 'Read the results',
      body: `Open the experiment and use **Refresh** to recompute while it runs.

- **Exposed users** and **Conversions**: totals over all variants.
- **Minimum sample per variant**: the number of users needed to detect the chosen minimum effect, with a 5% threshold (shared between the variants, see below) and 80% power. The bar shows the progress of the smallest variant. Until it is full, the card says how many people are still needed and about how many more days: the numbers are too fragile to decide.
- **Verdict**: "X is ahead" when the best variant is significant against the control, or its probability of being the best is above 95%. Every variant also needs enough conversions. Otherwise "Undecided so far". **Chi-square** gives the overall p value across all variants.

The table has one row per variant:

- **Conversion**: conversions divided by exposed users.
- **Relative lift**: conversion difference with the **control**, as a share of the control rate.
- **95% interval (difference)**: range of the absolute difference with the control. If it contains 0, nothing is proven.
- **p** and **Significant**: two-proportion comparison test, 5% threshold. "yes" means p is below 0.05, with enough conversions for the test to be reliable.
- With **several variants against the control**, the threshold is shared between them: for two variants, p must be below 0.025 and the column becomes "97.5% interval". A line under the table says so.
- **P(best)**: estimated probability that this variant has the best true rate (Bayesian approach).

The **control** is the variant named \`control\` if there is one, otherwise the first variant of the flag.

A warning shows when **the observed split does not follow the flag weights**: assignment or tracking has a problem, so do not trust the results until it is fixed.

With a **Revenue** goal, the table compares the **revenue per person**: the purchases made after the exposure, refunds deducted, divided by the number of exposed users. People who buy nothing count as zero. The test is Welch's t-test, suited to amounts that vary a lot. There is no verdict below 30 buyers per variant, and the minimum sample is often much larger than for a conversion.

Two simple rules: wait for the minimum sample before concluding, and do not trust an isolated "Significant" on a few dozen users.`,
    },
    {
      id: 'terminer',
      title: 'Stop and ship the winner',
      body: `**Stop** is reserved for owners and administrators, because it can change a production flag.

- 1. Click **Stop**.
- 2. Pick a **Winning variant**, or leave it empty to leave the flag untouched.
- 3. Confirm. For a production flag with a winner, retype the flag key.

The results are then **frozen** at that moment. If they cannot be computed right away, the experiment stops anyway and **Retry** computes them later, on the data up to the stop. A stopped experiment cannot be restarted; create a new one if needed.

If you picked a winner, the flag is updated: active, rollout 100%, weight 100 on the winner and 0 on the others. The conditions of its targeting rules stay, but group percentages and forced variants are removed so the winner reaches everyone; a group at 0% stays excluded. The change is a new version in the flag history, so you can roll it back (see the guide "Feature flags"). You can remove the flag from your code once the winner is stable.`,
    },
  ],
  related: ['feature-flags', 'entonnoirs', 'evenements-personnalises', 'consentement'],
};

export default guide;
