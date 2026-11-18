// Compact, anonymised chronology of a session, the only thing the model sees (no video, no DOM, no identifiers).
// Pure functions: unit-tested in timeline.test.ts.

export interface TimelineInput {
  /** Epoch ms the offsets are relative to: first replay chunk (player time 0), else the session start. */
  origin: number;
  durationMs: number;
  platform?: string | null;
  events: { ts: Date | string; name: string; props: unknown }[];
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

/** Identifier shapes (e-mails, ids, tokens, IPs, long numbers) replaced by placeholders; the rest of the text is unchanged. */
export function redact(text: string): string {
  return text
    .replace(EMAIL, '[email]').replace(UUID, '[id]').replace(LONG_HEX, '[id]').replace(TOKEN, '[token]')
    .replace(IPV4, '[ip]').replace(DIGITS, '[number]');
}

/** Short free text (screen and event names, labels): personal data replaced by placeholders, length bounded. */
export function scrub(text: unknown, max = 160): string {
  if (typeof text !== 'string') return '';
  return redact(text).replace(/\s+/g, ' ').trim().slice(0, max);
}

// Path segments: the first one is kept when it reads as a plain lowercase word (section name: /checkout, /docs), the
// next ones only when they are in this list of common route words. Anything else (a username, a slug, a record id)
// becomes :param. Segments are never sent raw: /patients/alice gives /patients/:param.
const FIRST_SEGMENT = /^[a-z][a-z-]{0,23}$/;
const ROUTE_WORDS = new Set([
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

/** URL reduced to host + route template: no query string, fragment or credentials, unknown segments replaced by :param. */
export function cleanUrl(raw: unknown): string {
  if (typeof raw !== 'string' || !raw) return '';
  let host = '', path = raw;
  try {
    const u = new URL(raw, 'http://relative.invalid');
    host = u.host === 'relative.invalid' ? '' : u.host;
    path = u.pathname;
  } catch {
    path = raw.split(/[?#]/)[0];
  }
  const segs = path.split('/').map((s, i) => {
    if (i === 0 || s === '') return s;
    let d = s;
    try { d = decodeURIComponent(s); } catch { /* keep raw */ }
    if (ROUTE_WORDS.has(d.toLowerCase())) return d.toLowerCase();
    return i === 1 && FIRST_SEGMENT.test(d) ? d : ':param';
  });
  return `${host}${segs.join('/') || '/'}`.slice(0, 160);
}

// Attributes whose name says what the element is (not who it is about); their value is kept only when it is a plain word.
const SEMANTIC_ATTR = /^(role|type|data-pt-[a-z-]+)$/;
const PLAIN_VALUE = /^[a-z][a-z-]{0,23}$/;

/** CSS selector reduced to tags and semantic attributes ([role], [type], [data-pt-*]): ids, classes and other attributes
 *  are dropped, since any of them can carry a name or an account handle (button#alice). */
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
      attrs.push(v && PLAIN_VALUE.test(v) ? `[${name}=${v}]` : `[${name}]`);
    }
    return (tag || (attrs.length ? '' : '*')) + attrs.join('');
  });
  return out.join(' ').slice(0, 120);
}

// Error and console messages can repeat what the visitor typed (a display name, an address). Only the error type and the
// first plain words up to the first one that is not a lowercase word (or a capitalised first word) are kept, quoted
// parts removed: "Cannot read properties of undefined (reading 'x')" gives "Cannot read properties of undefined".
const ERROR_TYPE = /^[A-Z][A-Za-z]{0,30}(Error|Exception)$/;
const GIST_WORDS = 6;

/** Type of a recorded error (TypeError, NetworkError...), or "Error" when it does not look like one. */
export function errorType(v: unknown): string {
  return typeof v === 'string' && ERROR_TYPE.test(v.trim()) ? v.trim() : 'Error';
}

/** First plain words of a message, without quoted parts, identifiers, numbers or anything after them. */
export function messageGist(text: unknown): string {
  if (typeof text !== 'string') return '';
  const unquoted = text.replace(/(["'`]).*?\1/g, ' ').replace(/[([{].*$/, ' ');
  const words: string[] = [];
  for (const w of unquoted.split(/\s+/).filter(Boolean)) {
    const bare = w.replace(/[.,;:!?]+$/, '');
    const ok = words.length === 0 ? /^[A-Za-z][a-z]{0,19}$/.test(bare) : /^[a-z]{1,20}$/.test(bare);
    if (!ok || words.length >= GIST_WORDS) break;
    words.push(bare);
    if (bare !== w) break; // punctuation ends the first clause
  }
  return words.join(' ');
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
  for (const e of input.events) {
    const t = Math.max(0, Date.parse(String(e.ts instanceof Date ? e.ts.toISOString() : e.ts)) - input.origin);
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
  const head = [`duration ${clock(end)} (${Math.round(end)} ms)`, `platform ${scrub(input.platform ?? 'unknown', 20) || 'unknown'}`];
  return { text: [...head, ...rows].join('\n'), lines: rows.length, durationMs: end };
}
