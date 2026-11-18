import { record } from 'rrweb';
import type { ReplayCtx, ReplayHandle } from './ctx.js';

const FLUSH_MS = 5000, MAX_BYTES = 1_000_000, MAX_PENDING = 20; // raw bytes: a safe proxy for 512 KB gzipped
const CANVAS_FPS = 2, CANVAS_QUALITY = 0.4; // canvas frames: low rate, WebP ~0.4 (~20-60 KB per full-screen frame)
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
/**
 * Top window: merge the iframes that send their events. Framed page: rrweb would post every event to window.parent
 * with targetOrigin '*', so only do it when the parent's origin is explicitly allowed; otherwise record on its own.
 */
export function crossOriginIframes(cfg: ReplayCtx['cfg'], w: Window = window): boolean {
  if (cfg.cross_origin_iframes !== true) return false;
  if (w.parent === w) return true;
  const anc = w.location.ancestorOrigins; // authoritative where supported (Chrome, Safari)
  let parent = anc?.length ? anc[0] : '';
  if (!parent) try { parent = new URL(w.document.referrer).origin; } catch { return false; }
  return (cfg.iframe_parent_origins ?? []).includes(parent);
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
  let buf: any[] = [], size = 0, first = 0, timer = 0, stopFn: (() => void) | undefined, cur = '';
  const pending: { sid: string; seq: number; json: string }[] = [];
  let sending = false, dead = false;

  async function pump() {
    if (sending) return;
    sending = true;
    while (pending.length && !dead) {
      const c = pending[0];
      const st = await ctx.post(c.sid, c.seq, c.json); // retried with backoff by the core; 0 = gave up
      if (st === 403) { stop(); break; } // consent refused server-side (FR-CMP-08)
      if (dead) break;
      const i = pending.indexOf(c); // by identity: beacon() or the MAX_PENDING cap may have removed others meanwhile
      if (i >= 0) pending.splice(i, 1);
    }
    sending = false;
  }
  function cut(): { sid: string; seq: number; json: string } | null {
    if (!buf.length) return null;
    const sid = ctx.sessionId();
    const events = buf;
    buf = []; size = 0;
    const json = JSON.stringify({ distinct_id: ctx.distinctId(), consent: ctx.consent(), first_ts: first, last_ts: events[events.length - 1].timestamp, events });
    if (cur && sid !== cur) setTimeout(() => record.takeFullSnapshot(), 0); // new session needs its own base snapshot
    cur = sid;
    return { sid, seq: ctx.nextSeq(), json };
  }
  function flush() {
    clearTimeout(timer); timer = 0;
    const c = cut();
    if (c) { pending.push(c); if (pending.length > MAX_PENDING) pending.shift(); void pump(); }
  }
  function begin(withCanvas = true) {
    const mask = cfg.mask;
    const canvas = cfg.canvas === true && withCanvas;
    stopFn = record({
      emit(e) {
        if (!buf.length) first = e.timestamp;
        scrubEvent(e, drop);
        buf.push(e);
        size += JSON.stringify(e).length;
        if (size >= MAX_BYTES) flush(); else timer ||= setTimeout(flush, FLUSH_MS) as unknown as number;
      },
      maskAllInputs: mask.all_inputs !== false,
      maskInputOptions: { password: true, email: true, tel: true, text: true, search: true, url: true, number: true, textarea: true, select: true },
      maskTextSelector: ['[data-pt-mask]', 'option', '[contenteditable]:not([contenteditable=false])', mask.text_selector].filter(Boolean).join(','),
      blockSelector: ['[data-pt-block]', mask.block_selector].filter(Boolean).join(','),
      // Canvas as WebP frames, opt-in per project (docs/replay-canvas.md). Blocked canvases ([data-pt-block]) are skipped.
      recordCanvas: canvas,
      sampling: { mousemove: 50, scroll: 150, ...(canvas && { canvas: CANVAS_FPS }) },
      dataURLOptions: canvas ? { type: 'image/webp', quality: CANVAS_QUALITY } : {},
      // The SDK must run in the child too; it then posts its events to the parent instead of uploading them.
      recordCrossOriginIframes: crossOriginIframes(cfg),
      slimDOMOptions: 'all',
      inlineStylesheet: true,
    });
    // record() swallows setup errors and returns undefined (e.g. the canvas worker refused by the site's CSP): retry without canvas.
    if (!stopFn && canvas) begin(false);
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
      for (const p of pending.slice(sending ? 1 : 0)) if (ctx.beacon(p.sid, p.seq, p.json)) pending.splice(pending.indexOf(p), 1);
    },
  };
}
