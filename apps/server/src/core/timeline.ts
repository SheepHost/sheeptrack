// Compact, anonymised chronology of a session, the only thing the model sees (no video, no DOM, no identifiers).
// Pure functions: unit-tested in timeline.test.ts.

export interface TimelineInput {
  /** Epoch ms the offsets are relative to: first replay chunk (player time 0), else the session start. */
  origin: number;
  durationMs: number;
  platform?: string | null;
  events: { ts: Date | string; name: string; props: unknown }[];
  /** Events of a very long session left out between `events[afterIndex]` and `events[afterIndex + 1]` (the first and last events are kept). */
  omitted?: { count: number; afterIndex: number } | null;
}

export interface Timeline {
  text: string;
  lines: number;
  durationMs: number;
}

const MAX_LINES = 400;
const HEAD_LINES = 300;
/** A silence longer than this between two events is written as an idle line. */
export const IDLE_MS = 30_000;

// ---- scrubbing: what could identify a person never leaves (e-mails, phone/card numbers, tokens, ids, query strings) ----
const EMAIL = /[\w.+-]+@[\w-]+(\.[\w-]+)+/g;
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const LONG_HEX = /\b[0-9a-f]{16,}\b/gi;
const TOKEN = /\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{24,}\b/g;
const DIGITS = /\d[\d .-]{5,}\d/g;
const IPV4 = /\b\d{1,3}(\.\d{1,3}){3}\b/g;
/** IPv6, full (8 groups) or compressed with :: (2001:db8::abcd, ::1, fe80::1%eth0); a clock time like 12:30 is not one. */
const IPV6 = /(?<![\w:.])(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){7}|(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,6})?::(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,6})?)(?:%\w+)?(?![\w:])/gi;

/**
 * Runs of identifier characters longer than this are replaced whole first: EMAIL and TOKEN rescan a run from every position, so one
 * 200 000-character run (a crafted error message or stack) took about 35 s. Replaced, not cut: a cut could leave half an e-mail or a
 * token that the next patterns no longer recognise. Nothing that long is readable text.
 */
const LONG_RUN = /[\w.+@-]{257,}/g;

/** Identifier shapes (e-mails, ids, tokens, IPs, long numbers) replaced by placeholders; the rest of the text is unchanged. */
export function redact(text: string): string {
  return text
    .replace(LONG_RUN, '[redacted]')
    .replace(EMAIL, '[email]').replace(UUID, '[id]').replace(LONG_HEX, '[id]').replace(TOKEN, '[token]')
    .replace(IPV6, '[ip]').replace(IPV4, '[ip]').replace(DIGITS, '[number]');
}

/** Identifiers that are code names (event names, flag keys, variant keys, versions): only what cannot be a name is replaced (e-mails,
 *  UUIDs, long hex strings, IPv6). Version numbers such as 1.2.3.4 look like IPv4 and stay. Long snake_case names and digits stay, since agents pass these names back to other tools. */
export function redactName(text: string): string {
  return text.replace(LONG_RUN, '[redacted]').replace(EMAIL, '[email]').replace(UUID, '[id]').replace(LONG_HEX, '[id]').replace(IPV6, '[ip]');
}

