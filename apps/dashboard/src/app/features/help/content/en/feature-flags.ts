import type { Guide } from '../../guide.model';

const guide: Guide = {
  slug: 'feature-flags',
  category: 'flags',
  title: 'Feature flags',
  summary: 'Turn a feature on for part of your users with rules, a percentage, variants, a schedule and a rollback.',
  sections: [
    {
      id: 'creer',
      title: 'Create a flag and read it in code',
      body: `Open [Feature flags](/flags), then **New flag**.

- **Key**: 1 to 100 characters, letters, digits and \`_ . : -\`. Your code uses it, and it cannot change afterwards.
- **Environment**: \`prod\` or \`dev\`. The same key can exist in both, with separate settings.
- A new flag is **off** with a rollout of 100%. While it is off, it evaluates to false for everyone.

The SDK reads the environment it was initialised with: the \`environment\` option, or \`data-env="dev"\` on the script tag. With neither, it is the project's **Default environment** ([Settings, Project](/settings/project)), \`prod\` unless you changed it.

In code (script tag):

\`\`\`
if (SheepTrack.flags.isEnabled('new-checkout')) { /* ... */ }
const variant = SheepTrack.flags.getVariant('button-color');
const payload = SheepTrack.flags.getPayload('button-color');
\`\`\`

With the npm package, import \`flags\` from \`@sheeptrack/web\`.

**Who can change what**

- Read flags: every role, viewers included.
- Change a **dev** flag: member, admin, owner.
- Change a **prod** flag: admin or owner only. Others see "Production flags can only be changed by owners and administrators".
- The role that counts is your role on the project. A role set in [Organization, Members](/organization) replaces the organization role.
- A private API key acts as a member at most: it cannot change production.

In prod, turning a flag on or off asks for confirmation, and saving asks you to retype the flag key. The change reaches visitors within about 30 seconds (see the last section).`,
    },
    {
      id: 'regles',
      title: 'Targeting rules',
      body: `A rule is a **group** of conditions. All conditions of a group must match (AND). Groups are tried in order and the **first matching group decides** (groups are OR-ed). With no group, everyone is eligible.

A condition tests a property of the user or the event, such as \`$platform\`, \`app_version\` or \`country\`. Operators:

- **equals**, **not equal to**
- **is one of**, **is none of**: comma-separated list (\`a, b, c\`)
- **contains**, **does not contain**: case-insensitive
- **matches regex**
- **greater than**, **greater or equal**, **less than**, **less or equal**: numeric comparison
- **version at least**, **version below**: version comparison, for example \`app_version\` at least \`2.4.0\`
- **is set**, **is not set**

If the property is missing, every condition is false except "is not set".

Limits when saving: 20 groups per flag, 50 conditions per group. A regex is refused if it is longer than 200 characters, invalid, or contains a backreference or a nested repeat such as \`(a+)+\`. A property longer than 1024 characters never matches a regex.

**Cohorts.** Click **Add cohort condition** to target the members of a [cohort](/cohorts) (operators "is one of" and "is none of"). A flag that uses a cohort is evaluated on the server (see the last section).

**Check it.** In **Who is included?**, enter a user id and properties as JSON, then **Evaluate**. The result is "Included" or "Excluded". The preview evaluates the saved version: save before testing.`,
    },
    {
      id: 'pourcentage',
      title: 'Percentage rollout and variants',
      body: `The **Rollout** field is the share of users who get the flag. The draw is **stable**: it depends on the flag key and the user id, so the same person always gets the same result. Going from 10% to 25% adds users without removing those who already had it.

Each group can have its own **Group rollout %**. Left empty ("Inherit"), it uses the flag's percentage.

The draw uses the current id. Before \`identify\` it is the anonymous id; after, it is yours. The same person can therefore change result at that moment. See the guide on identifying users.

**Variants.** Leave the list empty for a boolean flag. Otherwise add variants (20 at most), each with a unique key and a weight; weights must sum to 100. **Split evenly** fills the weights for you. A group can **force a variant** for its users.

**Payloads.** A payload is JSON attached to a variant (100 KB at most in total). For a boolean flag, use the key \`true\`. Your code reads it with \`getPayload\`.

Example: variants \`control\` 50 and \`round\` 50, rollout 100%. Half of the users see \`control\`, the other half \`round\`. To measure the effect, create an experiment next (guide "Experiments (A/B tests)").`,
    },
    {
      id: 'planification',
      title: 'Dependency and schedule',
      body: `**Depends on (must be active).** Pick another flag of the same environment. The flag is served as active only while the parent flag is, and the parent can itself depend on another one. A cycle is refused. If the parent is off or cannot be found, the dependent flag is off. The list shows "blocked by dependency".

**Schedule.** Fill **Turn on at** and/or **Turn off at**.

- The server checks the dates every minute, so a date in the past is applied within the next minute.
- An applied date is cleared. If both dates are due at the same time, the later one wins.
- The two dates must differ.
- The change is recorded in the history, with the author "schedule".

Example: turn on on 1 December at 08:00 and turn off on 8 December at 08:00 for a time-limited campaign.`,
    },
    {
      id: 'historique',
      title: 'History and rollback',
      body: `Every save creates a version (v1, v2...). The **History** tab lists the last 200, with the date, the author (the start of their id) and the before/after difference field by field. Automatic changes from the schedule and from a stopped experiment appear there too.

**Roll back to this version** puts the flag back in the state it had after that version. It is saved as a **new version**: nothing is erased. Schedule dates already in the past are not restored.

If two people edit the same flag at once, the second one gets "The flag was changed elsewhere". Reload the page and redo your change.

Creations, edits, toggles, rollbacks and deletions also appear in the audit log of the [organization](/organization). **Delete flag** is permanent; SDKs fall back to their default value (false).`,
    },
    {
      id: 'evaluation',
      title: 'Evaluation in the SDK or on the server',
      body: `**By default, the SDK evaluates in the browser.** It downloads the flag definitions, evaluates them locally and refreshes them every 30 seconds (option \`flagsPollMs\`), only while the tab is visible. A change is therefore visible about 30 seconds after you save at the latest.

**"server_only" flags.** If a rule uses a cohort, a list of ids (property \`distinct_id\`) or an e-mail address (property \`email\`), the flag becomes \`server_only\` automatically. The editor shows a badge: "Evaluated on the server only". Its rules are **never sent to the browser**, so lists of people are not exposed. The SDK asks the server for the result (\`POST /i/v1/flags\`), sending the id and the properties. This call only happens if the SDK is allowed to send data (see the guide "Consent and banner").

Your own server can also call \`POST /i/v1/flags\` with the project's public key, a \`distinct_id\`, an \`environment\` and \`properties\`. It gets the result of every active flag of the project. These calls count toward "Flag evaluations" in the organization usage.

On the first evaluation of a flag, the SDK sends the \`$feature_flag_called\` event. Experiments rely on it.

**With exempt measurement**, while the visitor has not accepted audience measurement, the SDK does not fetch flags: each flag returns its default and no exposure is counted. They are evaluated as soon as the visitor accepts.`,
    },
  ],
  related: ['experiences', 'cohortes', 'equipe-et-roles', 'consentement'],
};

export default guide;
