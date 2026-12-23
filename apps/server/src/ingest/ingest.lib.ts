// Pure ingestion helpers (unit-tested in ingest.lib.test.ts).
import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import { hasUnstorableText, isStorableText } from '../core/text.js';
import { CAMPAIGN_PARAM, CONSENT_CATEGORIES, STRICT_EVENTS, noCampaign, siteOf, type ConsentCategory, type ConsentRecord, type ConsentState, type FlagDefinition, type IngestEvent } from '@sheeptrack/protocol';

export const isGzip = (b: Buffer) => b.length > 2 && b[0] === 0x1f && b[1] === 0x8b;

const gunzipAsync = promisify(gunzip);

/** Gunzips when the magic bytes say so (Content-Encoding is optional), capping the inflated size (zip bombs), off the event loop. */
export async function inflate(body: Buffer, maxBytes: number): Promise<Buffer> {
  if (!isGzip(body)) {
    if (body.length > maxBytes) throw new PayloadTooLargeException();
    return body;
  }
  try {
    return await gunzipAsync(body, { maxOutputLength: maxBytes });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') throw new PayloadTooLargeException();
    throw new BadRequestException('Invalid gzip body');
  }
}

/**
 * Checkpoint chunk: playback can start from it without the chunks before. DOM: it holds an rrweb Meta (type 4, the viewport)
 * followed by a FullSnapshot (type 2), which the SDK takes at the start and on every checkout; the player starts from the
 * snapshot keeping only a Meta seen before it in the same chunk, so a snapshot without its Meta is not one. Frames: it holds a
 * screenshot. The first chunk of a session is always one.
 */
export function isCheckpoint(kind: 'dom' | 'frames', seq: number, chunk: { events?: unknown; frames?: unknown }): boolean {
  if (seq === 0) return true;
  if (kind === 'frames') return Array.isArray(chunk.frames) && chunk.frames.length > 0;
  if (!Array.isArray(chunk.events)) return false;
  let meta = false;
  for (const e of chunk.events) {
    if (!isObject(e)) continue;
    if (e.type === 4) meta = true;
    else if (e.type === 2 && meta) return true;
  }
  return false;
}

export function parseJson(buf: Buffer): unknown {
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    throw new BadRequestException('Invalid JSON body');
  }
}

export const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * In-memory TTL cache (one process): get() loads on a miss or once expired; null results are cached like any value.
 * `maxSize` bounds the entries (a flood of distinct keys): at the limit, expired entries are dropped first, and a new key
 * that still does not fit is simply not cached (its loader runs again next time).
 */
export class TtlCache<T> {
  private readonly m = new Map<string, { v: T; exp: number }>();
  private fullSweepAt = -Infinity;
  constructor(private readonly ttlMs: number, private readonly maxSize = Infinity) {}

  /** Loads in flight, by key: concurrent misses share one loader run instead of each querying. */
  private readonly loading = new Map<string, Promise<T>>();

  async get(k: string, load: () => Promise<T>, now = Date.now()): Promise<T> {
    const c = this.m.get(k);
    if (c && c.exp > now) return c.v;
    const running = this.loading.get(k);
    if (running) return running;
    const p: Promise<T> = load().then((v) => {
      // delete(k) while this load ran means its rows may predate the change: the caller still gets them, but they are not kept.
      if (this.loading.get(k) === p) this.set(k, v, now);
      return v;
    }).finally(() => { if (this.loading.get(k) === p) this.loading.delete(k); });
    this.loading.set(k, p);
    return p;
  }
  /** True when a live entry exists (a cached null counts): a get() would not call its loader. */
  has(k: string, now = Date.now()): boolean { const c = this.m.get(k); return !!c && c.exp > now; }
  /** The live value, or undefined (expired or absent), without loading. */
  peek(k: string, now = Date.now()): T | undefined { const c = this.m.get(k); return c && c.exp > now ? c.v : undefined; }
  set(k: string, v: T, now = Date.now()) {
    if (this.m.size >= this.maxSize && !this.m.has(k)) {
      if (now - this.fullSweepAt >= 1000) { this.fullSweepAt = now; this.sweep(now); } // at most once a second: a flood must not make every set() scan the map
      if (this.m.size >= this.maxSize) return;
    }
    this.m.set(k, { v, exp: now + this.ttlMs });
  }
  delete(k: string) { this.m.delete(k); this.loading.delete(k); }
  sweep(now = Date.now()) { for (const [k, c] of this.m) if (c.exp <= now) this.m.delete(k); }
  get size() { return this.m.size; }
}

/**
 * Web: Origin must be listed (exact, `*`, or `https://*.example.com`). Mobile (no Origin): X-App-Id must be listed.
 * Nothing configured at all = dev mode, everything accepted.
 */
