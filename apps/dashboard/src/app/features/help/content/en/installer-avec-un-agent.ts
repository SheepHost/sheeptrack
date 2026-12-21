import type { Guide } from '../../guide.model';

const fence = '```';

const guide: Guide = {
  slug: 'installer-avec-un-agent',
  category: 'install',
  title: 'Install with an AI agent',
  summary: 'Let Claude Code, Cursor or another coding agent install and verify SheepTrack in your project.',
  sections: [
    {
      id: 'le-prompt',
      title: 'Copy the prompt',
      body: `On [Settings > Installation](/settings/install), section **Prompts for AI agents**, click **Copy** on the **Install SheepTrack** card, then paste it into your coding agent opened on the site repository.

The prompt already holds the public key and your instance address. It asks the agent to:

- read the instance integration guide, \`/llms.txt\`;
- detect the stack (HTML, React, Next.js, Angular, Vue, Astro, SvelteKit, Android) and install the SDK with the project's package manager;
- call \`init\` once, in the browser, with the key and host in public environment variables;
- tell you which addresses to allow, then check the installation;
- propose a list of business events, without adding them before you agree;
- show you the diff before any commit.`,
    },
    {
      id: 'llms-txt',
      title: 'The /llms.txt guide',
      body: `Your instance publishes \`/llms.txt\`, a guide written for agents with your address filled in: stack detection table, install commands, environment variable names per framework, the complete SDK API, reserved events and naming conventions.

The agent needs no account: the public key is enough to install. Allowed origins are set in the dashboard; the agent tells you which ones to add.`,
    },
    {
      id: 'diagnostic',
      title: 'The diagnosis',
      body: `To check an installation without a browser, the agent (or you) runs:

${fence}bash
curl "https://YOUR-HOST/i/v1/doctor?key=pk_xxx&origin=https://www.example.com"
${fence}

The answer lists the checks with, for each failure, the fix to apply:

- **key**: the public key exists;
- **origin**: the given origin is allowed (otherwise browsers get 403);
- **consent**: whether a consent banner is published;
- **events**: at least one event has arrived.

The diagnosis reveals nothing beyond what ingestion already answers: neither the origin list nor event times.`,
    },
    {
      id: 'relire',
      title: 'Review what the agent does',
      body: `Review the diff as you would a colleague's:

- \`init\` is called once and only in the browser;
- no \`track\` is added for page views, clicks or errors: they are automatic;
- proposed events follow the \`object_action\` form (\`signup_completed\`) and send no personal data (e-mail, name, typed text);
- elements showing personal data carry \`data-pt-mask\` or \`data-pt-block\` for replay.`,
    },
  ],
  related: ['prise-en-main', 'installer-sdk-web', 'evenements-personnalises'],
};

export default guide;
