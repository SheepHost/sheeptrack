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

/** Free text (error and console messages, labels): personal data replaced by placeholders, length bounded. */
export function scrub(text: unknown, max = 160): string {
  if (typeof text !== 'string') return '';
  return text
    .replace(EMAIL, '[email]').replace(UUID, '[id]').replace(LONG_HEX, '[id]').replace(TOKEN, '[token]')
    .replace(IPV4, '[ip]').replace(DIGITS, '[number]')
    .replace(/\s+/g, ' ').trim().slice(0, max);
}

const ID_SEGMENT = /^(\d+|[0-9a-f]{8,}|[0-9a-f-]{36}|[A-Za-z0-9_-]{20,}|.*@.*)$/i;

/** URL reduced to host + path: no query string, no fragment, no credentials, id-like segments replaced by :id. */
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
  const segs = path.split('/').map((s) => {
    let d = s;
    try { d = decodeURIComponent(s); } catch { /* keep raw */ }
    return ID_SEGMENT.test(d) ? ':id' : scrub(d, 60);
  });
  return `${host}${segs.join('/') || '/'}`.slice(0, 160);
}

/** CSS selector: ids and attribute values that look like identifiers are replaced, length bounded. */
export function cleanSelector(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return scrub(raw.replace(/#[\w-]*\d{3,}[\w-]*/g, '#[id]').replace(/\[([\w-]+)=["']?[^\]"']*["']?\]/g, '[$1]'), 120);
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
    case '$error': return `ERROR ${scrub(p.type ?? p.name, 40)}: ${scrub(p.message)}`.trim();
    case '$network': {
      const status = num(p.status) ?? 0;
      if (status > 0 && status < 400) return null; // successful requests are noise
      return `REQUEST FAILED ${scrub(p.method, 8).toUpperCase() || 'GET'} ${cleanUrl(p.url)} -> ${status || 'network error'}`;
    }
    case '$console': {
      const level = str(p.level);
      return level === 'error' || level === 'warn' ? `console.${level} ${scrub(p.message)}` : null;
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
