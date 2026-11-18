import type { Guide } from '../../guide.model';

const fence = '```';

const guide: Guide = {
  slug: 'connecter-un-assistant-ia',
  category: 'install',
  title: 'Connect an AI assistant (MCP)',
  summary: 'Give Claude, Cursor or another MCP client read access to your analytics, without personal data.',
  sections: [
    {
      id: 'activer',
      title: 'Enable the MCP server',
      body: `Each project has its MCP server, at the \`/mcp\` address of your instance. It is off by default. An admin turns it on in [Settings > AI agents (MCP)](/settings/mcp).

Once on, an assistant can answer questions such as "how many sign-ups this week compared to last week?", "where do visitors leave the checkout?" or "which errors appeared with version 2.3?".`,
    },
    {
      id: 'outils',
      title: 'Choose the tools',
      body: `Only the checked tools are offered to the assistant and can be called. By default, every read tool is checked:

- **get_project_overview**: page views, visitors, sessions, bounce, top pages and sources;
- **list_events**: names of the received events;
- **query_trends**, **query_funnel**, **query_retention**, **query_paths**: the same analyses as in the dashboard;
- **list_errors**: grouped errors with their count and versions;
- **list_flags** and **get_experiment_results**: feature flag states and experiment results;
- **install_check**: the installation check, with the fix for each problem.

The **summarize_session** tool is not checked by default: it asks for an AI summary of a session (intent, outcome, friction points, steps to reproduce and phases of the session), and each new summary costs one model call. Generating a summary needs a Claude key: the organization's own key, set in **Organization > AI**, is used first; otherwise the instance credentials (\`ANTHROPIC_API_KEY\` or \`CLAUDE_CODE_OAUTH_TOKEN\`), if set. The summary is built from the events of the session, never from the video: no user identifier, e-mail, typed value or URL parameter is sent to the model or returned to the assistant. A summary already generated is returned as is, unless the assistant asks for \`regenerate\`.

Write tools (**toggle_flag**, **set_flag_rollout**) also need the **Allow writes** switch and a key with the \`write\` scope. They only change development flags: production flags stay reserved to admins, in the dashboard. Every write is recorded in the audit log, under the key.`,
    },
    {
      id: 'cle',
      title: 'Create a dedicated key',
      body: `The assistant authenticates with a private key of the project (\`sk_…\`), sent in the \`Authorization: Bearer\` header. Click **Create a key for the agent**: the key is read-only, or read and write when writes are allowed. The secret is shown once.

Use one key per assistant: to cut its access, revoke it in [Settings > Keys](/settings/keys). Other integrations keep working.`,
    },
    {
      id: 'configurer',
      title: 'Configure the client',
      body: `The page shows the configuration ready to copy, with your instance address and the key you created. For Claude Code:

${fence}bash
claude mcp add --transport http sheeptrack https://YOUR-HOST/mcp --header "Authorization: Bearer sk_…"
${fence}

For Cursor and clients that accept an HTTP address, the \`mcpServers\` JSON block holds \`url\` and \`headers\`. Claude Desktop goes through the \`mcp-remote\` bridge (run with \`npx\`): copy the **Claude Desktop** block into its configuration file.`,
    },
    {
      id: 'confidentialite',
      title: 'What the assistant does not see',
      body: `The server only returns aggregate figures and the project configuration:

- never a person id, e-mail, person property or IP address;
- never replay content;
- no flag targeting rules (they can hold e-mails or id lists);
- errors are listed without their occurrences, so without users or sessions.

Isolation between organizations is the same as for the API: a key only sees its project. Requests are rate-limited per key.`,
    },
  ],
  related: ['installer-avec-un-agent', 'projets-et-cles', 'feature-flags'],
};

export default guide;
