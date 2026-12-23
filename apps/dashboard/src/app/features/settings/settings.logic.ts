import { Project, ProjectPatch } from '../../core/models';

/** Same rule as the server's `allowedOrigins` validator: `*`, or http(s)://host (optionally `*.` prefix and :port). */
const ORIGIN = /^(\*|https?:\/\/(\*\.)?[a-z0-9.-]+(:\d+)?)$/i;

/** One origin per line (commas also accepted); trailing slashes are dropped, duplicates removed. */
export function parseOrigins(text: string): { origins: string[]; invalid: string[] } {
  const items = [...new Set(text.split(/[\n,]+/).map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean))];
  return { origins: items.filter((o) => ORIGIN.test(o)), invalid: items.filter((o) => !ORIGIN.test(o)) };
}

/** Iframe parent origins (whitespace or comma separated): full http(s) URLs reduced to their origin, the rest reported as invalid. */
export function parseParentOrigins(text: string): { origins: string[]; invalid: string[] } {
  const origins: string[] = [], invalid: string[] = [];
  for (const item of new Set(text.split(/[\s,]+/).filter(Boolean))) {
    let o: string | null = null;
    try { const u = new URL(item); if (u.protocol === 'https:' || u.protocol === 'http:') o = u.origin; } catch { /* reported below */ }
    if (o) { if (!origins.includes(o)) origins.push(o); } else invalid.push(item);
  }
  return { origins, invalid };
}

/** What is wrong with a name (project, key, organization), '' when it is fine. The server takes 1 to 100 characters. */
export function nameProblem(t: (key: string) => string, name: string): string {
  const n = name.trim();
  return !n ? t('auth.required') : n.length > 100 ? t('common.nameTooLong') : '';
}

/** English sentences the server gives for the failures an admin can fix (explain() in apps/server/src/github/github.service.ts and its DTO). */
const GITHUB_ERRORS: [RegExp, string][] = [
  [/^GitHub refused the token/, 'github.err.token'], [/^The token lacks a permission/, 'github.err.permission'], [/^Repository not found/, 'github.err.notFound'],
  [/^GitHub rate limit reached/, 'github.err.rateLimit'], [/^GitHub (could not be reached|did not answer)/, 'github.err.unreachable'],
  [/^Enter the token again/, 'github.tokenAgain'], [/^token must/, 'github.err.tokenShape'], [/^sourceRoot must/, 'github.err.sourceRoot'], [/^tagPrefix must/, 'github.err.tagPrefix'],
];
/** The same in the user's language; a sentence we do not know stays as the server wrote it. */
export function githubError(t: (key: string) => string, message: string): string {
  const key = GITHUB_ERRORS.find(([re]) => re.test(message))?.[1];
  return key ? t(key) : message;
}

/** A CSS selector list the browser can parse. One more selector is appended because CSS closes an open bracket at the end of the text by itself. */
export function isSelectorList(text: string): boolean {
  try { document.createElement('i').matches(`${text},i`); return true; } catch { return false; }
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

/**
 * Locale-tolerant number parser ("12,5" ok). Returns null when empty, out of [min, max], not a plain number ("1e2", "0x10", "1,000,000",
 * a sign), or not a whole number when `int` ("1,000" is not read as 1: for a count the separator is a typo, not a decimal point).
 */
export function parseNumber(text: string, min: number, max: number, int = false): number | null {
  const t = text.trim();
  if (!(int ? /^\d+$/ : /^\d+(?:[.,]\d+)?$/).test(t)) return null;
  const s = t.replace(',', '.');
  const n = Number(s);
  return Number.isFinite(n) && n >= min && n <= max && (!int || Number.isInteger(n)) ? n : null;
}

/** No fixed rounding: 0.05 % must read back as 0.05, or the field looks edited at load and Save would change the sampling rate behind the user's back. */
export const toPercent = (rate: number): string => String(Math.round(rate * 100 * 1e6) / 1e6);
export const fromPercent = (text: string): number | null => { const n = parseNumber(text, 0, 100); return n === null ? null : n / 100; };

/** Only the fields that changed, so a PATCH never overwrites what another admin just edited. */
export function diffPatch(p: Project, next: ProjectPatch): ProjectPatch {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(next)) if (JSON.stringify((p as unknown as Record<string, unknown>)[k]) !== JSON.stringify(v)) out[k] = v;
  return out as ProjectPatch;
}