export function originAllowed(p: { allowedOrigins: string[]; allowedAppIds: string[] }, origin?: string, appId?: string): boolean {
  if (origin) {
    return p.allowedOrigins.some((o) => {
      if (o === '*' || o === origin) return true;
      const m = /^(https?:\/\/)\*\.(.+)$/.exec(o);
      return !!m && origin.startsWith(m[1]) && origin.endsWith(`.${m[2]}`);
    });
  }
  if (appId) return p.allowedAppIds.includes(appId);
  return p.allowedOrigins.length === 0 && p.allowedAppIds.length === 0;
}

/**
 * Origin of a Referer header (http or https only), or undefined. Browsers send no Origin on a same-origin GET, which is
 * what a first-party proxy of /i/v1 serves; the Referer then names the page's origin.
 */
export function refererOrigin(referer: unknown): string | undefined {
  if (typeof referer !== 'string' || referer.length > 2048) return undefined;
  try {
    const u = new URL(referer);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : undefined;
  } catch { return undefined; }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
const CONTROL_CHARS = /[\x00-\x1f\x7f-\x9f\u{2028}\u{2029}]/u;
/** An identifier (distinct id, session id, anonymous id): 1 to `max` characters, no control character (line breaks, NUL, DEL, C1) that would corrupt logs, exports and CSV cells. */
export const isId = (v: unknown, max = 200): v is string => str(v, max) && !CONTROL_CHARS.test(v);
const MAX_FUTURE_MS = 3_600_000;
/** A device clock ahead of the server by less than this is left alone: it is within the ordinary skew of two machines. */
export const CLOCK_SKEW_MIN_MS = 120_000;
/** From this gap the id is also checked on a retry (see CleanEvent.clamped): half the margin, so a retry whose gap shrank under CLOCK_SKEW_MIN_MS is still matched. */
const CLOCK_SKEW_DEDUPE_MS = CLOCK_SKEW_MIN_MS / 2;
/** Beyond this the batch's `sent_at` is not trusted as a clock reading (a stuck or garbage value). */
const CLOCK_SKEW_MAX_MS = 400 * 86_400_000;
// ISO 8601 only (date, or date and time, with an optional zone): the other formats Date.parse accepts depend on the server's locale and time zone.
const ISO_TS = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2}(?:[.,]\d{1,9})?)?)\s?(Z|[+-]\d{2}(?::?\d{2})?)?)?$/i;
/**
 * Epoch ms of an ISO 8601 string, NaN for anything else. A time without a zone is UTC (`Date.parse` would read it in the time zone
 * of the server, so the same event would be stored at another instant on a server set to another zone).
 */
export function parseIsoTs(v: string): number {
  const m = ISO_TS.exec(v);
  if (!m) return NaN;
  let zone = (m[3] ?? 'Z').toUpperCase();
  if (zone.length === 3) zone += ':00'; // +01
  else if (zone.length === 5) zone = `${zone.slice(0, 3)}:${zone.slice(3)}`; // +0100
  return Date.parse(`${m[1]}T${(m[2] ?? '00:00').replace(',', '.')}${zone}`);
}
/**
 * Gap in ms between the server clock and the client clock, read from the batch's `sent_at` (the client's clock when it built the
 * batch): add it (negative) to a client timestamp to get server time. Only a client clock AHEAD of the server is corrected: SDKs
 * resend a batch with the `sent_at` it was built with, so a `sent_at` in the past may only mean "retried later", not "slow clock",
 * and shifting by it would move good timestamps forward. 0 when `sent_at` is missing, malformed or implausible, and when the
 * gap is under CLOCK_SKEW_MIN_MS.
 */
export function clockOffset(sentAt: unknown, now: number): number {
  if (typeof sentAt !== 'string' || sentAt.length > 40) return 0;
  const t = parseIsoTs(sentAt);
  if (!Number.isFinite(t) || t < MIN_TS_MS) return 0;
  const off = now - t;
  return off < -CLOCK_SKEW_DEDUPE_MS && off >= -CLOCK_SKEW_MAX_MS ? off : 0;
}
/** Oldest plausible client timestamp: a device clock stuck at 1970 must not pin first_seen / session starts to 1970 for good. */
export const MIN_TS_MS = Date.UTC(2000, 0, 1);
/**
 * A client timestamp (ms) usable in a column: in the future → now; implausibly old, in seconds instead of milliseconds
 * (1.7e9 is 1970), NaN or infinite → now as well, like cleanEvent. Clamping the old ones to MIN_TS_MS instead would pin
 * `sessions.started_at = LEAST(...)` to 2000-01-01 for good (and the duration to its 2^31 ms cap).
 */
