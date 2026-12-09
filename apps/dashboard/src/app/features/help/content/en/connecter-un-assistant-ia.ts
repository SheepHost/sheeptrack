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
- **list_errors**: grouped errors with their count and versions (25 by default, 100 at most);
- **list_flags** and **get_experiment_results**: feature flag states and experiment results;
- **list_cohorts**, **list_dashboards**, **list_annotations**: cohort name and size (no rules, no members), dashboard widget titles (not their queries) and the dated notes pinned on the charts;
- **install_check**: the installation check, with the fix for each problem.

Projects that still had the original default list received the three cohort, dashboard and note tools and the three result tools below; a list an admin changed is left as it was, so tick them in [Settings > AI agents (MCP)](/settings/mcp) if they are missing.

Three more tools are checked by default: **get_dashboard_results** (the results of the widgets of a dashboard, with page paths masked; a widget that splits by a property is only answered for browser, country, system and platform, and the correlation and attribution widgets are not available), **list_heatmap_pages** and **get_heatmap** (click and scroll counts of a page, no element and no visitor). Untick them in the same page if you do not want an agent to run these analyses.

The **summarize_session** tool is not checked by default: it asks for an AI summary of a session (intent, outcome, friction points, steps to reproduce and phases of the session), and each new summary costs one model call. Generating a summary needs a Claude key: the organization's own key, set in **Organization > AI**, is used first; otherwise the instance credentials (\`ANTHROPIC_API_KEY\` or \`CLAUDE_CODE_OAUTH_TOKEN\`), if set. The summary is built from the events of the session, never from the video: no user identifier, e-mail, typed value or URL parameter is sent to the model or returned to the assistant. A summary already generated is returned as is, unless the assistant asks for \`regenerate\`.

Write tools also need the **Allow writes** switch and a key with the \`write\` scope (or the write scope of one area, such as \`flags:write\`):

- **toggle_flag** and **set_flag_rollout** only change development flags: production flags stay reserved to admins, in the dashboard. **toggle_flag** needs the state to reach (\`active\` true or false) rather than inverting the flag, so an assistant that retries a call after a timeout does not undo its own action;
- **set_issue_status** resolves, ignores or reopens an error;
- **create_annotation** pins a dated note on the charts, visible to the whole team.

Every write is recorded in the audit log, under the key.`,
    },
    {
      id: 'cle',
      title: 'Create a dedicated key',
      body: `The assistant authenticates with a private key of the project (\`sk_…\`), sent in the \`Authorization: Bearer\` header. Click **Create a key for the agent**: the key is read-only, or read and write when writes are allowed. The secret is shown once.

A key can be limited to one area: with \`flags:read\`, the assistant only sees the flag tools. See the [Use the API](/help/utiliser-l-api) guide for the list of scopes.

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
      id: 'ressources',
      title: 'Resources and prompts',
      body: `Besides tools, the server offers two resources and three prompts, which MCP clients show in their menus:

- the **sheeptrack://guide** resource tells the assistant what the data holds, what is never returned and which tools its key can call;
- the **sheeptrack://events** resource lists the event names of the last 7 days (same data as \`list_events\`: it needs that tool ticked and the \`read\` or \`analytics:read\` scope);
- the **weekly_digest** (week summary), **investigate_errors** (rank the open errors) and **review_funnel** (analyse a funnel) prompts are only offered when the tools they use are ticked.`,
    },
    {
      id: 'confidentialite',
      title: 'What the assistant does not see',
      body: `The server only returns aggregate figures and the project configuration:

- never a person id, e-mail, person property or IP address;
- never replay content;
- no flag targeting rules (they can hold e-mails or id lists);
- errors are listed without their occurrences, so without users or sessions;
- page paths are masked: only common route words are kept (\`/pricing\`, \`/products/:param\`), and any other segment, such as a username or a token in a URL, becomes \`:param\`. This applies to the assistant only: the dashboard and the API show paths as measured.

Free text your team typed (names of cohorts, dashboards and flags, annotations) is returned as written, after removing e-mails, UUIDs, long hexadecimal strings, tokens, long numbers and IP addresses. Other identifiers (such as CUST-48217 or user_123456) are not removed. Neither identifiers nor person names are recognised: avoid putting them in these texts. Event names are returned exactly as the application sent them, unfiltered, because the other tools use them as keys: they describe an action (\`signup_completed\`), never a person.

Lists that can be cut (errors, flags, annotations) answer with \`items\` and a \`truncated\` flag, plus a \`nextCursor\` for errors and flags: the assistant knows when items are missing and can ask for the next page.

Isolation between organizations is the same as for the API: a key only sees its project. Requests are rate-limited per key.`,
    },
  ],
  related: ['installer-avec-un-agent', 'projets-et-cles', 'feature-flags'],
};

export default guide;
