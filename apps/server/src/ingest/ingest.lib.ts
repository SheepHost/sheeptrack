// Pure ingestion helpers (unit-tested in ingest.lib.test.ts).
import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import type { ConsentCategory, ConsentState, FlagDefinition, IngestEvent } from '@sheeptrack/protocol';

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

/** In-memory TTL cache (one process): get() loads on a miss or once expired; null results are cached like any value. */
export class TtlCache<T> {
  private readonly m = new Map<string, { v: T; exp: number }>();
  constructor(private readonly ttlMs: number) {}

  async get(k: string, load: () => Promise<T>, now = Date.now()): Promise<T> {
    const c = this.m.get(k);
    if (c && c.exp > now) return c.v;
    const v = await load();
    this.set(k, v, now);
    return v;
  }
  set(k: string, v: T, now = Date.now()) { this.m.set(k, { v, exp: now + this.ttlMs }); }
  delete(k: string) { this.m.delete(k); }
  sweep(now = Date.now()) { for (const [k, c] of this.m) if (c.exp <= now) this.m.delete(k); }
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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
const MAX_FUTURE_MS = 3_600_000;
/** Oldest plausible client timestamp: a device clock stuck at 1970 must not pin first_seen / session starts to 1970 for good. */
export const MIN_TS_MS = Date.UTC(2000, 0, 1);
export const clampTs = (ts: number, now: number): number => Math.min(Math.max(ts, MIN_TS_MS), now);

export interface CleanEvent extends IngestEvent {
  /** Server-side timestamp (client ts, clamped). */
  at: Date;
  /** The client ts was in the future and replaced by now: a retry gets another ts, so the (ts, id) key no longer dedupes it. */
  clamped?: true;
}

/** Validates one event; returns null to reject it. Future and implausibly old timestamps are clamped to now (keeps partitions sane). */
export function cleanEvent(e: unknown, now = Date.now()): CleanEvent | null {
  if (!isObject(e)) return null;
  if (!str(e.id, 36) || !UUID.test(e.id) || !str(e.event, 200) || !str(e.distinct_id, 200) || !str(e.ts, 40)) return null;
  const t = Date.parse(e.ts);
  if (Number.isNaN(t)) return null;
  if (e.session_id !== undefined && !str(e.session_id, 200)) return null;
  if (e.anonymous_id !== undefined && !str(e.anonymous_id, 200)) return null;
  if (e.environment !== undefined && e.environment !== 'prod' && e.environment !== 'dev') return null;
  if (e.props !== undefined && !isObject(e.props)) return null;
  if (e.traits !== undefined && !isObject(e.traits)) return null;
  if (e.identified !== undefined && typeof e.identified !== 'boolean') return null;
  const clamped = t > now + MAX_FUTURE_MS || t < MIN_TS_MS;
  return { ...(e as unknown as IngestEvent), props: (e.props as Record<string, unknown>) ?? {}, at: new Date(clamped ? now : t), ...(clamped ? { clamped } : {}) };
}

export const MAX_BATCH_EVENTS = 1000;

export function parseBatch(body: unknown): { apiKey?: string; consent?: ConsentState; events: CleanEvent[]; rejected: number } {
  if (!isObject(body) || !Array.isArray(body.batch)) throw new BadRequestException('batch must be an array');
  if (body.batch.length > MAX_BATCH_EVENTS) throw new PayloadTooLargeException(`At most ${MAX_BATCH_EVENTS} events per batch`);
  const now = Date.now();
  const events: CleanEvent[] = [];
  for (const e of body.batch) {
    const c = cleanEvent(e, now);
    if (c) events.push(c);
  }
  return {
    apiKey: typeof body.api_key === 'string' ? body.api_key : undefined,
    consent: isObject(body.consent) ? (body.consent as unknown as ConsentState) : undefined,
    events,
    rejected: body.batch.length - events.length,
  };
}

/** Light user-agent parsing, only used to fill props the SDK did not send. */
export function parseUA(ua: string): { browser?: string; browser_version?: string; os?: string; os_version?: string } {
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
 * Over-normalising only coarsens grouping (two files may share a key), it never splits an issue, so heuristics lean that way.
 * Mirrored in packages/sdk-web/src/debug.ts (the web SDK computes its own fingerprint, which the server trusts): keep both in sync.
 */
const isHashToken = (t: string): boolean => {
  if (/^[0-9a-f]{8,}$/.test(t)) return true; // lowercase hex digest (webpack contenthash, 8+)
  if (/^\d{8,}$/.test(t)) return true; // timestamp / build number
  if (t.length >= 6 && /^[A-Za-z0-9_]+$/.test(t) && /\d/.test(t) && /[A-Za-z]/.test(t)) return true; // webpack short hash, rollup/vite/esbuild base64url or base36 hash
  // No digit at all (~1 rollup/vite hash in 4; those are exactly 8 chars): mixed case. An 8-letter PascalCase file name is
  // stripped too (a random mixed-case hash looks just like one); that only merges paths, whereas keeping a hash splits every deploy.
  // esbuild chunk hashes are 8 chars of [A-Z0-9]: without a digit (1 in 14) they are 8 capitals.
  return t.length === 8 && /^[A-Za-z_]+$/.test(t) && ((/[a-z]/.test(t) && /[A-Z]/.test(t)) || /^[A-Z]{8}$/.test(t));
};

/** A base64url hash (Vite/Rollup, 8 chars) can itself contain `-`, which would otherwise split it into two harmless-looking tokens. */
const dashedHash = (t: string) => t.includes('-') && !/^[a-z]{2,}-\d+$/.test(t) && isHashToken(t.replace(/-/g, '_')); // `jquery-3` / `react-18` are a name and a version, not a hash
const stripHash = (p: string): string =>
  p.length === 8 && dashedHash(p) ? '' : p.length > 9 && p[p.length - 9] === '-' && dashedHash(p.slice(-8)) ? p.slice(0, -9) : p;

/** Normalises a URL or path: no origin, no query/hash, no `:line:col`, build hashes removed from the file name (directories are kept as they are). */
function normalizeLocation(loc: string): string {
  const path = loc.replace(/:\d+(?::\d+)?$/, '').replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, '').replace(/[?#].*$/, '');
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

/**
 * Groups $error occurrences. An explicit client fingerprint wins (the web SDK always sends one, computed with the same
 * normalisation); otherwise type + normalised message + first normalised stack frame.
 * MIGRATION: this normalisation replaces the previous one (which hashed minified names and hashed file names), so the
 * fingerprint of every existing issue that has a stack changes: each such error opens ONE new issue after the deploy and
 * the old issue keeps its history but no longer receives occurrences. Existing rows are deliberately not rewritten.
 */
export function errorFingerprint(props: Record<string, unknown>): { fingerprint: string; title: string } {
  const type = String(props.type ?? 'Error').slice(0, 100);
  const message = String(props.message ?? '').slice(0, 500);
  const title = `${type}: ${message}`.slice(0, 200);
  if (typeof props.fingerprint === 'string' && props.fingerprint) return { fingerprint: props.fingerprint.slice(0, 128), title };
  const frame = stackFrames(String(props.stack ?? ''), 1)[0] ?? '';
  return { fingerprint: createHash('sha256').update(`${type}|${normalizeErrorMessage(message)}|${frame}`).digest('hex').slice(0, 32), title };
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

/** Client session ids end up in S3 keys: keep them to a safe charset. */
export const SESSION_ID_RE = /^(?!\.{1,2}$)[A-Za-z0-9_.-]{1,200}$/;

const SPOOFABLE_PROPS = ['distinct_id', '$distinct_id', 'email', '$email'];
/**
 * Properties of POST /i/v1/flags. The ids and e-mail of server_only conditions never come from the caller (else anyone
 * holding the public key could ask "is victim@x in this list"): ids are the evaluated distinct_id, e-mail a stored trait.
 */
export function flagProps(client: Record<string, unknown> | undefined, traits: Record<string, unknown>, distinctId: string, country?: string): Record<string, unknown> {
  const props: Record<string, unknown> = { ...client };
  for (const k of SPOOFABLE_PROPS) delete props[k];
  return { ...props, ...traits, ...(country ? { country } : {}), distinct_id: distinctId, $distinct_id: distinctId };
}

const LOG_LEVELS = ['log', 'info', 'warn', 'error', 'debug'] as const;
type LogLevel = (typeof LOG_LEVELS)[number];
/** Project setting for the console levels captured by the web SDK; anything malformed means "SDK default". */
export const consoleLevels = (v: unknown): LogLevel[] | false | undefined =>
  v === false ? false : Array.isArray(v) ? LOG_LEVELS.filter((l) => v.includes(l)) : undefined;
