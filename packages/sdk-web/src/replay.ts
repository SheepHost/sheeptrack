import { record } from 'rrweb';
import type { ReplayCtx, ReplayHandle } from './ctx.js';
import { pack } from './util.js';

const FLUSH_MS = 5000, MAX_PENDING = 20;
/** A full snapshot every 2 min: the player seeks from the last one instead of replaying the session from its start. */
export const CHECKOUT_MS = 120_000;
/**
 * Chunk cut: when its estimated size on the wire (raw size × last gzip ratio) reaches WIRE_BYTES, or its raw size reaches RAW_BYTES
 * (the server inflates at most 8 MiB and accepts at most 2 MiB on the wire). Without CompressionStream the ratio stays 1: 1 MB raw.
 */
const WIRE_BYTES = 1_000_000, RAW_BYTES = 2_000_000;
type Chunk = { sid: string; seq: number; body: string | Blob; ready: Promise<unknown> };
const SENSITIVE_ATTR = /token|secret|password|passwd|email|auth|csrf|nonce|card/i;
const URL_ATTR = new Set(['href', 'src', 'action', 'poster', 'srcset']);

/** Strips what rrweb leaves in snapshots: sensitive attributes, credentials/params in URLs, input values. */
function scrub(n: any, drop: string[]) {
  if (!n || typeof n !== 'object') return;
  const a = n.attributes;
  if (a) {
    for (const k of Object.keys(a)) {
      const v = a[k];
      if (typeof v !== 'string') continue;
      if (SENSITIVE_ATTR.test(k) || ((n.tagName === 'input' || n.tagName === 'textarea') && k === 'value')) a[k] = '*'.repeat(Math.min(v.length, 8));
      else if (k === 'srcset') a[k] = cleanSrcset(v, drop);
      else if (URL_ATTR.has(k) && !v.startsWith('data:')) a[k] = clean(v, drop);
    }
  }
  n.childNodes?.forEach((c: any) => scrub(c, drop));
}
function clean(u: string, drop: string[]) {
  try {
    const x = new URL(u, location.href);
    x.username = x.password = '';
    for (const k of [...x.searchParams.keys()]) if (drop.includes(k.toLowerCase())) x.searchParams.delete(k);
    x.hash = '';
    return x.href; // absolute: the player replays on another origin, where a relative URL would not resolve
  } catch { return u; }
}
/** srcset parsed as the HTML spec does (URL up to whitespace, descriptors up to the next comma, with or without a space), each URL cleaned. */
export function cleanSrcset(v: string, drop: string[]): string {
  const out: string[] = [];
  let rest = v.replace(/^[\s,]+/, '');
  while (rest) {
    let url = /^\S+/.exec(rest)![0], desc = '';
    rest = rest.slice(url.length);
    if (/,$/.test(url)) url = url.replace(/,+$/, ''); // "a.webp," ends the candidate
    else { const d = /^[^,]*/.exec(rest)![0]; desc = d.trim(); rest = rest.slice(d.length); }
    rest = rest.replace(/^[\s,]+/, '');
    out.push([url.startsWith('data:') ? url : clean(url, drop), desc].filter(Boolean).join(' '));
  }
  return out.join(', ');
}
function scrubEvent(e: any, drop: string[]) {
  const d = e.data;
  if (e.type === 4 && typeof d?.href === 'string') d.href = clean(d.href, drop);
  else if (e.type === 2) scrub(d?.node, drop);
  else if (e.type === 3 && d) {
    d.adds?.forEach((m: any) => scrub(m.node, drop));
    d.attributes?.forEach((m: any) => scrub({ attributes: m.attributes }, drop));
  }
  return e;
}

