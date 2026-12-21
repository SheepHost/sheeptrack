import { bucket, cleanUrl, redactText, trunc } from './util.js';

type Capture = (name: string, props: Record<string, unknown>) => void;
export interface DebugOpts {
  errors: boolean; network: boolean; vitals: boolean;
  /** Console levels to capture, read on every call: the project's remote config can change them after init. */
  console: () => readonly string[] | false;
  drop: () => string[]; host: string; release?: string;
  /** Called with the fingerprint and type of each captured $error (error clicks). */
  onError?: (e: { fingerprint?: string; type: string }) => void;
}
/** A path segment that is an identifier or a credential: numbers, UUIDs, long hex, JWTs, e-mail addresses, and opaque tokens (letters and digits mixed, or very long). */
const isId = (s: string) => {
  try { s = decodeURIComponent(s); } catch { /* keep it as is */ }
  return /^\d+$/.test(s) || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s) || /^[0-9a-f]{16,}$/i.test(s) || /^eyJ/.test(s) || s.includes('@')
    || (/^[\w-]{8,}$/.test(s) && /\d/.test(s) && /[a-z]/i.test(s)) || /^[\w-]{24,}$/.test(s);
};
/** The path of an absolute URL with its identifying segments replaced by ':id' (query and hash kept). */
const idless = (href: string) => { if (!href) return href; const x = new URL(href); x.pathname = x.pathname.split('/').map((s) => (s && isId(s) ? ':id' : s)).join('/'); return x.href; };

/** Returns `syncConsole`, to call when the console levels may have changed (remote config loaded). */
export function installDebug(capture: Capture, o: DebugOpts, onNav: (cb: () => void) => void): () => void {
  /** Free text (error messages, stacks, console output) with credentials and sensitive query parameters removed from the URLs it mentions. */
  const urls = (t: string): string => {
    // Config-supplied names plus the pre-signed URL families (X-Amz-*, X-Goog-*), which cleanUrl drops from absolute URLs only.
    const names = [...o.drop().map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), 'x-(?:amz|goog)-[\\w-]+'].join('|');
    // Absolute URLs: full cleanUrl (userinfo, hash, decoded param names), keeping the :line:col suffix.
    const abs = (x: string) => x.replace(/https?:\/\/[^\s)'"]+/gi, (m) => { const [, u, pos = ''] = m.match(/^(.*?)(:\d+:\d+)?$/)!; return cleanUrl(u, o.drop()) + pos; });
    // Relative URLs and leftovers: redact any sensitive name=value pair.
    // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- names are regex-escaped above (config-supplied parameter names)
    const redact = (x: string) => x.replace(new RegExp(`([?&;#]|%3[bf]|%26|%23)(${names})(=|%3d)(?:%(?!26|23|3b)[0-9a-f]{2}|(?!:\\d+:\\d+(?:$|[\\s)]))[^&\\s)'"#%])*`, 'gi'), '$1$2$3[redacted]');
    // Redact before and after cleanUrl (re-serialization re-encodes); also matches %-encoded separators.
    return redactText(redact(abs(redact(t))));
  };
  if (o.errors) {
    const errOk = bucket(20, 3e4);
    const err = async (type_: unknown, message: unknown, stack: unknown = '', filename?: string) => { try {
      if (!errOk()) return;
      const type = trunc(type_, 100), msg = trunc(message, 500), stk = trunc(stack, 4000); // same caps as the server: see the note on the fingerprint
      // The fingerprint code loads on the first error only. If that file cannot be fetched the event goes without one: the server computes its own.
      const fingerprint = await import('./fingerprint.js').then((m) => m.fingerprint(type, msg, stk), () => undefined);
      o.onError?.({ fingerprint, type });
      capture('$error', { message: trunc(urls(msg), 500), stack: trunc(urls(stk), 4000), type, fingerprint, release: o.release, filename: filename && cleanUrl(filename, o.drop()) });
    } catch { /* the SDK's own failure must not become an error of the page */ } };
    // The error's own message: Chrome prefixes the event's with "Uncaught TypeError: ", which repeated the type and split one bug by browser.
    addEventListener('error', (e) => err(e.error?.name || 'Error', e.error?.message || String(e.message ?? '').replace(/^Uncaught /, ''), e.error?.stack, e.filename));
    addEventListener('unhandledrejection', (e) => {
      const r = e.reason;
      err(r?.name || 'UnhandledRejection', r?.message ?? safe(r), r?.stack); // String(r) throws on a null-prototype object
    });
  }

  if (o.network) {
    const netOk = bucket(200, 5e3);
    const rec = (method: string, raw: string, status: number, t0: number, len?: () => string | null | undefined) => { try {
      if (raw.startsWith(o.host) || !netOk()) return;
      const url = idless(cleanUrl(raw, o.drop()));
      const l = len?.(), size = l ? Number(l) : Number.NaN; // Content-Length: 0 is a known size; missing or invalid is not
      capture('$network', { method, url, status, duration_ms: Math.round(performance.now() - t0), size: size >= 0 ? size : undefined });
    } catch { /* never reaches the host's request */ } };
    const f = window.fetch;
    if (f) window.fetch = function (this: unknown, input: RequestInfo | URL, init?: RequestInit) {
      let m = 'GET', u = '';
      const t0 = performance.now();
      try { m = (init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase(); u = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url; } catch { /* odd input: the original reports it */ }
      return f.call(this, input, init).then((r) => { rec(m, u, r.status, t0, () => r.headers?.get('content-length')); return r; }, (e) => { rec(m, u, 0, t0); throw e; });
    };
    const open = XMLHttpRequest.prototype.open;
    const ends = new WeakMap<XMLHttpRequest, () => void>(); // one listener per request: an app may reuse an XHR
    XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: any[]) {
      const t0 = performance.now();
      const end = () => { this.removeEventListener('loadend', end); rec(String(method).toUpperCase(), String(url), this.status, t0, () => (this.status ? this.getResponseHeader('content-length') : null)); };
      const prev = ends.get(this);
      if (prev) this.removeEventListener('loadend', prev);
      ends.set(this, end);
      this.addEventListener('loadend', end);
      return (open as any).call(this, method, url, ...rest);
    } as typeof open;
  }

  // Console: a level is wrapped the first time it is wanted (never before: wrapping changes devtools call sites),
  // and each call checks the current levels, so a remote config can narrow or widen them after init.
  const conOk = bucket(100, 1e4);
  const wrapped = new Set<string>();
  const syncConsole = () => {
    for (const level of o.console() || []) {
      if (wrapped.has(level) || typeof (console as any)[level] !== 'function') continue;
      wrapped.add(level);
      const orig = (console as any)[level] as (...a: unknown[]) => void;
      (console as any)[level] = (...a: unknown[]) => {
        orig.apply(console, a);
        try { if ((o.console() || []).includes(level) && conOk()) capture('$console', { level, message: trunc(urls(trunc(a.map((x) => (typeof x === 'string' ? x : x instanceof Error ? x.message : safe(x))).join(' '), 2000)), 500) }); } catch { /* the message could not be built */ }
      };
    }
  };
  syncConsole();

  if (o.vitals && typeof PerformanceObserver !== 'undefined') vitals(capture, onNav);
  return syncConsole;
}

const safe = (x: unknown) => { try { return JSON.stringify(x); } catch { try { return String(x); } catch { return '[unprintable]'; } } };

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