export type Framework = 'wordpress' | 'shopify' | 'webflow' | 'gtm' | 'html' | 'npm' | 'vue' | 'nuxt' | 'astro' | 'angular' | 'react' | 'android';
/** No-code choices first: whoever builds a site without code is the one least likely to know which to take. */
export const FRAMEWORKS: Framework[] = ['wordpress', 'shopify', 'webflow', 'gtm', 'html', 'npm', 'vue', 'nuxt', 'astro', 'angular', 'react', 'android'];
/** Choices where the code is pasted in a tool's screen, with the number of steps shown for it (`install.steps.<id>.1`…). */
export const NO_CODE_STEPS: Partial<Record<Framework, number>> = { wordpress: 4, shopify: 4, webflow: 3, gtm: 4 };

/** Integration snippets (FR-COL). `host` = the public URL of this instance, as returned by GET /projects/:id/snippet. */
export function snippetFor(fw: Framework, key: string, host: string): string {
  const init = `init('${key}', { host: '${host}' });`, install = 'npm install @sheeptrack/web\n\n';
  switch (fw) {
    case 'wordpress': case 'shopify': case 'webflow':
    case 'html': return `<script src="${host}/sdk/sheeptrack.js" data-key="${key}" data-host="${host}" defer></script>`;
    // Google Tag Manager strips data-* attributes from the tags it injects: the element is built and filled in JavaScript (ES5, as GTM requires).
    case 'gtm': return `<script>
  (function () {
    var s = document.createElement('script');
    s.src = '${host}/sdk/sheeptrack.js';
    s.setAttribute('data-key', '${key}');
    s.setAttribute('data-host', '${host}');
    document.head.appendChild(s);
  })();
</script>`;
    case 'vue': return `${install}// src/main.ts (before app.mount)\nimport { init } from '@sheeptrack/web';\n${init}`;
    case 'nuxt': return `${install}// plugins/sheeptrack.client.ts (app/plugins/ in Nuxt 4)\nimport { init } from '@sheeptrack/web';\n\nexport default defineNuxtPlugin(() => {\n  ${init}\n});`;
    case 'npm': return `${install}import { init } from '@sheeptrack/web';\n${init}`;
    case 'astro': return `${install}---\n// src/layouts/Base.astro\n---\n<script>\n  import { init } from '@sheeptrack/web';\n  ${init}\n</script>`;
    case 'angular': return `${install}// src/main.ts (before bootstrapApplication)\nimport { init } from '@sheeptrack/web';\n${init}`;
    case 'react': return `${install}// src/main.tsx (before createRoot)\nimport { init } from '@sheeptrack/web';\n${init}`;
    case 'android': return `// settings.gradle.kts, dependencyResolutionManagement > repositories
maven("https://jitpack.io")

// app/build.gradle.kts (<tag>: latest android-v… tag on github.com/SheepHost/sheeptrack)
implementation("com.github.SheepHost.sheeptrack:sheeptrack:<tag>")

// Application.onCreate()\nSheepTrack.init(this, "${key}", Options(host = "${host}"))`;
  }
}

/**
 * Prompt pasted into a coding agent (Claude Code, Cursor, …): key and host filled in, the details live in the instance's /llms.txt.
 * `host` is where the SDK sends (a custom tracking domain when the project has one); `docs` is the instance itself (llms.txt, the dashboard).
 * English on purpose: agents follow it best and the code they write is in English anyway.
 */
