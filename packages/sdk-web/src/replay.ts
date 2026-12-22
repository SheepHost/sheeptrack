import { record } from 'rrweb';
import type { ReplayCtx, ReplayHandle } from './ctx.js';
import { pack, redactCss, sensitiveValue } from './util.js';

const FLUSH_MS = 5000, MAX_PENDING = 20;
/**
 * A full snapshot at most every 2 min: the player seeks from the last one instead of replaying the session from its start.
 * rrweb checks the delay on each incremental event, so an idle page gets its checkpoint with its next event, not on a clock
 * (nothing happened in between: the seek has nothing to replay there).
 */
export const CHECKOUT_MS = 120_000;
/**
 * Chunk cut: when its estimated size on the wire (raw size × last gzip ratio) reaches WIRE_BYTES, or its raw size reaches RAW_BYTES
 * (the server inflates at most 8 MiB and accepts at most 2 MiB on the wire). Without CompressionStream the ratio stays 1: 1 MB raw.
 */
const WIRE_BYTES = 1_000_000, RAW_BYTES = 2_000_000;
type Chunk = { sid: string; seq: number; body: string | Blob; ready: Promise<unknown> };
const CANVAS_FPS = 2, CANVAS_QUALITY = 0.4; // canvas frames: low rate, WebP ~0.4 (~20-60 KB per full-screen frame)
const SENSITIVE_ATTR = /token|secret|password|passwd|email|auth|csrf|nonce|card/i;
/** Pre-signed URL parameters (AWS S3 / GCS): the signature and the temporary credentials travel in the query string, whatever the project's own list says. */
const SIGNED_URL_PARAM = /^x-(amz|goog)-/i;
/** Buttons drawn by an <input>: their value is a label of the page, not something the visitor typed. */
const BUTTON = /^(submit|button|reset)$/i;
const URL_ATTR = new Set(['href', 'src', 'action', 'poster', 'srcset', 'data-src', 'data-srcset']); // data-* = lazy-loaded media, often pre-signed

const stars = (v: string) => '*'.repeat(Math.min(v.length, 8));
/** Tells whether the text of a recorded node (rrweb id) is masked; anything but `false` hides a button label. */
type Masked = (id: number) => boolean;
/**
 * A button label is text of the page, so it follows the text mask, on the element or an ancestor (across shadow roots and same-origin
 * iframes, like rrweb's own text masking). A node that is unknown or no longer in the page is masked.
 */
const maskedBy = (selector: string): Masked => (id) => {
  let el = record.mirror.getNode(id) as any;
  if (!el?.isConnected) return true;
  try {
    while (el) {
      if (el.closest(selector)) return true;
      const root = el.getRootNode();
      el = root.host ?? root.defaultView?.frameElement;
    }
    return false;
  } catch { return true; }
};
/** Whether the node is an <input> button (also when it is not found: it could be one). */
const buttonNode = (id: number) => { const el = record.mirror.getNode(id) as any; return !el || (el.tagName === 'INPUT' && BUTTON.test(el.type)); };

