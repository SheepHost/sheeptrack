import { evaluateFlag, type FlagDefinition, type FlagResult } from '@sheeptrack/protocol';

export interface FlagsCtx {
  json(path: string, body?: unknown): Promise<any>;
  id(): string;
  props(): Record<string, unknown>;
  /** Cache read/write (the write is a no-op without analytics consent). */
  load(): string | null;
  save(v: string): void;
  capture(name: string, p: Record<string, unknown>): void;
  key: string; env?: string; pollMs: number; canPost(): boolean;
}

export function createFlags(c: FlagsCtx) {
  let defs: FlagDefinition[] = [], server: Record<string, FlagResult> = {}, timer = 0;
  const subs = new Set<() => void>(), called = new Set<string>();
  try { const s = c.load(); if (s) defs = JSON.parse(s); } catch { /* corrupt cache */ }

  async function reload(withServer = true) {
    const d = await c.json(`/i/v1/flags/definitions?key=${encodeURIComponent(c.key)}${c.env ? `&env=${c.env}` : ''}`);
    if (d?.flags) { defs = d.flags; c.save(JSON.stringify(defs)); }
    // server_only flags are never shipped to the browser (SEC-16): ask the evaluation endpoint.
    if (withServer && c.canPost()) {
      const s = await c.json('/i/v1/flags', { api_key: c.key, distinct_id: c.id(), environment: c.env, properties: c.props() });
      if (s?.flags) server = s.flags;
    }
    subs.forEach((f) => f());
  }
  function start() {
    if (timer || typeof setInterval === 'undefined') return;
    reload();
    timer = setInterval(() => document.visibilityState !== 'hidden' && reload(false), c.pollMs) as unknown as number;
  }
  function get(key: string): FlagResult {
    start();
    const d = defs.find((f) => f.key === key);
    const r = d ? evaluateFlag(d, c.id(), c.props()) : server[key];
    if (!r) return { enabled: false };
    if (!called.has(key)) { called.add(key); c.capture('$feature_flag_called', { flag: key, enabled: r.enabled, variant: r.variant }); }
    return r;
  }
  return {
    isEnabled: (k: string) => get(k).enabled,
    getVariant: (k: string) => get(k).variant,
    getPayload: (k: string) => get(k).payload,
    reload: () => reload(),
    onChange(cb: () => void) { start(); subs.add(cb); return () => { subs.delete(cb); }; },
    reset() { called.clear(); if (timer) reload(); },
  };
}
