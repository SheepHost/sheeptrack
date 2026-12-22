import { evaluateFlag, ownValue, type FlagDefinition, type FlagResult } from '@sheeptrack/protocol';

export interface FlagsCtx {
  json(path: string, body?: unknown): Promise<any>;
  id(): string;
  props(): Record<string, unknown>;
  /** Cache read/write (the write is a no-op without analytics consent). */
  load(): string | null;
  save(v: string): void;
  capture(name: string, p: Record<string, unknown>): void;
  key: string; env?: string; pollMs: number; canPost(): boolean;
  /** No flag at all for now (config unknown, strict exempt measurement): defaults only, nothing evaluated, fetched or sent. */
  off(): boolean;
}

/** The server evaluation is redone once every this many polls of the definitions. */
const SERVER_EVERY = 5;

export function createFlags(c: FlagsCtx) {
  let defs: FlagDefinition[] = [], server: Record<string, FlagResult> = {}, timer = 0;
  const subs = new Set<() => void>(), called = new Set<string>();
  const list = (v: unknown): FlagDefinition[] => (Array.isArray(v) ? v.filter((f) => f && typeof f === 'object') : []); // a corrupt cache or answer is never trusted
  try { const s = c.load(); if (s) defs = list(JSON.parse(s)); } catch { /* corrupt cache */ }

  let ticks = 0;
  let seq = 0; // reloads overlap (poll, reset, reload()): only the answer of the latest one is applied, a slow older one must not overwrite it
  async function reload(withServer = true) {
    const me = ++seq; // first: a reload still waiting for an answer is dropped too
    if (c.off()) return; // the poll goes on doing nothing: an onChange() page gets its flags at the first reset() once they are allowed
    const d = await c.json(`/i/v1/flags/definitions?key=${encodeURIComponent(c.key)}${c.env ? `&env=${c.env}` : ''}`);
    if (me !== seq || c.off()) return; // turned off (consent withdrawn) while the definitions were on their way: nothing is posted
    if (Array.isArray(d?.flags)) { defs = list(d.flags); c.save(JSON.stringify(defs)); }
    // server_only flags are never shipped to the browser (SEC-16): ask the evaluation endpoint.
    if (withServer && c.canPost()) {
      const s = await c.json('/i/v1/flags', { api_key: c.key, distinct_id: c.id(), environment: c.env, properties: c.props() });
      if (me !== seq) return;
      if (s?.flags && typeof s.flags === 'object' && !Array.isArray(s.flags)) server = s.flags;
    }
    subs.forEach((f) => { try { f(); } catch { /* a site callback must not break the SDK */ } });
  }
  function start() {
    if (timer || typeof setInterval === 'undefined') return;
    reload().catch(() => {});
    // The definitions come at every tick; the server evaluation (server_only flags: cohorts, ids, e-mail, country) every SERVER_EVERY ticks, so a
    // switched-off flag or a changed membership reaches an open page too without the 3 requests a second the endpoint allows per IP being at risk.
    timer = setInterval(() => document.visibilityState !== 'hidden' && reload(++ticks % SERVER_EVERY === 0).catch(() => {}), c.pollMs) as unknown as number;
  }
  function get(key: string): FlagResult {
    start(); // also while off: the poll then does nothing, and the first reset() once flags are allowed loads them
    if (c.off()) return { enabled: false };
    const d = defs.find((f) => f.key === key);
    const r = d ? evaluateFlag(d, c.id(), c.props()) : ownValue(server, key); // not `server.constructor`
    if (!r) return { enabled: false };
    if (!called.has(key)) { called.add(key); c.capture('$feature_flag_called', { flag: key, enabled: r.enabled, variant: r.variant }); }
    return r;
  }
  return {
    isEnabled: (k: string) => get(k).enabled,
    getVariant: (k: string) => get(k).variant,
    getPayload: (k: string) => get(k).payload,
    reload: () => reload().catch(() => {}),
    onChange(cb: () => void) { start(); subs.add(cb); return () => { subs.delete(cb); }; },
    reset() { called.clear(); if (timer) reload().catch(() => {}); },
  };
}