export function agentPrompt(key: string, host: string, docs = host): string {
  return [
    `Add SheepTrack analytics to this project.`,
    ``,
    `- Public key: ${key}`,
    `- Host: ${host}`,
    ``,
    `1. Read the integration guide at ${docs}/llms.txt and follow it exactly (do not invent options).`,
    `2. Detect the stack, install the SDK with the project's package manager, and call init once, in the browser only.`,
    `   Put the key and host in public environment variables named after the framework convention, and add them to .env.example.`,
    `3. Do not add track() calls for page views, clicks or errors: they are automatic.`,
    `4. Tell me which origins (production and dev server URLs) I must add in Settings > Project > Allowed origins.`,
    `5. Verify with: curl "${host}/i/v1/doctor?key=${key}&origin=<site origin>" and report every failed check with its fix.`,
    `6. If the site shows the SheepTrack consent banner, add a "Manage my cookies" link in the site footer with the data-pt-consent-open attribute (llms.txt, section 4), so visitors can withdraw their consent at any time. Never pre-accept or hide the banner.`,
    `7. Then propose (without adding them yet) up to 10 business events from the code, named object_action in snake_case, with no personal data.`,
    `Show me the diff before committing.`,
  ].join('\n');
}

export type AgentTask = 'install' | 'events' | 'identify' | 'flags' | 'privacy' | 'consent';

