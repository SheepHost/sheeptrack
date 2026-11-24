import type { Guide } from '../../guide.model';

const fence = '```';

const guide: Guide = {
  slug: 'utiliser-l-api',
  category: 'install',
  title: 'Use the API',
  summary: 'Call SheepTrack from a script or a server with a private key: authentication, scopes by area, rate limits, pagination and the OpenAPI specification.',
  sections: [
    {
      id: 'authentification',
      title: 'Authenticate',
      body: `The API lives at \`/api/v1\` on your instance. Every call carries a private project key (\`sk_…\`, created in [Settings > Keys](/settings/keys)) in the \`Authorization\` header:

${fence}bash
curl -H "Authorization: Bearer sk_…" https://your-instance/api/v1/projects
${fence}

A key is bound to one project and only sees it: an id from another project answers 404, as if it did not exist. A revoked key answers 401 at once.

Admin routes (keys, members, project settings, consent, billing, organization) are never reachable with a key.`,
    },
    {
      id: 'portees',
      title: 'Scopes',
      body: `A key holds one or more scopes:

- \`read\` reads every area, \`write\` writes to it (without reading: give both to a script that does both);
- \`analytics:read\`, \`flags:write\`… limit the key to one area: \`analytics\` (events, analyses, heatmaps, live), \`flags\`, \`experiments\`, \`errors\`, \`sessions\` (replays, comments, AI summaries), \`cohorts\` and \`dashboards\` (with annotations);
- \`sourcemaps\` uploads source maps, \`export\` exports data.

A key with \`flags:write\` alone can create and toggle flags, but neither read them nor touch analytics: it gets 403 naming the scope it lacks. Routes without an area (the project itself, share links) only accept \`read\` and \`write\`.

With a write scope the key acts as a member: production flags stay reserved to admins.`,
    },
    {
      id: 'debit',
      title: 'Rate limits',
      body: `Each key has its own bucket: 10 requests per second with a reserve of 50 (instance defaults, set with \`API_RATE_PER_SECOND\` and \`API_RATE_BURST\`). Every response tells you where you stand:

- \`RateLimit-Limit\`: size of the reserve;
- \`RateLimit-Remaining\`: requests left;
- \`RateLimit-Reset\`: seconds until the reserve is full again.

Beyond it the answer is 429 with \`Retry-After\` (seconds). Wait that long before retrying. A call refused for a missing scope counts too. The MCP server has its own, separate limit, and source map uploads have a larger bucket of their own.`,
    },
    {
      id: 'pagination',
      title: 'Pagination',
      body: `Lists that can grow (events, sessions, errors) are read by cursor: \`limit\` (50 by default, at most 200 for events and errors, 100 for sessions) and \`cursor\`. The response holds \`nextCursor\`, which is \`null\` on the last page. Pass it back as is in \`cursor\` for the next page.

${fence}bash
curl -H "Authorization: Bearer sk_…" \\
  "https://your-instance/api/v1/projects/ID/events?limit=100&cursor=…"
${fence}

An invalid cursor or an out-of-range \`limit\` answers 400. Events come in \`events\`, sessions and errors in \`items\`. The flag list stays a plain array, 500 flags per page at most (\`limit\` from 1 to 500): when more follow, the next cursor is in the \`X-Next-Cursor\` response header (absent on the last page), to pass back as \`cursor\`. Other lists (cohorts, dashboards…) stay short and are returned whole.`,
    },
    {
      id: 'erreurs',
      title: 'Errors',
      body: `An error always has the same shape:

${fence}json
{ "statusCode": 403, "message": "API key lacks scope \\"flags:write\\" (or \\"write\\")", "error": "Forbidden" }
${fence}

- 400: invalid parameter or body (\`message\` may be a list);
- 401: missing, malformed or revoked key;
- 403: missing scope, or an action reserved to admins;
- 404: unknown resource, or one from another project;
- 429: too many requests, see \`Retry-After\`.`,
    },
    {
      id: 'openapi',
      title: 'OpenAPI specification',
      body: `The specification is public, no key needed:

- \`/api/v1/openapi.json\` (same content at \`/api/docs-json\`);
- \`/api/docs\`: the Swagger UI to try calls.

It only describes what a key can call. Each operation has a stable id (\`flagsList\`, \`analyticsTrends\`…), a summary, the accepted scopes (\`x-required-scopes\`, any one is enough) and the shared error responses. Request bodies come from the server DTOs; response bodies are not typed yet, they are described in \`docs/api.md\` in the repository.

To generate TypeScript types: \`npx openapi-typescript https://your-instance/api/v1/openapi.json -o sheeptrack.d.ts\`. This only produces types: make the calls with \`fetch\` or a runtime client of your choice.`,
    },
    {
      id: 'compatibilite',
      title: 'Compatibility',
      body: `\`/api/v1\` only changes in compatible ways: new routes, optional fields, new fields in responses. Write your clients to ignore unknown fields.

A breaking change ships as \`/api/v2\`. The old route announces its end with the \`Deprecation\` and \`Sunset\` headers at least six months before it is removed.`,
    },
  ],
  related: ['projets-et-cles', 'connecter-un-assistant-ia', 'installer-avec-un-agent'],
};

export default guide;