export const clampTs = (ts: number, now: number): number => (Number.isFinite(ts) && ts >= MIN_TS_MS ? Math.min(ts, now) : now);

export interface CleanEvent extends IngestEvent {
  /** Server-side timestamp (client ts, clamped). */
  at: Date;
  /** The client ts was replaced by now or shifted by the clock correction: a retry gets another ts, so the (ts, id) key no longer dedupes it. */
  clamped?: true;
}

/**
 * Validates one event; returns null to reject it. `offsetMs` (clockOffset of the batch) corrects a client clock that is off.
 * Future and implausibly old timestamps are clamped to now (keeps partitions sane).
 */
export function cleanEvent(e: unknown, now = Date.now(), offsetMs = 0): CleanEvent | null {
  if (!isObject(e)) return null;
  if (!str(e.id, 36) || !UUID.test(e.id) || !str(e.event, 200) || !isId(e.distinct_id) || !str(e.ts, 40)) return null;
  const t = parseIsoTs(e.ts);
  if (Number.isNaN(t)) return null;
  if (e.session_id !== undefined && !isId(e.session_id)) return null;
  if (e.anonymous_id !== undefined && !isId(e.anonymous_id)) return null;
  if (e.environment !== undefined && e.environment !== 'prod' && e.environment !== 'dev') return null;
  if (e.props !== undefined && !isObject(e.props)) return null;
  if (e.traits !== undefined && !isObject(e.traits)) return null;
  if (e.identified !== undefined && typeof e.identified !== 'boolean') return null;
  // One NUL or lone surrogate fails the INSERT of the whole batch (500, and the SDK would resend the same batch for ever): this event alone is refused.
  if (hasUnstorableText(e)) return null;
  const adj = offsetMs < -CLOCK_SKEW_MIN_MS ? t + offsetMs : t; // between the two limits the gap only marks the event for the id check
  const clamped = adj > now + MAX_FUTURE_MS || adj < MIN_TS_MS || t < MIN_TS_MS;
  // A corrected ts depends on the sent_at of each attempt, so (like a clamped one) it differs on a retry: dedupe on the id.
  const unstable = clamped || offsetMs !== 0;
  return { ...(e as unknown as IngestEvent), props: (e.props as Record<string, unknown>) ?? {}, at: new Date(clamped ? now : adj), ...(unstable ? { clamped: true as const } : {}) };
}

export const MAX_BATCH_EVENTS = 1000;

export function parseBatch(body: unknown): { apiKey?: string; consent?: ConsentState; events: CleanEvent[]; rejected: number } {
  if (!isObject(body) || !Array.isArray(body.batch)) throw new BadRequestException('batch must be an array');
  if (body.batch.length > MAX_BATCH_EVENTS) throw new PayloadTooLargeException(`At most ${MAX_BATCH_EVENTS} events per batch`);
  const now = Date.now();
  const offset = clockOffset(body.sent_at, now);
  const events: CleanEvent[] = [];
  for (const e of body.batch) {
    const c = cleanEvent(e, now, offset);
    if (c) events.push(c);
  }
  return {
    apiKey: typeof body.api_key === 'string' ? body.api_key : undefined,
    consent: isObject(body.consent) ? (body.consent as unknown as ConsentState) : undefined,
    events,
    rejected: body.batch.length - events.length,
  };
}

/** Longest User-Agent read: real ones are under 300 characters, and the patterns below rescan the text on each candidate match. */
export const MAX_UA_CHARS = 512;

/** Light user-agent parsing, only used to fill props the SDK did not send. Reads at most MAX_UA_CHARS characters. */
/** The major part of a version (`126.0.6478.61` → `126`): the full build helps tell visitors apart. */
const major = (v: unknown) => (typeof v === 'string' ? /^\d+/.exec(v)?.[0] : undefined);

/**
 * An event that comes from a visitor's device, when neither an `Origin` header (every browser) nor a `consent` field (the SDKs) says so for
 * the whole batch: it belongs to a session, or carries the platform, URL or screen an SDK sends. The others come from the operator's server.
 */
export const fromDevice = (e: { event: string; session_id?: string; props?: Record<string, unknown> }): boolean =>
  !!e.session_id || STRICT_EVENTS.includes(e.event) || ['platform', 'url', 'screen'].some((k) => e.props?.[k] !== undefined);

/**
 * Strict exempt measurement (CNIL audience measurement criteria), applied after enrichment so that versions sent by the client are cut
 * too. Returns false when the event type is not allowed without consent (the caller drops it). Otherwise the event is narrowed in
 * place: major browser and OS versions only, no campaign parameter in a prop name or in a URL (url, link targets), a referrer cut to
 * its site, and the `$strict` mark set, so the event says how it was measured.
 */