export function start(ctx: ReplayCtx): ReplayHandle {
  const { cfg } = ctx;
  const drop = ctx.dropParams;
  let buf: any[] = [], size = 0, first = 0, timer = 0, stopFn: (() => void) | undefined, cur = '', ratio = 1;
  const pending: Chunk[] = [];
  let sending = false, dead = false;

  async function pump() {
    if (sending) return;
    sending = true;
    while (pending.length && !dead) {
      const c = pending[0];
      await c.ready; // gzip done (or failed: the JSON is sent as is)
      if (dead) break;
      if (!pending.includes(c)) continue; // sent by beacon() meanwhile
      const st = await ctx.post(c.sid, c.seq, c.body); // retried with backoff by the core; 0 = gave up
      if (st === 403) { stop(); break; } // consent refused server-side (FR-CMP-08)
      if (dead) break;
      const i = pending.indexOf(c); // by identity: beacon() or the MAX_PENDING cap may have removed others meanwhile
      if (i >= 0) pending.splice(i, 1);
    }
    sending = false;
  }
  function cut(): Chunk | null {
    if (!buf.length) return null;
    const sid = ctx.sessionId();
    const events = buf;
    buf = []; size = 0;
    const json = JSON.stringify({ distinct_id: ctx.distinctId(), consent: ctx.consent(), first_ts: first, last_ts: events[events.length - 1].timestamp, events });
    if (cur && sid !== cur) setTimeout(() => record.takeFullSnapshot(), 0); // new session needs its own base snapshot
    cur = sid;
    const c: Chunk = { sid, seq: ctx.nextSeq(), body: json, ready: Promise.resolve() };
    // Compressed off the hot path; until then (e.g. a beacon at pagehide) the chunk goes out as plain JSON.
    c.ready = pack(json).then((b) => { c.body = b; ratio = Math.min(1, Math.max(0.02, b.size / json.length)); }, () => {});
    return c;
  }
  function flush() {
    clearTimeout(timer); timer = 0;
    const c = cut();
    if (c) { pending.push(c); if (pending.length > MAX_PENDING) pending.shift(); void pump(); }
  }
  function begin() {
    const mask = cfg.mask;
    stopFn = record({
      emit(e) {
        if (!buf.length) first = e.timestamp;
        scrubEvent(e, drop);
        buf.push(e);
        size += JSON.stringify(e).length;
        if (size >= RAW_BYTES || size * ratio >= WIRE_BYTES) flush(); else timer ||= setTimeout(flush, FLUSH_MS) as unknown as number;
      },
      maskAllInputs: mask.all_inputs !== false,
      maskInputOptions: { password: true, email: true, tel: true, text: true, search: true, url: true, number: true, textarea: true, select: true },
      maskTextSelector: ['[data-pt-mask]', 'option', '[contenteditable]:not([contenteditable=false])', mask.text_selector].filter(Boolean).join(','),
      blockSelector: ['[data-pt-block]', mask.block_selector].filter(Boolean).join(','),
      recordCanvas: false, // the player cannot replay canvas (needs allow-scripts)
      sampling: { mousemove: 50, scroll: 150 },
      checkoutEveryNms: CHECKOUT_MS,
      slimDOMOptions: 'all',
      inlineStylesheet: true,
    });
  }
  /** Consent withdrawn or refused: discard everything, send nothing. */
  function stop() { stopFn?.(); stopFn = undefined; dead = true; clearTimeout(timer); timer = 0; buf = []; size = 0; pending.length = 0; }
  begin();
  return {
    stop,
    pause() { stopFn?.(); stopFn = undefined; flush(); }, // user pause keeps what was recorded
    resume() { if (!stopFn && !dead) begin(); },
    beacon() { // hidden/pagehide: ship the current buffer and anything still unacknowledged
      if (dead) return;
      const c = cut();
      if (c) pending.push(c);
      // A refused beacon (> ~64 KB, e.g. a full snapshot) stays queued; the chunk being POSTed is left to pump().
      for (const p of pending.slice(sending ? 1 : 0)) if (ctx.beacon(p.sid, p.seq, p.body)) pending.splice(pending.indexOf(p), 1);
    },
  };
}
