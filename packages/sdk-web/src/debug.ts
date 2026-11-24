import { murmur3 } from '@sheeptrack/protocol';
import { cleanUrl, trunc } from './util.js';

type Capture = (name: string, props: Record<string, unknown>) => void;
export interface DebugOpts {
  errors: boolean; network: boolean; vitals: boolean;
  /** Console levels to capture, read on every call: the project's remote config can change them after init. */
  console: () => readonly string[] | false;
  drop: () => string[]; host: string; release?: string;
  /** Called with the fingerprint and type of each captured $error (error clicks). */
  onError?: (e: { fingerprint: string; type: string }) => void;
}
const ID_SEG = /\/(\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?=[/?#]|$)/gi;

/**
 * Error fingerprint without build noise: a bundler renames its output `index-Dk9HfQzL.js` on every build and a minifier
 * renames functions (`at Ut (…)` today, `at e (…)` tomorrow), which would open a new issue per deployment.
 * The server trusts this fingerprint, so the normalisation lives here; mirrored in apps/server/src/ingest/ingest.lib.ts
 * (used when an event carries no fingerprint): keep both in sync.
 */
const isHashToken = (t: string): boolean => {
  if (/^[0-9a-f]{8,}$/.test(t)) return true; // lowercase hex digest (webpack contenthash, 8+)
  if (/^\d{8,}$/.test(t)) return true; // timestamp / build number
  if (t.length >= 6 && /^[A-Za-z0-9_]+$/.test(t) && /\d/.test(t) && /[A-Za-z]/.test(t)) return true; // webpack short hash, rollup/vite/esbuild base64url or base36 hash
  // No digit at all (~1 rollup/vite hash in 4; those are exactly 8 chars): mixed case that is not a camelCase / PascalCase word.
  return t.length === 8 && /^[A-Za-z_]+$/.test(t) && /[a-z]/.test(t) && /[A-Z]/.test(t) && !/^[A-Z]?[a-z]+(?:[A-Z][a-z]+)*$/.test(t);
};

/** A base64url hash (Vite/Rollup, 8 chars) can itself contain `-`, which would otherwise split it into two harmless-looking tokens. */
const dashedHash = (t: string) => t.includes('-') && isHashToken(t.replace(/-/g, '_'));
const stripHash = (p: string): string =>
  p.length === 8 && dashedHash(p) ? '' : p.length > 9 && p[p.length - 9] === '-' && dashedHash(p.slice(-8)) ? p.slice(0, -9) : p;

/** Normalises a URL or path: no origin, no query/hash, no `:line:col`, build hashes removed from the file name and hex/number-only directories. */
function normalizeLocation(loc: string): string {
  const path = loc.replace(/:\d+(?::\d+)?$/, '').replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, '').replace(/[?#].*$/, '');
  const segs = path.split('/');
  const last = segs.length - 1;
  return segs.map((seg, i) => {
    if (i < last) return /^(?:[0-9a-f]{8,}|\d{8,})$/i.test(seg) ? 'H' : seg;
    const parts = seg.split('.');
    const ext = parts.length > 1 ? parts.pop()! : null;
    const stem = parts.map((p) => stripHash(p).split('-').filter((t) => t && !isHashToken(t)).join('-')).filter(Boolean).join('.');
    return ext === null ? stem : `${stem}.${ext}`;
  }).join('/');
}

/** Minified identifiers are 1-3 characters long (`e`, `Ut`, `$e_`); such a name differs from one build to the next. */
const MINIFIED_NAME = /^[A-Za-z_$][\w$]{0,2}$/;
const normalizeFunctionName = (fn: string): string =>
  fn.replace(/^(?:async|new)\s+/, '').split('.').map((p) => (MINIFIED_NAME.test(p) ? '?' : p)).join('.');

/** One stack-trace line (V8 `at fn (url:1:2)`, Firefox/Safari `fn@url:1:2`, Dart `#0 fn (url:1:2)`) as `function|path`; '' if it is not a frame. */
export function normalizeStackFrame(line: string): string {
  const l = line.trim();
  let m = /^(?:at\s+|#\d+\s+)(?:async\s+)?(?:(.+?)\s+\()?(.+?)\)?$/.exec(l);
  if (!m) m = /^([^\s@]*)@(\S.*)$/.exec(l);
  return m ? `${normalizeFunctionName(m[1] ?? '')}|${normalizeLocation(m[2])}` : '';
}

/** The first `max` frame lines of a stack (the `Type: message` header and anything not shaped like a frame are skipped). */
export function stackFrames(stack: string, max: number): string[] {
  const out: string[] = [];
  for (const l of stack.split('\n')) {
    const f = normalizeStackFrame(l);
    if (f) { out.push(f); if (out.length >= max) break; }
  }
  return out;
}

/** Error message without what varies between occurrences or builds: numbers, hex addresses, URL origin/query and bundle hashes. */
export function normalizeErrorMessage(message: string): string {
  return message
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s)'"]*[^\s)'".,;:!?]/gi, (u) => normalizeLocation(u))
    .replace(/\b0x[0-9a-f]+\b/gi, 'X')
    .replace(/\d+/g, '0');
}

/** Returns `syncConsole`, to call when the console levels may have changed (remote config loaded). */
export function installDebug(capture: Capture, o: DebugOpts, onNav: (cb: () => void) => void): () => void {
  /** Free text (error messages, stacks, console output) with credentials and sensitive query parameters removed from the URLs it mentions. */
  const urls = (t: string): string => {
    const names = o.drop().map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
    // Absolute URLs: full cleanUrl (userinfo, hash, decoded param names), keeping the :line:col suffix.
    const abs = (x: string) => x.replace(/https?:\/\/[^\s)'"]+/gi, (m) => { const [, u, pos = ''] = m.match(/^(.*?)(:\d+:\d+)?$/)!; return cleanUrl(u, o.drop()) + pos; });
    // Relative URLs and leftovers: redact any sensitive name=value pair.
    // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- names are regex-escaped above (config-supplied parameter names)
    const redact = (x: string) => (names ? x.replace(new RegExp(`([?&;#]|%3[bf]|%26|%23)(${names})(=|%3d)(?:%(?!26|23|3b)[0-9a-f]{2}|(?!:\\d+:\\d+(?:$|[\\s)]))[^&\\s)'"#%])*`, 'gi'), '$1$2$3[redacted]') : x);
    // Redact before and after cleanUrl (re-serialization re-encodes); also matches %-encoded separators.
    return redact(abs(redact(t)));
  };
  if (o.errors) {
    let seen = 0;
    const err = (type: string, message: string, stack = '', filename?: string) => {
      if (seen++ >= 20) return;
      const fingerprint = murmur3([type, normalizeErrorMessage(message), ...stackFrames(stack, 3)].join('|')).toString(16);
      o.onError?.({ fingerprint, type });
      capture('$error', { message: trunc(urls(message), 500), stack: trunc(urls(stack), 4000), type, fingerprint, release: o.release, filename: filename && cleanUrl(filename, o.drop()) });
    };
    addEventListener('error', (e) => err(e.error?.name || 'Error', e.message, e.error?.stack, e.filename));
    addEventListener('unhandledrejection', (e) => {
      const r = e.reason;
      err(r?.name || 'UnhandledRejection', r?.message ?? String(r), r?.stack);
    });
  }

  if (o.network) {
    let n = 0;
    const rec = (method: string, raw: string, status: number, t0: number, len?: string | null) => {
      if (n >= 200 || raw.startsWith(o.host)) return;
      n++;
      const url = cleanUrl(raw, o.drop()).replace(ID_SEG, '/:id');
      const size = len ? Number(len) : NaN; // Content-Length: 0 is a known size; missing or invalid is not
      capture('$network', { method, url, status, duration_ms: Math.round(performance.now() - t0), size: size >= 0 ? size : undefined });
    };
    const f = window.fetch;
    if (f) window.fetch = function (this: unknown, input: RequestInfo | URL, init?: RequestInit) {
      const t0 = performance.now();
      const m = (init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
      const u = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      return f.call(this, input, init).then((r) => { rec(m, u, r.status, t0, r.headers?.get('content-length')); return r; }, (e) => { rec(m, u, 0, t0); throw e; });
    };
    const open = XMLHttpRequest.prototype.open;
    const ends = new WeakMap<XMLHttpRequest, () => void>(); // one listener per request: an app may reuse an XHR
    XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: any[]) {
      const t0 = performance.now();
      const end = () => { this.removeEventListener('loadend', end); rec(method.toUpperCase(), String(url), this.status, t0, this.status ? this.getResponseHeader('content-length') : null); };
      const prev = ends.get(this);
      if (prev) this.removeEventListener('loadend', prev);
      ends.set(this, end);
      this.addEventListener('loadend', end);
      return (open as any).call(this, method, url, ...rest);
    } as typeof open;
  }

  // Console: a level is wrapped the first time it is wanted (never before: wrapping changes devtools call sites),
  // and each call checks the current levels, so a remote config can narrow or widen them after init.
  let n = 0;
  const wrapped = new Set<string>();
  const syncConsole = () => {
    for (const level of o.console() || []) {
      if (wrapped.has(level) || typeof (console as any)[level] !== 'function') continue;
      wrapped.add(level);
      const orig = (console as any)[level] as (...a: unknown[]) => void;
      (console as any)[level] = (...a: unknown[]) => {
        orig.apply(console, a);
        if ((o.console() || []).includes(level) && n++ < 100) capture('$console', { level, message: trunc(urls(a.map((x) => (typeof x === 'string' ? x : x instanceof Error ? x.message : safe(x))).join(' ')), 500) });
      };
    }
  };
  syncConsole();

  if (o.vitals && typeof PerformanceObserver !== 'undefined') vitals(capture, onNav);
  return syncConsole;
}

const safe = (x: unknown) => { try { return JSON.stringify(x); } catch { return String(x); } };

function vitals(capture: Capture, onNav: (cb: () => void) => void) {
  let lcp: number | undefined, cls = 0, win = 0, last = 0, first = 0, inp: number[] = [], count = 0;
  const obs = (type: string, cb: (e: any) => void, opt: object = {}) => {
    try { new PerformanceObserver((l) => l.getEntries().forEach(cb)).observe({ type, buffered: true, ...opt }); } catch { /* unsupported */ }
  };
  obs('largest-contentful-paint', (e) => { lcp = e.startTime; });
  obs('layout-shift', (e) => {
    if (e.hadRecentInput) return;
    if (win && e.startTime - last < 1000 && e.startTime - first < 5000) win += e.value; else { win = e.value; first = e.startTime; }
    last = e.startTime; cls = Math.max(cls, win);
  });
  const ids = new Set<number>();
  obs('event', (e) => {
    if (!e.interactionId) return;
    if (!ids.has(e.interactionId)) { ids.add(e.interactionId); count++; }
    inp = [...inp, e.duration].sort((a, b) => b - a).slice(0, 10);
  }, { durationThreshold: 40 });

  const report = () => {
    const v = { lcp: lcp && Math.round(lcp), inp: inp.length ? inp[Math.min(9, Math.floor(count / 50))] : undefined, cls: cls ? +cls.toFixed(4) : undefined };
    if (v.lcp !== undefined || v.inp !== undefined || v.cls !== undefined) capture('$web_vitals', v);
    cls = win = 0; inp = []; count = 0; ids.clear(); lcp = undefined; // a SPA route starts a fresh measurement
  };
  addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && report());
  onNav(report);
}
