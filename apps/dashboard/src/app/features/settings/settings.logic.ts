import { Project, ProjectPatch } from '../../core/models';

/** Same rule as the server's `allowedOrigins` validator: `*`, or http(s)://host (optionally `*.` prefix and :port). */
const ORIGIN = /^(\*|https?:\/\/(\*\.)?[a-z0-9.-]+(:\d+)?)$/i;

/** One origin per line (commas also accepted); trailing slashes are dropped, duplicates removed. */
export function parseOrigins(text: string): { origins: string[]; invalid: string[] } {
  const items = [...new Set(text.split(/[\n,]+/).map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean))];
  return { origins: items.filter((o) => ORIGIN.test(o)), invalid: items.filter((o) => !ORIGIN.test(o)) };
}

/**
 * What people type as "my site" -> the origin the server checks. Accepts a bare domain (https assumed), a full URL with
 * path/query, or a local dev address. Null when it cannot be a web origin.
 */
export function siteOrigin(input: string): string | null {
  const s = input.trim();
  if (!s || /\s/.test(s)) return null;
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(s);
  let u: URL;
  try { u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `${local ? 'http' : 'https'}://${s}`); } catch { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (!u.hostname.includes('.') && u.hostname !== 'localhost' && !u.hostname.startsWith('[')) return null;
  return u.origin;
}

export const parseLines = (text: string): string[] => [...new Set(text.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean))];

/** Locale-tolerant number parser ("12,5" ok). Returns null when empty or out of [min, max] (or non-integer when `int`). */
export function parseNumber(text: string, min: number, max: number, int = false): number | null {
  const s = text.trim().replace(',', '.');
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) && n >= min && n <= max && (!int || Number.isInteger(n)) ? n : null;
}

export const toPercent = (rate: number): string => String(Math.round(rate * 1000) / 10);
export const fromPercent = (text: string): number | null => { const n = parseNumber(text, 0, 100); return n === null ? null : n / 100; };

/** Only the fields that changed, so a PATCH never overwrites what another admin just edited. */
export function diffPatch(p: Project, next: ProjectPatch): ProjectPatch {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(next)) if (JSON.stringify((p as unknown as Record<string, unknown>)[k]) !== JSON.stringify(v)) out[k] = v;
  return out as ProjectPatch;
}

export type Framework = 'html' | 'npm' | 'astro' | 'angular' | 'react' | 'android';
export const FRAMEWORKS: Framework[] = ['html', 'npm', 'astro', 'angular', 'react', 'android'];

/** Integration snippets (FR-COL). `host` = the public URL of this instance, as returned by GET /projects/:id/snippet. */
export function snippetFor(fw: Framework, key: string, host: string): string {
  const init = `init('${key}', { host: '${host}' });`;
  switch (fw) {
    case 'html': return `<script src="${host}/sdk/sheeptrack.js" data-key="${key}" data-host="${host}" defer></script>`;
    case 'npm': return `npm install @sheeptrack/web\n\nimport { init } from '@sheeptrack/web';\n${init}`;
    case 'astro': return `---\n// src/layouts/Base.astro\n---\n<script>\n  import { init } from '@sheeptrack/web';\n  ${init}\n</script>`;
    case 'angular': return `// src/main.ts (before bootstrapApplication)\nimport { init } from '@sheeptrack/web';\n${init}`;
    case 'react': return `// src/main.tsx (before createRoot)\nimport { init } from '@sheeptrack/web';\n${init}`;
    case 'android': return `// Application.onCreate()\nSheepTrack.init(this, "${key}", Options(host = "${host}"))`;
  }
}

/**
 * Prompt pasted into a coding agent (Claude Code, Cursor, …): key and host filled in, the details live in the instance's /llms.txt.
 * English on purpose: agents follow it best and the code they write is in English anyway.
 */
export function agentPrompt(key: string, host: string): string {
  return [
    `Add SheepTrack analytics to this project.`,
    ``,
    `- Public key: ${key}`,
    `- Host: ${host}`,
    ``,
    `1. Read the integration guide at ${host}/llms.txt and follow it exactly (do not invent options).`,
    `2. Detect the stack, install the SDK with the project's package manager, and call init once, in the browser only.`,
    `   Put the key and host in public environment variables named after the framework convention, and add them to .env.example.`,
    `3. Do not add track() calls for page views, clicks or errors: they are automatic.`,
    `4. Tell me which origins (production and dev server URLs) I must add in Settings > Project > Allowed origins.`,
    `5. Verify with: curl "${host}/i/v1/doctor?key=${key}&origin=<site origin>" and report every failed check with its fix.`,
    `6. Then propose (without adding them yet) up to 10 business events from the code, named object_action in snake_case, with no personal data.`,
    `Show me the diff before committing.`,
  ].join('\n');
}

export type McpClient = 'claude-code' | 'json' | 'desktop';
export const MCP_CLIENTS: McpClient[] = ['claude-code', 'json', 'desktop'];

/** Config for an MCP client. `json` (Cursor, Windsurf, …) speaks HTTP; Claude Desktop goes through the mcp-remote bridge. */
export function mcpSnippet(client: McpClient, url: string, key: string): string {
  const auth = `Authorization: Bearer ${key}`;
  const json = (server: object) => JSON.stringify({ mcpServers: { sheeptrack: server } }, null, 2);
  switch (client) {
    case 'claude-code': return `claude mcp add --transport http sheeptrack ${url} --header "${auth}"`;
    case 'json': return json({ url, headers: { Authorization: `Bearer ${key}` } });
    case 'desktop': return json({ command: 'npx', args: ['-y', 'mcp-remote', url, '--header', auth] });
  }
}

/** Tolerant to the not-yet-fixed shape of GET /projects/:id/events: a bare array, or an object wrapping one. */
export function hasEvents(body: unknown): boolean {
  if (Array.isArray(body)) return body.length > 0;
  if (!body || typeof body !== 'object') return false;
  const b = body as Record<string, unknown>;
  if (typeof b['total'] === 'number') return b['total'] > 0;
  return ['events', 'rows', 'items', 'data'].some((k) => Array.isArray(b[k]) && (b[k] as unknown[]).length > 0);
}