/** Strips what rrweb leaves in snapshots: sensitive attributes, credentials/params in URLs, input values. */
function scrub(n: any, drop: string[], masked: Masked) {
  if (!n || typeof n !== 'object') return;
  const a = n.attributes;
  if (a) {
    for (const k of Object.keys(a)) {
      const v = a[k];
      // A style changed by the page arrives as { property: value } or { property: [value, priority] }.
      if (k === 'style' && v && typeof v === 'object') for (const p of Object.keys(v)) { if (typeof v[p] === 'string') v[p] = redactCss(v[p]); else if (typeof v[p]?.[0] === 'string') v[p][0] = redactCss(v[p][0]); }
      if (typeof v !== 'string') continue;
      // CSS (rrweb's inlined stylesheet, an inline style): masking the whole value for an "x@2x.png" would drop every rule (#79), so only addresses and JWTs are replaced.
      if (k === '_cssText' || k === 'style') { a[k] = redactCss(v); continue; }
      if (SENSITIVE_ATTR.test(k) || ((n.tagName === 'textarea' || (n.tagName === 'input' && (!BUTTON.test(a.type) || masked(n.id)))) && k === 'value')) a[k] = stars(v);
      else if (k === 'srcset' || k === 'data-srcset') a[k] = cleanSrcset(v, drop); // candidate list: each URL carries its own query
      else if (URL_ATTR.has(k) && !v.startsWith('data:')) a[k] = clean(v, drop);
      else if (sensitiveValue(v)) a[k] = stars(v); // an e-mail address or a JWT in a title, alt, aria-label, data-*...
    }
  }
  n.childNodes?.forEach((c: any) => scrub(c, drop, masked));
}
function clean(u: string, drop: string[]) {
  const m = /^\s*(mailto|tel|sms):/i.exec(u);
  if (m) return `${m[1].toLowerCase()}:*`; // the address or number is the content
  if (/^#[\w:.-]*$/.test(u) && !sensitiveValue(u)) return u; // an id of the same document (<use href="#icon">): it holds no credential
  try {
    const x = new URL(u, location.href);
    x.username = x.password = '';
    for (const k of [...x.searchParams.keys()]) if (drop.includes(k.toLowerCase()) || SIGNED_URL_PARAM.test(k)) x.searchParams.delete(k);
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
 * with targetOrigin '*', so only do it when the parent's origin is verified and explicitly allowed; otherwise record on its own.
 * Only location.ancestorOrigins names the actual parent; document.referrer is the page that started the navigation, which
 * can differ from the embedding one, so where ancestorOrigins is missing (Firefox) the frame records separately.
 */
export function crossOriginIframes(cfg: ReplayCtx['cfg'], w: Window = window): boolean {
  if (cfg.cross_origin_iframes !== true) return false;
  if (w.parent === w) return true;
  const parent = w.location.ancestorOrigins?.[0]; // Chrome, Safari
  return !!parent && (cfg.iframe_parent_origins ?? []).includes(parent);
}
export function scrubEvent(e: any, drop: string[], masked: Masked = () => true) {
  const d = e.data;
  if (e.type === 4 && typeof d?.href === 'string') d.href = clean(d.href, drop);
  else if (e.type === 2) scrub(d?.node, drop, masked);
  else if (e.type === 3 && d) {
    d.adds?.forEach((m: any) => scrub(m.node, drop, masked));
    d.attributes?.forEach((m: any) => {
      if (typeof m.attributes.value === 'string' && buttonNode(m.id) && masked(m.id)) m.attributes.value = stars(m.attributes.value);
      scrub({ attributes: m.attributes }, drop, masked);
    });
    // input.value = '...' on a button: rrweb sends the label as an input event too. An id of another document (cross-origin iframe) was
    // scrubbed in that frame; masking it again would hide what is typed there in a project that records its inputs. -1 = no id yet.
    if (d.source === 5 && typeof d.text === 'string' && (d.id === -1 || record.mirror.getNode(d.id)) && buttonNode(d.id) && masked(d.id)) d.text = stars(d.text);
  }
  return e;
}

/** Splits off a trailing rrweb Meta (type 4) so it travels with the FullSnapshot that follows it; a lone Meta is sent as is. */
export function holdTrailingMeta<E extends { type: number }>(events: E[]): [E[], E | undefined] {
  return events.length > 1 && events[events.length - 1].type === 4 ? [events.slice(0, -1), events[events.length - 1]] : [events, undefined];
}

/**
 * Our selectors plus the project's own. rrweb matches nothing at all with a list the browser cannot parse, which would drop `data-pt-block` too:
 * then only the parts that parse are kept. A part may hold commas (`:is(.a, .b)`), so the longest run is tried first.
 */
export function selectors(own: string, custom?: string): string {
  const parts = (custom || '').split(',');
  for (let i = 0; i < parts.length; i++) for (let j = parts.length; j > i; j--) {
    const list = `${own},${parts.slice(i, j).join(',')}`;
    try { document.createElement('i').matches(list); own = list; i = j - 1; break; } catch { /* a shorter run, then the next part */ }
  }
  return own;
}

export function start(ctx: ReplayCtx): ReplayHandle {
  const { cfg } = ctx;
  const drop = ctx.dropParams;
  let buf: any[] = [], size = 0, first = 0, timer = 0, stopFn: (() => void) | undefined, cur = '', ratio = 1;
  const pending: Chunk[] = [];
  let sending = false, dead = false, posting: Chunk | undefined;
  // Bumped on every stop / pause: rrweb never removes its iframe 'message' listener, which keeps calling the emit of the
  // recorder it was created for. Each emit only accepts events while its recorder is the current one.
  let gen = 0;

  async function pump() {
    if (sending) return;
    sending = true;
    try {
      while (pending.length && !dead) {
        const c = pending[0];
        await c.ready; // gzip done (or failed: the JSON goes out as a plain-text Blob)
        if (dead) break;
        if (!pending.includes(c)) continue; // sent by beacon() meanwhile
        posting = c;
        const st = await ctx.post(c.sid, c.seq, c.body); // retried with backoff by the core; 0 = gave up
        posting = undefined;
        if (st === 403) { stop(); break; } // consent refused server-side (FR-CMP-08)
        if (dead) break;
        // Network down or server unavailable after the core's retries: keep the chunk (bounded by MAX_PENDING) and try again at the next flush,
        // instead of leaving a hole in the sequence that stops the player there. Other refusals (400, 413...) will not change, so they are dropped.
        if (st === 0 || st === 429 || st >= 500) break;
        const i = pending.indexOf(c); // by identity: beacon() may have removed others meanwhile
        if (i >= 0) pending.splice(i, 1);
      }
    } catch { /* unexpected post failure: the chunk stays queued for the next flush */ } finally { sending = false; posting = undefined; }
  }
  function cut(): Chunk | null {
    if (!buf.length) return null;
    const sid = ctx.sessionId();
    // rrweb emits Meta right before a FullSnapshot: a cut between them would leave the next chunk without the Meta, and the server only
    // marks a chunk as a seek checkpoint when its snapshot has one. A trailing Meta waits for the next chunk.
    const [events, hold] = holdTrailingMeta(buf);
    const firstTs = first;
    buf = hold ? [hold] : []; size = hold ? JSON.stringify(hold).length : 0;
    if (hold) first = hold.timestamp;
    const json = JSON.stringify({ distinct_id: ctx.distinctId(), consent: ctx.consent(), first_ts: firstTs, last_ts: events[events.length - 1].timestamp, events });
    if (cur && sid !== cur) setTimeout(() => record.takeFullSnapshot(), 0); // new session needs its own base snapshot
    cur = sid;
    const c: Chunk = { sid, seq: -1, body: json, ready: Promise.resolve() }; // numbered by enqueue(), once the chunk is accepted
    // Compressed off the hot path; until then (e.g. a beacon at pagehide) the chunk goes out as plain JSON. If gzip fails, a
    // plain-text Blob: post() sends a Blob as is instead of trying to compress the string again.
    c.ready = pack(json).then((b) => { c.body = b; ratio = Math.min(1, Math.max(0.02, b.size / json.length)); }, () => { c.body = new Blob([json], { type: 'text/plain' }); });
    return c;
  }
  /**
   * Queues a chunk. Full queue (long outage): the NEWEST chunk is dropped, never the head: the head is the one being retried, and the
   * player stops at the first hole in the sequence, so keeping the oldest chunks keeps the longest playable prefix (dropping the head
   * would reopen a hole at the start after MAX_PENDING flushes).
   */
  let lost = false;
  const enqueue = (c: Chunk) => {
    if (pending.length >= MAX_PENDING) { lost = true; return; } // the number is taken only on acceptance: a dropped chunk would leave a hole, and the player stops at the first one
    c.seq = ctx.nextSeq(); pending.push(c);
    if (lost) { // what the dropped chunks held is gone: once there is room again, a full snapshot (once, not per drop) lets the player continue from the next chunk
      lost = false;
      const g = gen;
      setTimeout(() => { if (g === gen && !dead) record.takeFullSnapshot(); }, 0);
    }
  };
  function flush() {
    clearTimeout(timer); timer = 0;
    const c = cut();
    if (c) enqueue(c);
    if (pending.length) void pump(); // also with nothing new: what could not be sent earlier is retried at each flush
  }
  function begin(withCanvas = true) {
    const mask = cfg.mask;
    const textMask = selectors('[data-pt-mask],option,[contenteditable]:not([contenteditable=false])', mask.text_selector);
    const masked = maskedBy(`${textMask},.rr-mask`); // .rr-mask: rrweb's own class, which masks text too
    const canvas = cfg.canvas === true && withCanvas;
    const id = ++gen;
    try {
      stopFn = record({
        emit(e) {
          if (id !== gen) return; // a stopped (or failed) recorder: rrweb's leftover iframe listener
          if (!buf.length) first = e.timestamp;
          buf.push(e);
          size += JSON.stringify(e).length;
          if (size >= RAW_BYTES || size * ratio >= WIRE_BYTES) flush(); else timer ||= setTimeout(flush, FLUSH_MS) as unknown as number;
        },
        maskAllInputs: mask.all_inputs !== false,
        maskInputFn: (v, el) => (el && BUTTON.test((el as HTMLInputElement).type) ? v : '*'.repeat(v.length)),
        maskInputOptions: { password: true, email: true, tel: true, text: true, search: true, url: true, number: true, textarea: true, select: true },
        maskTextSelector: textMask,
        blockSelector: selectors('[data-pt-block]', mask.block_selector),
        checkoutEveryNms: CHECKOUT_MS,
        // Canvas as WebP frames, opt-in per project (docs/replay-canvas.md). Blocked canvases ([data-pt-block]) are skipped.
        recordCanvas: canvas,
        sampling: { mousemove: 50, scroll: 150, ...(canvas && { canvas: CANVAS_FPS }) },
        dataURLOptions: canvas ? { type: 'image/webp', quality: CANVAS_QUALITY } : {},
        // The SDK must run in the child too; it then posts its events to the parent instead of uploading them.
        recordCrossOriginIframes: crossOriginIframes(cfg),
        slimDOMOptions: 'all',
        inlineStylesheet: true,
        // Through rrweb's event processor, so a framed page scrubs its events before rrweb posts them to the parent too.
        plugins: [{ name: 'pt/scrub', options: {}, eventProcessor: (e) => scrubEvent(e, drop, masked) }],
      });
    } catch (err) {
      if (!canvas) throw err;
    }
    // Canvas setup failed (e.g. the worker refused by the site's CSP): rrweb either swallows it and returns undefined, or
    // throws, since it builds the canvas worker outside its own try. Retry once without canvas; begin() bumps gen, so
    // whatever the failed setup left registered no longer feeds the buffer.
    if (!stopFn && canvas) begin(false);
  }
  /** Consent withdrawn or refused: discard everything, send nothing. */
  function stop() { gen++; stopFn?.(); stopFn = undefined; dead = true; clearTimeout(timer); timer = 0; buf = []; size = 0; pending.length = 0; }
  begin();
  // rrweb returns no stop function only when its setup failed (it logs and swallows the error): nothing is recorded, and the SDK
  // reports `$replay: 'script_blocked'` instead of 'on'.
  if (!stopFn) { gen++; throw new Error('replay recorder failed to start'); }
  return {
    stop,
    pause() { gen++; stopFn?.(); stopFn = undefined; flush(); }, // user pause keeps what was recorded
    resume() { if (!stopFn && !dead) begin(); },
    beacon() { // hidden/pagehide: ship the current buffer and anything still unacknowledged
      if (dead) return;
      const c = cut();
      if (c) enqueue(c);
      // A refused beacon (> ~64 KB, e.g. a full snapshot) stays queued; only a chunk whose POST has started is left to pump()
      // (one still waiting for gzip goes by beacon: pump() skips it afterwards).
      for (const p of pending.slice()) if (p !== posting && ctx.beacon(p.sid, p.seq, p.body)) pending.splice(pending.indexOf(p), 1);
    },
  };
}