/** Short free text (screen and event names, labels): personal data replaced by placeholders, length bounded. */
export function scrub(text: unknown, max = 160): string {
  if (typeof text !== 'string') return '';
  return redact(text).replaceAll('<', ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

// Path segments are kept only when they are in this list of common route words; anything else (a username, a slug, a record
// id), first segment included, becomes :param: /patients/alice gives /patients/:param, /alice/settings gives /:param/settings.
export const ROUTE_WORDS: ReadonlySet<string> = new Set([
  'about', 'account', 'accounts', 'activity', 'add', 'address', 'admin', 'analytics', 'api', 'app', 'apply', 'auth', 'basket', 'billing',
  'blog', 'book', 'booking', 'callback', 'cancel', 'cart', 'categories', 'category', 'checkout', 'comments', 'confirm', 'confirmation',
  'contact', 'create', 'dashboard', 'delete', 'details', 'docs', 'download', 'edit', 'error', 'events', 'export', 'faq', 'feed', 'files',
  'graphql', 'help', 'history', 'home', 'import', 'inbox', 'index', 'invite', 'invoices', 'items', 'list', 'login', 'logout', 'members',
  'messages', 'new', 'notifications', 'order', 'orders', 'overview', 'page', 'pages', 'password', 'pay', 'payment', 'payments', 'plans',
  'posts', 'preferences', 'pricing', 'privacy', 'product', 'products', 'profile', 'projects', 'register', 'reports', 'reset', 'review',
  'search', 'security', 'session', 'sessions', 'settings', 'shipping', 'shop', 'signin', 'signup', 'status', 'step', 'subscribe',
  'subscription', 'success', 'summary', 'support', 'team', 'teams', 'terms', 'update', 'upload', 'users', 'verify', 'view',
  'v1', 'v2', 'v3',
]);

const MAX_URL = 160;

/** Route template of a path: segments that are not route words become :param. Empty segments (a trailing slash) are kept. */
function template(path: string): string {
  const segs = path.split('/').map((s, i) => {
    if (i === 0 || s === '') return s;
    let d = s;
    try { d = decodeURIComponent(s); } catch { /* keep raw */ }
    return ROUTE_WORDS.has(d.toLowerCase()) ? d.toLowerCase() : ':param';
  });
  return segs.join('/') || '/';
}

/** Cut at a segment boundary: a half-cut ":par" would look like a route word. */
function capUrl(s: string): string {
  if (s.length <= MAX_URL) return s;
  const cut = s.lastIndexOf('/', MAX_URL);
  return s.slice(0, cut > 0 ? cut : MAX_URL);
}

/** URL reduced to host + route template: no query string, fragment or credentials, unknown segments replaced by :param.
 *  Only http(s) and relative URLs: an opaque one (mailto:alice@…, data:, tel:) is never sent.
 *  Whatever has no scheme is a PATH, read as such and never as a URL: "//jane-doe/settings" or "/\jane-doe/settings" would otherwise
 *  be taken for a host (a browser reads both that way), and "example.com/u/jane" has no host to speak of; each gives "/:param/…". */
export function cleanUrl(raw: unknown): string {
  if (typeof raw !== 'string' || !raw) return '';
  const s = raw.replace(/[\t\n\r]/g, '').replace(/^[\u0000-\u0020]+/, ''); // what a URL parser ignores: "/<TAB>/x" is "//x" to a browser
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) {
    let u: URL;
    try { u = new URL(s); } catch { return '(url)'; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '(url)';
    return capUrl(`${u.host}${template(u.pathname)}`);
  }
  const path = s.replace(/[?#].*$/s, '').replaceAll('\\', '/').replace(/\/{2,}/g, '/');
  return capUrl(template(path.startsWith('/') ? path : `/${path}`));
}

// Attributes whose name says what the element is (not who it is about). A value is kept only for known [type] and [role]
// values; data-pt-* values are project-defined and may name a person, so only the attribute name goes out.
const SEMANTIC_ATTR = /^(role|type|data-pt-[a-z-]+)$/;
const KNOWN_VALUES: Record<string, Set<string>> = {
  type: new Set(['button', 'checkbox', 'date', 'email', 'file', 'number', 'password', 'radio', 'range', 'reset', 'search', 'submit', 'tel', 'text', 'url']),
  role: new Set(['alert', 'button', 'checkbox', 'combobox', 'dialog', 'link', 'listbox', 'menu', 'menuitem', 'navigation', 'option', 'radio', 'search', 'slider', 'switch', 'tab', 'tabpanel', 'textbox']),
};
/** CSS selector reduced to tags and semantic attributes ([role], [type], [data-pt-*]): ids, classes and other attributes
 *  are dropped, since any of them can carry a name or an account handle (button#alice, [data-pt-member=alice]). */
export function cleanSelector(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  // Attribute blocks set aside first: their quoted values may hold spaces or combinator characters.
  const blocks: string[] = [];
  const flat = raw.replace(/\[[^\]]*\]/g, (b) => `\u0000${blocks.push(b) - 1}\u0000`);
  const out = flat.split(/\s*([>+~])\s*|\s+/).filter((p) => p !== undefined && p !== '').map((token) => {
    const part = token.replace(/\u0000(\d+)\u0000/g, (_, n: string) => blocks[Number(n)]);
    if (part === '>' || part === '+' || part === '~') return part;
    const tag = /^[a-zA-Z][a-zA-Z0-9-]*/.exec(part)?.[0]?.toLowerCase() ?? '';
    const attrs: string[] = [];
    for (const m of part.matchAll(/\[\s*([\w-]+)\s*(?:[~|^$*]?=\s*["']?([^\]"']*)["']?)?\s*\]/g)) {
      const name = m[1].toLowerCase();
      if (!SEMANTIC_ATTR.test(name)) continue;
      const v = (m[2] ?? '').trim().toLowerCase();
      attrs.push(v && KNOWN_VALUES[name]?.has(v) ? `[${name}=${v}]` : `[${name}]`);
    }
    return (tag || (attrs.length ? '' : '*')) + attrs.join('');
  });
  return out.join(' ').slice(0, 120);
}

// Error and console messages can repeat what the visitor typed (a display name, an address), in any position and any case.
// No message text goes out: only a fixed category when the message matches a known shape, else nothing (the line still says
// that an error or a warning happened, and when).
const ERROR_TYPE = /^[A-Z][A-Za-z]{0,30}(Error|Exception)$/;
const CATEGORIES: [RegExp, string][] = [
  [/cannot read propert|undefined is not an object|null is not an object|of undefined|of null/i, 'property of undefined or null'],
  [/is not a function/i, 'not a function'],
  [/is not defined/i, 'undefined variable'],
  [/failed to fetch|networkerror|network error|load failed/i, 'network failure'],
  [/timeout|timed out/i, 'timeout'],
  [/abort/i, 'aborted'],
  [/cors|cross-origin|blocked by/i, 'blocked by the browser'],
  [/chunk|dynamically imported module|loading css/i, 'asset loading failure'],
  [/quota/i, 'storage quota'],
  [/permission|not allowed|denied|unauthori[sz]ed|forbidden/i, 'permission denied'],
  [/json|unexpected token|syntax/i, 'parse error'],
  [/invalid|validation/i, 'invalid value'],
  [/deprecat/i, 'deprecation'],
];

/** Type of a recorded error (TypeError, NetworkError...), or "Error" when it does not look like one. */
export function errorType(v: unknown): string {
  return typeof v === 'string' && ERROR_TYPE.test(v.trim()) ? v.trim() : 'Error';
}

/** Fixed category of a message ("network failure", "not a function"...), or '' for anything else: never its words. */
export function messageGist(text: unknown): string {
  if (typeof text !== 'string') return '';
  return CATEGORIES.find(([re]) => re.test(text))?.[1] ?? '';
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const FIELD_TAGS = new Set(['input', 'textarea', 'select']);

/** mm:ss.s from ms. */
export function clock(ms: number): string {
  const s = Math.max(0, ms) / 1000;
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${(s % 60).toFixed(1).padStart(4, '0')}`;
}

/** One line per meaningful event; null when the event carries nothing useful (or only personal data). */
function describe(name: string, p: Record<string, unknown>): string | null {
  switch (name) {
    case '$pageview': return `page ${cleanUrl(p.url) || '(unknown)'}`;
    case '$screen': return `screen ${scrub(p.screen ?? p.name, 80) || '(unknown)'}`;
    case '$autocapture': {
      const tag = str(p.tag).toLowerCase();
      const sel = cleanSelector(p.selector) || tag || 'element';
      return FIELD_TAGS.has(tag) ? `input field ${sel} (value masked)` : `click ${sel}`;
    }
    case '$rageclick': return `RAGE CLICK ${cleanSelector(p.selector)}${num(p.count) ? ` x${p.count}` : ''}`.trim();
    case '$deadclick': return `DEAD CLICK (nothing happened) ${cleanSelector(p.selector)}`.trim();
    case '$errorclick': return `ERROR AFTER CLICK ${cleanSelector(p.selector)}`.trim();
    case '$error': { const g = messageGist(p.message); return `ERROR ${errorType(p.type ?? p.name)}${g ? `: ${g}` : ''}`; }
    case '$network': {
      const status = num(p.status) ?? 0;
      if (status > 0 && status < 400) return null; // successful requests are noise
      return `REQUEST FAILED ${scrub(p.method, 8).toUpperCase() || 'GET'} ${cleanUrl(p.url)} -> ${status || 'network error'}`;
    }
    case '$console': {
      const level = str(p.level);
      return level === 'error' || level === 'warn' ? `console.${level} ${messageGist(p.message)}`.trim() : null;
    }
    case '$identify': case '$web_vitals': case '$scroll_depth': case '$feature_flag_called': return null;
    default:
      // Custom events: the name only, their properties are the customer's and may hold anything.
      return name.startsWith('$') ? null : `event "${scrub(name, 80)}"`;
  }
}

/** The chronology sent to the model: "mm:ss.s description" lines, idle gaps, repeated lines folded, long sessions trimmed in the middle. */
export function buildTimeline(input: TimelineInput): Timeline {
  const out: { t: number; text: string; n: number }[] = [];
  let prevT: number | undefined;
  const offset = (ts: Date | string | undefined) => (ts === undefined ? Number.NaN : Math.max(0, Date.parse(String(ts instanceof Date ? ts.toISOString() : ts)) - input.origin));
  const gap = input.omitted && input.omitted.count > 0 && input.omitted.afterIndex >= 0 && input.omitted.afterIndex + 1 < input.events.length ? input.omitted : null;
  let gapNote: string | null = null;
  for (const [i, e] of input.events.entries()) {
    if (gap && i === gap.afterIndex + 1) {
      // The silence around the cut is not user inactivity: no idle line across it, and the model is told the chronology is incomplete there.
      const from = offset(input.events[gap.afterIndex].ts), to = offset(e.ts);
      gapNote = `note: ${gap.count} events of this long session are not shown${Number.isFinite(from) && Number.isFinite(to) ? ` (between ${clock(from)} and ${clock(to)})` : ''}: what happened there is unknown, it is not inactivity`;
      out.push({ t: Number.isFinite(to) ? to : prevT ?? 0, text: `... ${gap.count} events omitted here ...`, n: 1 });
      prevT = undefined;
    }
    const t = offset(e.ts);
    if (!Number.isFinite(t)) continue;
    const p = (typeof e.props === 'object' && e.props !== null ? e.props : {}) as Record<string, unknown>;
    const text = describe(e.name, p);
    if (!text) continue;
    if (prevT !== undefined && t - prevT > IDLE_MS) out.push({ t: prevT, text: `idle ${Math.round((t - prevT) / 1000)}s`, n: 1 });
    prevT = t;
    const last = out[out.length - 1];
    if (last && last.text === text && t - last.t < 10_000) { last.n++; continue; }
    out.push({ t, text, n: 1 });
  }
  const end = input.durationMs;
  if (prevT !== undefined && end - prevT > IDLE_MS) out.push({ t: prevT, text: `idle ${Math.round((end - prevT) / 1000)}s until the end`, n: 1 });

  let rows = out.map((r) => `${clock(r.t)} ${r.text}${r.n > 1 ? ` (x${r.n})` : ''}`);
  if (rows.length > MAX_LINES) rows = [...rows.slice(0, HEAD_LINES), `... ${rows.length - MAX_LINES} lines omitted ...`, ...rows.slice(-(MAX_LINES - HEAD_LINES))];
  const head = [`duration ${clock(end)} (${Math.round(end)} ms)`, `platform ${scrub(input.platform ?? 'unknown', 20) || 'unknown'}`, ...(gapNote ? [gapNote] : [])];
  return { text: [...head, ...rows].join('\n'), lines: rows.length, durationMs: end };
}