/** Follow-up prompts for the work after install, each grounded in a section of /llms.txt so the agent invents no API. */
export function agentPrompts(key: string, host: string, docs = host): { id: AgentTask; text: string }[] {
  const installed = `SheepTrack is already installed in this project (init is called once); if it is not, stop and tell me.`;
  const end = `Show me the diff before committing.`;
  const p = (id: AgentTask, lines: string[]) => ({ id, text: lines.join('\n') });
  return [
    { id: 'install', text: agentPrompt(key, host, docs) },
    p('events', [
      `Instrument SheepTrack business events in this project. ${installed}`,
      ``,
      `1. Read ${docs}/llms.txt (sections 4 and 6) and use only the API listed there.`,
      `2. Find the key user actions in the code (sign-up, login, checkout, plan change, invitation, main feature use).`,
      `3. Propose at most 20 events named object_action in snake_case, past tense (signup_completed, plan_upgraded), each with its file, its trigger and its properties. Wait for my go before writing code.`,
      `4. Send each event once, after the action succeeded (not on a click whose action can still fail). Use data-pt-event="name" for plain clicks, track() otherwise.`,
      `5. Properties: small non-personal values only (plan: 'pro', items: 3). Never e-mails, names, phone numbers, addresses, free text typed by users, tokens or third-party ids.`,
      `6. Do not track page views, clicks, errors or any reserved $ event: they are automatic.`,
      end,
    ]),
    p('identify', [
      `Link SheepTrack analytics to logged-in users in this project. ${installed}`,
      ``,
      `1. Read ${docs}/llms.txt (section 4) and use only identify() and reset().`,
      `2. Call identify(userId, traits) after a successful login, after sign-up, and when a logged-in session is restored on page load.`,
      `3. userId: the app's internal, stable user id. Never the e-mail or anything personal.`,
      `4. Traits: non-personal attributes useful for analysis only (plan, role, organisation size, sign-up month).`,
      `5. Call reset() on logout.`,
      `6. identify() only applies once the visitor gave the "personalization" consent: do not bypass or pre-accept the consent banner.`,
      end,
    ]),
    p('flags', [
      `Put a feature of this project behind a SheepTrack feature flag. ${installed}`,
      ``,
      `- Flag key: <flag-key> (I create it in ${docs}/flags)`,
      `- Feature: <describe the feature, or ask me>`,
      ``,
      `1. Read ${docs}/llms.txt (section 4) and use only flags.isEnabled, flags.getVariant, flags.getPayload and flags.onChange.`,
      `2. Read the flag where the feature renders, and re-render on flags.onChange (unsubscribe on teardown) so a change applies without a reload.`,
      `3. Keep the current behaviour while the flag is off or not loaded yet, with no flash of the new feature.`,
      `4. Put the flag key in one constant, so removing the flag later is a one-place change.`,
      end,
    ]),
    p('privacy', [
      `Audit this project for personal data reaching SheepTrack. ${installed}`,
      ``,
      `1. Read ${docs}/llms.txt (section 4): data-pt-mask, data-pt-block, replay.pause() and replay.resume().`,
      `2. Form inputs are masked by default. Find the displayed text that is personal: names, e-mails, addresses, phone numbers, payment and billing details, messages, documents, avatars.`,
      `3. Add data-pt-mask to that text, data-pt-block to whole sensitive areas, and replay.pause() / replay.resume() around fully sensitive screens.`,
      `4. List every track() and identify() call that sends personal data, with the fix.`,
      `5. Report file by file what you masked, blocked or paused.`,
      end,
    ]),
    p('consent', [
      `Fit the SheepTrack consent banner to this site and let visitors withdraw their consent at any time. ${installed}`,
      ``,
      `1. Read ${docs}/llms.txt (section 4, "Consent banner") and use only what it lists.`,
      `2. Add a "Manage my cookies" link (in the site's language) to the footer of every page, with the data-pt-consent-open attribute and no click handler: the SDK opens the preferences and hides its floating button.`,
      `3. Find the brand colours, font and corner radius in the project's styles (CSS variables, Tailwind config, theme file) and set the banner's CSS variables on :root: --pt-primary, --pt-primary-text, --pt-bg, --pt-text, --pt-border, --pt-font, --pt-radius. Keep a text contrast of at least 4.5:1, dark mode included.`,
      `4. Third-party scripts that need consent (ads, pixels, chat): load them with type="text/plain" and data-pt-category (marketing, analytics, personalization) so they run only after the visitor accepts.`,
      `5. Never pre-accept, auto-accept, delay or hide the banner, and do not style "Reject all" weaker than "Accept all".`,
      `6. Tell me which colours you picked and where the link is.`,
      end,
    ]),
  ];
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

/** What the install page shows of the first event: name, page (URL or mobile screen), time, device. Same tolerant body shape as hasEvents. */
export interface FirstEvent { name: string; ts: string; url: string; device: string }
export function firstEvent(body: unknown): FirstEvent | null {
  const b = body as Record<string, unknown> | null;
  const list = Array.isArray(body) ? body : (['events', 'rows', 'items', 'data'].map((k) => b?.[k]).find(Array.isArray) as unknown[] | undefined);
  const e = list?.[0] as { name?: unknown; ts?: unknown; props?: Record<string, unknown> } | undefined;
  if (!e || typeof e.name !== 'string') return null;
  const p = e.props ?? {}, str = (v: unknown) => (typeof v === 'string' ? v : '');
  return { name: e.name, ts: str(e.ts), url: str(p['url']) || str(p['screen']), device: [p['browser'], p['os']].map(str).filter(Boolean).join(' · ') || str(p['platform']) };
}

/** Mirrors REPO_RE of apps/server/src/github/github.client.ts. */
const REPO = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\/(?!\.\.?$)[A-Za-z0-9_.-]{1,100}$/;
/** owner/repo from what an admin pastes: the name itself, or the repo's web or clone URL (GitHub Enterprise too). Null when it is neither. */
export function parseRepo(text: string): string | null {
  let t = text.trim().replace(/\.git$/i, '').replace(/\/+$/, '');
  const url = /^(?:https?:\/\/[^/]+|git@[^:]+:)\/?(.+)$/i.exec(t);
  if (url) t = url[1];
  return REPO.test(t) ? t : null;
}