export function narrowStrict(e: { event: string; identified?: boolean; props?: Record<string, unknown> }): boolean {
  if (!STRICT_EVENTS.includes(e.event) || e.identified === true) return false; // anonymous only: an identified distinct_id is a user id
  const p = (e.props ??= {});
  for (const k of Object.keys(p)) {
    const v = p[k];
    if (CAMPAIGN_PARAM.test(k)) delete p[k];
    else if (k === 'referrer') { const s = typeof v === 'string' && v ? siteOf(v) : undefined; if (s) p[k] = s; else delete p[k]; }
    // A relative address only when it holds one: "#1" or "/ month" is the text of a button.
    else if (typeof v === 'string' && (/^https?:\/\//i.test(v) || (/^[/?#]/.test(v) && CAMPAIGN_PARAM.test(v)))) { const u = noCampaign(v); if (u) p[k] = u; else delete p[k]; }
  }
  for (const k of ['browser_version', 'os_version']) { const m = major(p[k]); if (m) p[k] = m; else delete p[k]; }
  p.$strict = true;
  return true;
}

export function parseUA(header: string): { browser?: string; browser_version?: string; os?: string; os_version?: string } {
  const ua = header.length > MAX_UA_CHARS ? header.slice(0, MAX_UA_CHARS) : header;
  const r: ReturnType<typeof parseUA> = {};
  const b = [['Edge', /Edg(?:e|A|iOS)?\/([\d.]+)/], ['Opera', /OPR\/([\d.]+)/], ['Firefox', /(?:Firefox|FxiOS)\/([\d.]+)/],
    ['Chrome', /(?:Chrome|CriOS)\/([\d.]+)/], ['Safari', /Version\/([\d.]+).*Safari/]] as const;
  for (const [name, re] of b) {
    const m = re.exec(ua);
    if (m) { r.browser = name; r.browser_version = m[1]; break; }
  }
  const o = [['Windows', /Windows NT ([\d.]+)/], ['Android', /Android ([\d.]+)/], ['iOS', /(?:iPhone|iPad|iPod).*? OS ([\d_]+)/],
    ['macOS', /Mac OS X ([\d_.]+)/], ['ChromeOS', /CrOS \S+ ([\d.]+)/], ['Linux', /Linux()/]] as const;
  for (const [name, re] of o) {
    const m = re.exec(ua);
    if (m) { r.os = name; if (m[1]) r.os_version = m[1].replaceAll('_', '.'); break; }
  }
  return r;
}

/**
 * Build-specific noise in a stack frame or message must not split one bug into one issue per deployment.
 * A bundler names its output `index-Dk9HfQzL.js` (a content hash that changes with every build) and a minifier renames
 * functions (`at Ut (…)` today, `at e (…)` tomorrow). The helpers below drop both, plus line:column positions and the
 * URL origin/query, so the same bug keeps the same fingerprint across deployments.
 * Over-normalising only coarsens grouping (two files may share a key), it never splits an issue, so heuristics lean that way,
 * except for readable names: a word (`Checkout.js`) or a name+version (`es2015.js`) is not a hash and stays in the key.
 *
 * Linear time: this runs on the event loop for any caller holding a public key (a `$error` without `fingerprint` is
 * fingerprinted here), so no pattern may backtrack on hostile text. The stack is read at most MAX_STACK_LINES lines of
 * MAX_FRAME_LINE characters, frames are parsed by scanning (no lazy group followed by optional ones), and URLs in messages
 * are found from their `://` instead of by a regex that rescans every run of scheme characters. ingest.lib.test.ts measures it.
 *
 * NOT a copy of packages/sdk-web/src/debug.ts. The web SDK computes its own fingerprint and the server only computes one when
 * the event carries none (old SDKs, mobile, hand-written clients), so the two need not agree byte for byte, but they should agree
 * on the common cases (else the same error gets two issues). What differs, on purpose or not yet aligned:
 *   - frames and hash: the server keeps 1 frame and hashes with sha256 (32 hex); the SDK keeps 3 and hashes with murmur3;
 *   - readable names: the server keeps a word (`Checkout.js`, `userForm.js`: isWordLike) and a name+number (`utils2024.js`,
 *     `es2015.js`: NAME_VERSION) in the key; the SDK strips any 8-letter mixed-case token and any letters+digits token of 6+;
 *   - caps: the server reads at most MAX_STACK_LINES lines of MAX_FRAME_LINE characters of a stack (the message at 500, the type
 *     at 100); the SDK caps the whole stack at 4000 characters, the message at 500 and the type at 100;
 *   - cost: the server parses frames by scanning (splitStackFrame), strips the query without a regex and finds message URLs
 *     from their `://` (mapUrls); the SDK still uses lazy regexes there, quadratic on hostile text (bounded only by its caps);
 *   - a line break inside a frame line (`\r`, U+2028): the server still parses the frame, the SDK regex ignores that line.
 * Identical on purpose: function names (1-3 characters or empty become `?`), the `^[a-z]{2,}-\d+$` exception (`jquery-3`),
 * directories (kept as they are), :line:col, origin, query and hash.
 */
const isHashToken = (t: string): boolean => {
  if (/^[0-9a-f]{8,}$/.test(t)) return true; // lowercase hex digest (webpack contenthash, 8+)
  if (/^\d{8,}$/.test(t)) return true; // timestamp / build number
  // webpack short hash, rollup/vite/esbuild base64url or base36 hash: letters AND digits, unless the digits only end a name
  if (t.length >= 6 && /^[A-Za-z0-9_]+$/.test(t) && /\d/.test(t) && /[A-Za-z]/.test(t)) return !NAME_VERSION.test(t);
  // No digit at all (~1 rollup/vite hash in 5, always 8 chars): mixed case that does not read as a word
  // (`Checkout`, `Settings`, `userForm` are file names, `DkxHfQzL` is a hash). A hash that happens to read as words
  // (`sqiujZow`: well under 1 % of all hashes) stays in the key: that only splits issues per deploy for that one file.
  // esbuild chunk hashes are 8 chars of [A-Z0-9]: without a digit (1 in 14) they are 8 capitals.
  return t.length === 8 && /^[A-Za-z_]+$/.test(t) && (/^[A-Z]{8}$/.test(t) || (/[a-z]/.test(t) && /[A-Z]/.test(t) && !isWordLike(t)));
};

const WORDLIKE = /^(?:[a-z]{2,}|[A-Z][a-z]{2,})(?:[A-Z][a-z]{2,})*$/; // checkout, Checkout, userForm, getUsers: not DkxHfQzL nor GsCgzmqv
const isWordLike = (t: string): boolean => WORDLIKE.test(t) && (t.match(/[A-Z]?[a-z]+/g) ?? []).every((w) => /[aeiouy]/.test(w)); // every word has a vowel: `XmPaCyQi`, `Cgzmqv` do not
const NAME_VERSION = /^(?:[a-z]+|[A-Z][a-z]+|[A-Z]+)\d+$/; // utils2024, es2015, lodash4, React18, ES2015: one word and a number, not a digest (`ocXirtF0` is)

/** A base64url hash (Vite/Rollup, 8 chars) can itself contain `-`, which would otherwise split it into two harmless-looking tokens. */
const dashedHash = (t: string) => t.includes('-') && !/^[a-z]{2,}-\d+$/.test(t) && isHashToken(t.replaceAll('-', '_')); // `jquery-3` / `react-18` are a name and a version, not a hash
const stripHash = (p: string): string =>
  p.length === 8 && dashedHash(p) ? '' : p.length > 9 && p[p.length - 9] === '-' && dashedHash(p.slice(-8)) ? p.slice(0, -9) : p;

/** Normalises a URL or path: no origin, no query/hash, no `:line:col`, build hashes removed from the file name (directories are kept as they are). */
function normalizeLocation(loc: string): string {
  const noOrigin = loc.replace(/:\d+(?::\d+)?$/, '').replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, '');
  const q = noOrigin.search(/[?#]/); // not `/[?#].*$/`: `.` stops at a line break, so every `?` of "????\r" would rescan to the end
  const path = q < 0 ? noOrigin : noOrigin.slice(0, q);
  const dir = path.slice(0, path.lastIndexOf('/') + 1);
  const parts = path.slice(dir.length).split('.');
  const ext = parts.length > 1 ? parts.pop()! : null;
  const stem = parts.map((p) => stripHash(p).split('-').filter((t) => t && !isHashToken(t)).join('-')).filter(Boolean).join('.');
  return dir + (ext === null ? stem : `${stem}.${ext}`);
}

/** Minified identifiers are 1-3 characters long (`e`, `Ut`, `$e_`); such a name differs from one build to the next. */
const MINIFIED_NAME = /^[A-Za-z_$][\w$]{0,2}$/;
const normalizeFunctionName = (fn: string): string =>
  fn.replace(/^(?:async|new)\s+/, '').split('.').map((p) => (p === '' || MINIFIED_NAME.test(p) ? '?' : p)).join('.'); // anonymous is as unstable as minified

/** What of a stack the fingerprint reads: a frame is a short line, and only the first few matter. */
export const MAX_FRAME_LINE = 512;
export const MAX_STACK_LINES = 100;
const FRAME_PREFIX = /^(?:at|#\d+)\s+/;
const ASYNC_PREFIX = /^async\s+/;
const GECKO_FRAME = /^([^\s@]*)@(\S[\s\S]*)$/;
const WHITESPACE = /\s/;

/**
 * Function name and location of one stack-trace line (V8 `at fn (url:1:2)`, Firefox/Safari `fn@url:1:2`, Dart `#0 fn (url:1:2)`); null if it is not a frame.
 * V8 shape: `at ` | `#n `, optional `async `, then either `name (location)` or a bare location. The name ends at the FIRST
 * `(` that follows whitespace (and is not the last character); the location loses one trailing `)`.
 */
export function splitStackFrame(line: string): { fn: string; loc: string } | null {
  const l = line.trim().slice(0, MAX_FRAME_LINE).trimEnd();
  const prefix = FRAME_PREFIX.exec(l);
  if (prefix) {
    let rest = l.slice(prefix[0].length);
    rest = rest.slice(ASYNC_PREFIX.exec(rest)?.[0].length ?? 0);
    if (rest) {
      let fn = '';
      for (let j = rest.indexOf('('); j >= 0 && j + 1 < rest.length; j = rest.indexOf('(', j + 1)) {
        if (j < 2 || !WHITESPACE.test(rest[j - 1])) continue;
        let end = j - 1; // the name stops before the whitespace that precedes `(` (rest never starts with whitespace)
        while (end > 1 && WHITESPACE.test(rest[end - 1])) end--;
        fn = rest.slice(0, end);
        rest = rest.slice(j + 1);
        break;
      }
      return { fn, loc: rest.length > 1 && rest.endsWith(')') ? rest.slice(0, -1) : rest };
    }
  }
  const m = GECKO_FRAME.exec(l);
  return m ? { fn: m[1], loc: m[2] } : null;
}

/** One stack-trace line as `function|path`; '' if it is not a frame. */
export function normalizeStackFrame(line: string): string {
  const f = splitStackFrame(line);
  return f ? `${normalizeFunctionName(f.fn)}|${normalizeLocation(f.loc)}` : '';
}

/** The first `max` frame lines of a stack (the `Type: message` header and anything not shaped like a frame are skipped); at most MAX_STACK_LINES lines are read. */
export function stackFrames(stack: string, max: number): string[] {
  const out: string[] = [];
  for (const l of stack.slice(0, MAX_STACK_LINES * (MAX_FRAME_LINE + 1)).split('\n', MAX_STACK_LINES)) {
    const f = normalizeStackFrame(l);
    if (f) { out.push(f); if (out.length >= max) break; }
  }
  return out;
}

/**
 * `fn` applied to every `scheme://…` of `text` (what a regex `\b[a-z][a-z0-9+.-]*:\/\/[^\s)'"]*[^\s)'".,;:!?]` would match,
 * found in one pass: that regex rescans the whole scheme run from every word boundary, quadratic on `a.a.a.…`).
 */
export function mapUrls(text: string, fn: (url: string) => string): string {
  let out = '';
  let done = 0; // text before `done` is in `out`
  let from = 0;
  for (;;) {
    const i = text.indexOf('://', from);
    if (i < 0) break;
    from = i + 3;
    let s = i; // the scheme is the run of scheme characters before `://`, never reaching back into a previous URL
    while (s > done && /[a-z0-9+.-]/i.test(text[s - 1])) s--;
    let start = -1; // its first letter that begins a word
    for (let k = s; k < i; k++) {
      if (/[a-z]/i.test(text[k]) && (k === 0 || !/\w/.test(text[k - 1]))) { start = k; break; }
    }
    if (start < 0) continue;
    let end = i + 3; // the URL stops at a space, `)`, a quote and loses its trailing punctuation
    while (end < text.length && !/[\s)'"]/.test(text[end])) end++;
    while (end > i + 3 && /[.,;:!?]/.test(text[end - 1])) end--;
    if (end === i + 3) continue;
    out += text.slice(done, start) + fn(text.slice(start, end));
    done = from = end;
  }
  return out + text.slice(done);
}

/** Error message without what varies between occurrences or builds: numbers, hex addresses, URL origin/query and bundle hashes. */
export function normalizeErrorMessage(message: string): string {
  return mapUrls(message, normalizeLocation)
    .replace(/\b0x[0-9a-f]+\b/gi, 'X')
    .replace(/\d+/g, '0');
}

/** First `max` UTF-16 units of `s`, without leaving half of a surrogate pair at the end: the fingerprint goes back into the stored props, where a lone surrogate fails the INSERT of the whole batch. */
const cut = (s: string, max: number): string => {
  const t = s.slice(0, max);
  return isStorableText(t) ? t : t.slice(0, -1);
};

/**
 * Groups $error occurrences. An explicit client fingerprint wins (the web SDK always sends one, computed with a similar but
 * not identical normalisation, see the note above); otherwise type + normalised message + first normalised stack frame.
 * MIGRATION: this normalisation replaces the previous one (which hashed minified names and hashed file names), so the
 * fingerprint of every existing issue that has a stack changes: each such error opens ONE new issue after the deploy and
 * the old issue keeps its history but no longer receives occurrences. Existing rows are deliberately not rewritten.
 */
export function errorFingerprint(props: Record<string, unknown>): { fingerprint: string; title: string } {
  const type = cut(String(props.type ?? 'Error'), 100);
  const message = cut(String(props.message ?? ''), 500);
  const title = cut(`${type}: ${message}`, 200);
  if (typeof props.fingerprint === 'string' && props.fingerprint) return { fingerprint: cut(props.fingerprint, 128), title };
  const frame = stackFrames(String(props.stack ?? ''), 1)[0] ?? '';
  return { fingerprint: createHash('sha256').update(`${type}|${normalizeErrorMessage(message)}|${frame}`).digest('hex').slice(0, 32), title };
}

export type ConsentChoices = Partial<Record<ConsentCategory, boolean>>;

/**
 * Choices stored for a withdrawal receipt. A withdrawal never grants anything new: "necessary" is always on (both SDKs send it),
 * and another category stays true only when the previous receipt of the same consent id already granted it (a partial withdrawal
 * keeps the categories the visitor still allows). Anything else is stored as refused, so the receipt is recorded and cannot be
 * read as a consent that was never given.
 */
export function withdrawChoices(sent: ConsentChoices, previous: ConsentChoices | null | undefined): ConsentChoices {
  const out: ConsentChoices = {};
  for (const [k, v] of Object.entries(sent) as [ConsentCategory, boolean][]) out[k] = v === true && (k === 'necessary' || previous?.[k] === true);
  return out;
}

/** Validates the body of POST /i/v1/consent (shared with the SDK fixtures, see test-vectors/consent-receipts.json). Throws 400. */
export function parseConsentReceipt(body: unknown): { consentId: string; policyVersion: number; choices: ConsentChoices; source: 'banner' | 'api' | 'sheet' | 'withdraw' } {
  if (!isObject(body)) throw new BadRequestException('Invalid body');
  const r = body as unknown as ConsentRecord;
  // No control character either (logs, exports, CSV cells), like the other ids.
  if (!isId(r.consent_id, 100) || !isStorableText(r.consent_id)) throw new BadRequestException('consent_id required');
  if (!Number.isInteger(r.policy_version) || r.policy_version < 0 || r.policy_version > 2_147_483_647) throw new BadRequestException('policy_version must be an integer from 0 to 2147483647'); // an int column
  if (!['banner', 'api', 'sheet', 'withdraw'].includes(r.source)) throw new BadRequestException('Invalid source');
  if (!isObject(r.choices) || Object.entries(r.choices).some(([k, v]) => !CONSENT_CATEGORIES.includes(k as ConsentCategory) || typeof v !== 'boolean')) {
    throw new BadRequestException('choices must map categories to booleans');
  }
  return { consentId: r.consent_id, policyVersion: r.policy_version, choices: r.choices, source: r.source };
}

export interface ConsentPolicy {
  version: number;
  validityDays: number;
}
export interface ConsentLogLite {
  choices: Partial<Record<ConsentCategory, boolean>>;
  ts: Date;
  policyVersion: number;
}

/**
 * FR-CMP-08 / SEC-18. The client must claim the category; when the project uses SheepTrack consent (policy set),
 * the claim must match the latest consent_logs row of that consent id, be within validity and on the current version.
 * shortcut: projects without a published consent config trust the client claim (consent handled outside SheepTrack);
 * revisit when such a project must prove consent server-side (e.g. accept a signed token or webhook from its third-party CMP).
 */
export function consentAllows(category: ConsentCategory, state: ConsentState | undefined, policy: ConsentPolicy | null, log: ConsentLogLite | null, now = Date.now()): boolean {
  if (state?.categories?.[category] !== true) return false;
  if (!policy) return true;
  if (!state.id || !log) return false;
  if (log.choices[category] !== true) return false;
  if (now - log.ts.getTime() > policy.validityDays * 86_400_000) return false;
  return log.policyVersion >= policy.version;
}

/** Cohort ids referenced by `$cohort` conditions (value: id or id[]). */
export function cohortIds(flags: FlagDefinition[]): string[] {
  const ids = new Set<string>();
  for (const f of flags) for (const g of f.groups) for (const c of g.conditions) {
    if (c.property === '$cohort') for (const v of [c.value].flat()) ids.add(String(v));
  }
  return [...ids];
}

/**
 * Replaces `$cohort` conditions (server-side data) by a boolean property so the shared evaluateFlag can run unchanged.
 * in/eq = member of one of the cohorts, nin/neq = member of none; other operators never match.
 */
export function resolveCohorts(flag: FlagDefinition, memberOf: Set<string>): { flag: FlagDefinition; props: Record<string, boolean> } {
  const props: Record<string, boolean> = {};
  let n = 0;
  const groups = flag.groups.map((g) => ({
    ...g,
    conditions: g.conditions.map((c) => {
      if (c.property !== '$cohort') return c;
      const any = [c.value].flat().some((v) => memberOf.has(String(v)));
      const key = `$cohort_match_${n++}`;
      props[key] = c.operator === 'in' || c.operator === 'eq' ? any : c.operator === 'nin' || c.operator === 'neq' ? !any : false;
      return { property: key, operator: 'eq' as const, value: true };
    }),
  }));
  return { flag: { ...flag, groups }, props };
}

// country: SDKs cannot know it, only the server's GeoIP does, so such flags are evaluated by POST /i/v1/flags.
const SERVER_ONLY_PROPS = new Set(['$cohort', 'distinct_id', '$distinct_id', 'email', '$email', 'country']);
/** Flags that must never reach SDKs: cohorts, id lists, e-mails, country (SEC-16). */
export const isServerOnly = (f: FlagDefinition) => !!f.server_only || f.groups.some((g) => g.conditions.some((c) => SERVER_ONLY_PROPS.has(c.property)));

export const MAX_SEQ = 1_000_000;
/**
 * Chunk number of a replay upload: plain decimal digits only, 0..MAX_SEQ. `Number()` would also take '' (0), ' 5 ', '0x10', '1e3'
 * and, for a repeated `?seq=`, an array of one string; each would store a chunk under a number the client did not mean.
 */
export function parseSeq(v: unknown): number | null {
  if (typeof v !== 'string' || !/^\d{1,7}$/.test(v)) return null;
  const n = Number(v);
  return n <= MAX_SEQ ? n : null;
}

/** Client session ids end up in S3 keys: keep them to a safe charset. */
export const SESSION_ID_RE = /^(?!\.{1,2}$)[A-Za-z0-9_.-]{1,200}$/;

/** Caps on what a caller may send as flag properties: every condition of every active flag reads them. */
export const MAX_FLAG_PROPS = 100;
export const MAX_FLAG_PROP_KEY = 100;
export const MAX_FLAG_PROP_VALUE = 1024;
/** Keeps at most MAX_FLAG_PROPS scalar properties (string up to 1024 characters, finite number, boolean); anything else is dropped, i.e. reads as "not set". */
export function boundedProps(src: Record<string, unknown> | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!src) return out;
  let n = 0;
  for (const k in src) {
    if (!Object.hasOwn(src, k)) continue;
    const v = src[k];
    const ok = typeof v === 'string' ? v.length <= MAX_FLAG_PROP_VALUE : typeof v === 'number' ? Number.isFinite(v) : typeof v === 'boolean';
    if (!ok || k.length > MAX_FLAG_PROP_KEY) continue;
    if (++n > MAX_FLAG_PROPS) break;
    out[k] = v;
  }
  return out;
}

const SPOOFABLE_PROPS = ['distinct_id', '$distinct_id', 'email', '$email'];
/**
 * Properties of POST /i/v1/flags. The ids and e-mail of server_only conditions never come from the caller (else anyone
 * holding the public key could ask "is victim@x in this list"): ids are the evaluated distinct_id, e-mail a stored trait,
 * country the GeoIP one.
 */
export function flagProps(client: Record<string, unknown> | undefined, traits: Record<string, unknown>, distinctId: string, country?: string, trustTypedCountry = false): Record<string, unknown> {
  const props: Record<string, unknown> = boundedProps(client);
  for (const k of SPOOFABLE_PROPS) delete props[k];
  // `country` only ever comes from the GeoIP lookup (neither the caller nor a stored trait, both writable with the public key): none known = none at all.
  // The dashboard preview of a flag is the one caller that types a country on purpose, to see what a visitor from there would get.
  const { country: typed, ...rest } = { ...props, ...boundedProps(traits) };
  return { ...rest, ...(country ? { country } : trustTypedCountry && typed !== undefined ? { country: typed } : {}), distinct_id: distinctId, $distinct_id: distinctId };
}

const LOG_LEVELS = ['log', 'info', 'warn', 'error', 'debug'] as const;
type LogLevel = (typeof LOG_LEVELS)[number];
/** Project setting for the console levels captured by the web SDK; anything malformed means "SDK default". */
export const consoleLevels = (v: unknown): LogLevel[] | false | undefined =>
  v === false ? false : Array.isArray(v) ? LOG_LEVELS.filter((l) => v.includes(l)) : undefined;
