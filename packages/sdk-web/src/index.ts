import { STRICT_EVENTS, type ConsentCategory as ProtocolCategory, type ConsentRecord, type ConsentState, type IngestEvent, type RemoteConfig, type ReplayState } from '@sheeptrack/protocol';
import { installClicks, installScroll } from './autocapture.js';
import type { Choices, ReplayHandle } from './ctx.js';
import { installDebug } from './debug.js';
import { createFlags } from './flags.js';
import { SENSITIVE_PARAMS, cleanUrl, glob, pack, ser, uuid7 } from './util.js';

/** Copy of the protocol type so the published .d.ts does not import the private workspace package. */
export type ConsentCategory = 'necessary' | 'analytics' | 'replay' | 'personalization' | 'marketing';
export type ConsentChoices = Partial<Record<ConsentCategory, boolean>>;
// Fails to compile if the copy drifts from the protocol.
const sameCategories: [ConsentCategory, ProtocolCategory] extends [ProtocolCategory, ConsentCategory] ? true : never = true;
void sameCategories;

export interface InitOptions {
  host: string;
  /** Default: the project's "default environment" setting. */
  environment?: 'prod' | 'dev';
  /** App version, sent as `app_version` and with every `$error`. */
  release?: string;
  autocapture?: boolean; pageviews?: boolean; errors?: boolean; network?: boolean; vitals?: boolean; frustration?: boolean;
  /** Console levels captured. When omitted, the project setting applies (remote config), else warn+error: console.log often carries personal data. */
  console?: ('log' | 'info' | 'warn' | 'error' | 'debug')[] | false;
  /** Extra query params stripped from every URL we record. */
  sensitiveParams?: string[];
  batchInterval?: number; batchSize?: number; flagsPollMs?: number;
  /** Logs, once each, what keeps events from arriving and how to fix it (missing key or host, refused key or origin, no consent banner published). */
  debug?: boolean;
}
/**
 * p: source of a consent proof the server has not acknowledged yet (re-sent on the next load).
 * x: the visitor also refused the exempt measurement (optOut(), or the banner's own control). It outlives a new policy version, not the validity.
 */
type Stored = { id: string; v: number; t: number; c: Choices; p?: ConsentRecord['source']; x?: 1 };
type Sess = { id: string; t: number; u: number; v: number; n: number };
type Mode = 'wait' | 'off' | 'mem' | 'full';

const CATS: ConsentCategory[] = ['necessary', 'analytics', 'replay', 'personalization', 'marketing'];
const CFG_TTL = 864e5; // a cached remote config is a hint for one day at most
const SESSION_MS = 30 * 60e3, QUEUE_MAX = 2000, QUEUE_BYTES = 1.5e6, PRE_MAX = 100;

let o: Required<Pick<InitOptions, 'batchInterval' | 'batchSize'>> & InitOptions;
// env undefined = the project's default environment, applied by the server.
let key = '', host = '', env: 'prod' | 'dev' | undefined, inited = false;
let cfg: RemoteConfig | null = null;
let ck: Stored | null = null; // stored consent choice
let anonId = 'anon_' + uuid7(), userId: string | null = null, traits: Record<string, unknown> = {};
let pendingId: [string, Record<string, unknown>] | null = null;
let sess: Sess | undefined;
let q: IngestEvent[] = [], pre: IngestEvent[] = [];
const done = new Set<string>(); // ids this tab already sent or dropped: pt_q is shared with the other tabs, and must not get them back
/** Events without the user: no $identify, no id, no identified flag (in place: a batch being sent holds the same objects). */
const anon = (a: IngestEvent[]) => { for (const e of a) if (e.identified) { e.distinct_id = anonId; delete e.identified; } return a.filter((e) => e.event !== '$identify'); };
const mark = (a: IngestEvent[]) => { if (done.size > 5000) done.clear(); a.forEach((e) => done.add(e.id)); };
let proof: Promise<unknown> = Promise.resolve(), proofOf: Stored | undefined;
let timer = 0, saveT = 0, busy = false, adopted = false;
let wasOff = false; // measurement refused at some point on this page
let pvSeen: unknown, pv: IngestEvent | undefined; // the last page view kept (not dropped by a refusal), and its url
let lastHref: string | undefined, ref = '', utm: Record<string, string> = {}, utmAt = 0;
let confirmed = false; // true once the fresh remote config has been loaded (a cached one is only a hint)
let rp: ReplayHandle | null = null, rpLoading = false, rpPaused = false, rpErr = '', bannerOpen = false, managing = false;
/** The server refused a chunk (403): replay switched off there, or no consent on record. Not the site's pause(). */
let rpDenied: '' | 'disabled' | 'no_consent' = '';
let rsSent = ''; // session id + the last `$replay` value queued: the next event after a change, or in a new session, carries the new one
let unManage: (() => void) | undefined;
let syncConsole: (() => void) | undefined;
let fl: ReturnType<typeof createFlags> | undefined;
const navHooks: ((popped?: boolean) => void)[] = []; // popped: popstate, the URL has already changed
const consentSubs = new Set<(c: ConsentChoices | null) => void>();
let lastC = 'null';
let onReady: () => void;
const ready = new Promise<void>((r) => { onReady = r; });

// ---- storage: reads are free, every write is gated by the consent mode ----
const rd = (k: string): any => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } };
const wr = (k: string, v: unknown) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch { /* quota / blocked */ } };
const w = (k: string, v: unknown) => { if (mode() === 'full') wr(k, v); };
// utm_* of the landing page, kept for the tab so the next full page load still carries the campaign. sessionStorage, full mode only.
const UTM_KEY = 'pt_utm';
/** Non-empty utm_* strings, at most UTM_MAX of them (the URL and the storage are both untrusted), each cut to 200 characters. */
const UTM_MAX = 10;
const utmOf = (e: Iterable<[string, unknown]>) => { const r: Record<string, string> = {}; for (const [k, v] of e) { if (Object.keys(r).length >= UTM_MAX) break; if (k.startsWith('utm_') && typeof v === 'string' && v) r[k] = v.slice(0, 200); } return r; };
const dropUtm = () => { try { sessionStorage.removeItem(UTM_KEY); } catch { /* blocked */ } };
/** The stored set, only in full mode and only while the session it belongs to is alive. */
const loadUtm = (): Record<string, string> => {
  if (mode() !== 'full') return {};
  try { const s = JSON.parse(sessionStorage.getItem(UTM_KEY) || 'null'), age = Date.now() - s?.t; return isObj(s) && isObj(s.u) && age >= 0 && age < SESSION_MS ? utmOf(Object.entries(s.u)) : {}; } catch { return {}; }
};
const saveUtm = () => { if (mode() !== 'full' || !Object.keys(utm).length) return; try { sessionStorage.setItem(UTM_KEY, JSON.stringify({ u: utm, t: Date.now() })); } catch { /* quota / blocked */ } };
// Whatever storage holds can have been edited, truncated or written by another version: each read is checked before it is used.
const isObj = (v: any): boolean => !!v && typeof v === 'object' && !Array.isArray(v);
const isCk = (s: any): s is Stored => isObj(s) && isObj(s.c) && typeof s.id === 'string' && typeof s.v === 'number' && typeof s.t === 'number';
const isSess = (s: any): s is Sess => isObj(s) && typeof s.id === 'string' && typeof s.t === 'number';
const isCfg = (c: any): c is RemoteConfig => isObj(c) && isObj(c.sampling) && isObj(c.replay) && (c.consent == null || (isObj(c.consent) && typeof c.consent.version === 'number'));
const sf = (f: () => void) => { try { f(); } catch { /* the SDK must not break the host */ } };
/** Public API: whatever happens inside, the host's call returns. */
const g = <F extends (...a: any[]) => any>(f: F): F => ((...a: unknown[]) => { try { return f(...a); } catch { return undefined; } }) as F;

// ---- consent state ----
/** The settings in force: the banner's, or those of a project without banner (absent: nothing published). */
const pol = () => cfg?.consent ?? cfg?.measurement;
const fresh = (c: Stored) => Date.now() < c.t + (pol()?.validity_days ?? 180) * 864e5;
// A stored choice is unknown until the config (its version and validity) is known: no config, no consent.
const valid = (c: Stored | null): c is Stored => !!c && !!cfg && fresh(c) && (!cfg.consent || c.v === cfg.consent.version);
const allowed = (cat: ConsentCategory) => cat === 'necessary' || (valid(ck) && ck.c[cat] === true);
/** An identified user needs personalization AND the persistent measurement: the exempt measurement stays anonymous. */
const mayIdentify = () => allowed('personalization') && mode() === 'full';
const gpc = () => pol()?.respect_gpc !== false && ((navigator as any).globalPrivacyControl === true || navigator.doNotTrack === '1');
// EU/EEA time zones, outermost regions included (Cyprus, Canaries, Madeira, Azores, Ceuta, French overseas).
const EU_TZ = /^(Europe\/|Asia\/(Nicosia|Famagusta)$|Atlantic\/(Canary|Madeira|Azores|Reykjavik)$|Africa\/Ceuta$|Indian\/(Reunion|Mayotte)$|America\/(Guadeloupe|Martinique|Cayenne|Marigot|St_Barthelemy)$)/;
const likelyEU = () => { try { return EU_TZ.test(Intl.DateTimeFormat().resolvedOptions().timeZone); } catch { return true; } };

/** No banner for this visitor: none published, or a region without banner. */
const nb = () => { const k = cfg?.consent; return !k?.enabled || (k.regions === 'eu' && !likelyEU()); };
function mode(): Mode {
  if (valid(ck) && ck.c.analytics) return 'full';
  // The visitor refused the exempt measurement itself (optOut(), the banner's own control): nothing at all, config or not.
  if (ck?.x && fresh(ck)) return 'off';
  // Exempt measurement (FR-CMP-04) is anonymous and in memory only, so it needs no consent: a refusal in the banner switches off the
  // persistent id, replay and identify, not this. A GPC/DNT signal stops it, because that one is an explicit "do not track me".
  // A refusal kept from before the banner was switched off, or from outside its regions, still counts as a refusal.
  if (valid(ck)) return !nb() && pol()?.exempt_analytics && !gpc() ? 'mem' : 'off';
  if (!cfg) return 'wait';
  if (gpc()) return 'off';
  // No banner or a region without banner: cookieless, in-memory measurement only.
  if (nb()) return 'mem';
  return cfg.consent!.exempt_analytics ? 'mem' : 'wait';
}
/** The strict exempt measurement: in memory, and only STRICT_EVENTS with no campaign, a referrer cut to its site, no flags. */
const strict = () => mode() === 'mem' && !!pol()?.exempt_analytics;
/** narrow() of the lazy strict.js, once loaded: until then, events marked `$strict` are not sent. */
let nar: ((e: IngestEvent) => IngestEvent) | undefined, narP: Promise<void> | undefined;
function cs(): ConsentState {
  const c = valid(ck) ? ck : null;
  // Exempt measurement says analytics: true even after a refusal (the receipt in consent_logs keeps the refusal), like Android's allowed().
  return { id: c?.id, version: c?.v, categories: mode() === 'mem' ? { ...c?.c, analytics: true } : c ? c.c : {} };
}

// ---- network ----
/** Every pending sleep: 'online' wakes them all (a single shared variable lost all but the last). */
const wakers = new Set<() => void>();
const sleep = (ms: number) => new Promise<void>((res) => { const wk = () => { clearTimeout(t); wakers.delete(wk); res(); }, t = setTimeout(wk, ms); wakers.add(wk); });
/**
 * Exponential backoff on network errors, 429 and 5xx; any other status is final (never retried). `ok` is asked before each attempt:
 * when it turns false (consent withdrawn) the retries stop and null comes back.
 */
async function req(url: string, init: RequestInit, tries = Infinity, ok?: () => boolean): Promise<Response | null> {
  for (let i = 0; ; i++) {
    if (ok && !ok()) return null;
    let r: Response | null = null;
    try { r = await fetch(url, { credentials: 'omit', ...init }); } catch { /* offline */ }
    if (r && r.status !== 429 && r.status < 500) return hint(r), r;
    if (i + 1 >= tries) return r;
    await sleep(Math.min(3e5, Math.max((Number(r?.headers.get('retry-after')) || 0) * 1000, Math.min(3e5, 1000 * 2 ** i) * (0.5 + Math.random() / 2)))); // Retry-After: 86400 would block the queue for a day
  }
}
const post = async (path: string, json: string | Blob, tries?: number, keepalive?: boolean, ok?: () => boolean) => (await req(host + path, { method: 'POST', body: await pack(json), keepalive }, tries, ok))?.status ?? 0;
const getJson = async (path: string, body?: unknown) => {
  try {
    const r = await req(host + path, body ? { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'text/plain' } } : {}, 1);
    return r?.ok ? await r.json().catch(() => null) : null;
  } catch { return null; }
};
// ---- events ----
const LEVELS = ['log', 'info', 'warn', 'error', 'debug'];
/**
 * Console levels: the init option wins, then the project's remote setting, then warn+error. Without the init option nothing is
 * captured until the fresh config gives the project's policy (a project that turned console capture off sends nothing).
 */
const consoleLevels = (): string[] | false => {
  if (o?.console === undefined && !confirmed) return false;
  const c = o?.console !== undefined ? o.console : cfg?.replay.console;
  return c === false ? false : Array.isArray(c) ? c.filter((l) => LEVELS.includes(l)) : ['warn', 'error'];
};
const drop = () => [...SENSITIVE_PARAMS, ...(o?.sensitiveParams ?? []), ...(cfg?.replay.mask.ignore_url_params ?? [])].map((s) => s.toLowerCase());
function props(): Record<string, unknown> {
  const d = document.documentElement;
  return { url: cleanUrl(location.href, drop()), referrer: ref, lang: navigator.language, viewport_w: d.clientWidth, viewport_h: d.clientHeight, platform: 'web', app_version: o.release, ...utm };
}
function sid(): string {
  const t = Date.now();
  const s = !sess || t - sess.t > SESSION_MS ? (mode() === 'full' ? rd('pt_s') : null) : sess; // an expired tab joins a session another tab kept alive
  const c: Sess = isSess(s) && t - s.t <= SESSION_MS ? s : { id: uuid7(), t, u: Math.random(), v: Math.random(), n: 0 };
  c.t = t;
  return (sess = c).id;
}
function capture(name: string, p: Record<string, unknown> = {}, extra: Partial<IngestEvent> = {}) {
  try {
    // ser: what is queued is what will be sent. A prop that cannot be serialised (circular, BigInt) would otherwise stay at the head of the queue and block every later batch.
    const e = ser<IngestEvent>({ id: uuid7(), event: name, ts: new Date().toISOString(), distinct_id: userId ?? anonId, session_id: sid(), environment: env, props: { ...props(), ...p }, ...extra, ...(userId && { identified: true }) });
    if (!e) return;
    route(e);
    trigger(name);
  } catch { /* never throws into the page */ }
}
function route(e: IngestEvent) {
  const m = mode();
  if (m === 'wait' || !cfg) { pre.push(e); if (pre.length > PRE_MAX) pre.shift(); return; }
  if (m === 'off') return;
  if (e.event === '$pageview') pvSeen = (pv = e).props?.url;
  if (strict()) {
    // Only page views, clicks and scroll depth (debug mode explains it once, when the config arrives).
    if (!STRICT_EVENTS.includes(e.event)) return;
    e.props!.$strict = true; // no campaign, referrer cut to its site: applied when sent (batchBody)
    narP ||= import('./strict.js').then((m) => { nar = m.narrow; }, () => {});
  }
  const s = cfg.sampling;
  sid();
  if (sess!.u >= s.sessions || (e.event !== '$identify' && Math.random() >= s.events)) return;
  const st = rWhy();
  if (st && (e.event === '$pageview' || sess!.id + st !== rsSent)) { e.props!.$replay = st; rsSent = sess!.id + st; }
  if (q.push(e) > QUEUE_MAX) mark([q.shift()!]);
  if (q.length >= o.batchSize) void flush();
  else timer ||= setTimeout(() => { timer = 0; void flush(); }, o.batchInterval) as unknown as number;
  saveT ||= setTimeout(() => { saveT = 0; saveQ(); }, 1000) as unknown as number;
}
function saveQ() {
  if (mode() !== 'full') return;
  try {
    // pt_q is shared by the tabs: merged by event id (what another tab queued stays, what this tab sent or dropped does not come back).
    const mine = new Set(q.map((e) => e.id)), other = rd('pt_q');
    const theirs = Array.isArray(other) ? other.filter((e) => isObj(e) && typeof e.id === 'string' && !mine.has(e.id) && !done.has(e.id)) : [];
    let keep = [...(allowed('personalization') ? theirs : anon(theirs)), ...q].slice(-QUEUE_MAX);
    while (keep.length > 1 && JSON.stringify(keep).length > QUEUE_BYTES) keep = keep.slice(keep.length >> 1);
    wr('pt_q', keep.length ? keep : null);
  } catch { /* nothing to save */ }
  saveSess();
}
/**
 * The one place that writes `pt_s`, and the chunk counter's owner: another tab of the same session may have used numbers since, so the
 * counter is re-read first and only ever goes up (numbers already used must never come back). `take` numbers are reserved at once,
 * and the first is returned (a reload would reuse numbers the server already holds: it answers them as duplicates, and those chunks are lost).
 */
function saveSess(take = 0): number {
  if (!sess) return 0;
  const s = rd('pt_s'), n = Math.max(sess.n, s?.id === sess.id ? ~~s.n : 0); // ~~: a corrupted value counts as 0
  sess.n = n + take;
  w('pt_s', sess);
  return n;
}
// A strict event goes out narrowed, or not at all (strict.js blocked, or not loaded yet when the page is left).
const batchBody = (batch: IngestEvent[]) => JSON.stringify({ api_key: key, sent_at: new Date().toISOString(), consent: cs(), batch: nar ? batch.map(nar) : batch.filter((e) => !e.props?.$strict) });
const canSend = () => { const m = mode(); return m === 'mem' || m === 'full'; };
let wgen = 0; // bumped by every withdrawal: a batch prepared before it is never (re)sent after it, even when the exempt measurement goes on

/** Debug mode: explains a refusal or a setup gap, once. The text lives in a lazy chunk (hints.ts), so the core stays small. */
const hint = (a: unknown) => o?.debug && import('./hints.js').then((m) => m.explain(a, host, key), () => {});

const ack = (batch: IngestEvent[]) => { const sent = new Set(batch); q = q.filter((e) => !sent.has(e)); mark(batch); };

async function flush() {
  if (busy || !q.length || !canSend()) return;
  busy = true;
  const gen = wgen, live = () => gen === wgen && canSend();
  try {
    await proof; // the consent proof must reach the server before the events that rely on it
    await narP; // strict.js, once the strict measurement has queued something
    while (q.length && live()) {
      const batch = q.slice(0, 100);
      const r = await req(host + '/i/v1/events', { method: 'POST', body: await pack(batchBody(batch)) }, Infinity, live);
      if (!r) break; // consent withdrawn while it was being retried: nothing more is sent
      ack(batch);
      saveQ();
    }
  } catch { /* a timer calls this: it must not reject */ } finally { busy = false; }
}
function onHide() {
  sf(saveQ);
  // In full measurement, while the proof of the choice is not acknowledged: events and replay chunks wait (saved) so that it reaches the server first, on the next page.
  // The exempt measurement (nothing saved, nothing relying on a proof) is sent as usual.
  sf(() => { if (!(ck?.p && mode() === 'full')) rp?.beacon(); });
  sf(() => {
    while (q.length && canSend() && !(ck?.p && mode() === 'full')) {
      const batch = q.slice(0, 25);
      if (!navigator.sendBeacon?.(host + '/i/v1/events', new Blob([batchBody(batch)], { type: 'text/plain' }))) break;
      ack(batch);
    }
  });
  sf(saveQ);
}

// ---- consent ----
function adopt() {
  const old = anonId;
  anonId = rd('pt_id') || anonId;
  wr('pt_id', anonId);
  const s = rd('pt_s'), was = sess?.id;
  if (isSess(s) && Date.now() - s.t < SESSION_MS) sess = s;
  const u = rd('pt_u');
  if (isObj(u) && u.u && typeof u.u === 'string' && allowed('personalization')) { userId = u.u; traits = isObj(u.tr) ? u.tr : {}; }
  const stored = rd('pt_q');
  if (Array.isArray(stored)) { const ok = stored.filter((e) => isObj(e) && typeof e.id === 'string' && typeof e.event === 'string'); q = [...(allowed('personalization') ? ok : anon(ok)), ...q]; }
  for (const e of [...q, ...pre]) {
    if (e.distinct_id === old) e.distinct_id = anonId;
    if (was && sess && e.session_id === was) e.session_id = sess.id; // buffered before the choice: one session id for the whole page
  }
  if (!Object.keys(utm).length) utm = loadUtm(); // this page's own utm_* win over the stored ones
  saveUtm();
  adopted = true;
}
/** The fresh config. A failure (offline, 5xx) is retried with a growing delay, and at once when the browser comes back online: the page must not stay in 'wait' for ever. */
let cfgT = 0, cfgBusy = false;
async function loadCfg(n = 0) {
  if (cfgBusy || confirmed) return;
  cfgBusy = true; clearTimeout(cfgT);
  try {
    const r = await req(`${host}/i/v1/config?key=${encodeURIComponent(key)}`, {}, 5);
    const fresh = r?.ok ? await r.json().catch(() => null) : null;
    if (isCfg(fresh)) {
      hint(fresh);
      cfg = fresh; confirmed = true; w('pt_cfg', { t: Date.now(), c: fresh });
      if (!valid(ck)) { rp?.stop(); rp = null; } // the policy changed: the cached choice no longer holds
      onConfig(); onReady();
    }
  } catch { /* retried below */ } finally { cfgBusy = false; }
  if (!confirmed) cfgT = setTimeout(() => void loadCfg(n + 1), Math.min(3e5, 3e4 * 2 ** n)) as unknown as number;
}
/** Withdrawal (FR-CMP-07): persistent identifier gone, send queues emptied. The consent record itself stays: it remembers the refusal. */
const forget = () => { ['pt_id', 'pt_s', 'pt_q', 'pt_u', 'pt_cfg', 'pt_flags'].forEach((k) => wr(k, null)); dropUtm(); };
function wipe() {
  wgen++;
  forget();
  userId = null; traits = {}; utm = {}; // the campaign goes with the rest: a later opt-in must not write it back
  // A page that never persisted anything has nothing to forget: when the exempt measurement goes on, it keeps its in-memory id, session and queue.
  if (adopted || mode() !== 'mem') { if (q.includes(pv!)) pvSeen = 0; q = []; pre = []; sess = undefined; anonId = 'anon_' + uuid7(); }
  adopted = false;
}
/** Tells the site (consent.onChange, window 'pt:consent') whenever the effective choice changes, null included. */
function notify() {
  const c = consent.get(), j = JSON.stringify(c);
  if (j === lastC) return;
  lastC = j;
  consentSubs.forEach((f) => { try { f(c); } catch { /* a site callback must not break the SDK */ } });
  dispatchEvent(new CustomEvent('pt:consent', { detail: c }));
}
function settle() {
  notify();
  const m = mode();
  if (m !== 'full' && rp) { rp.stop(); rp = null; } // the recorder runs with the persistent measurement only
  if (m === 'full' && !adopted) adopt();
  if (m === 'wait') return;
  if (m !== 'full') dropUtm(); // a leftover from a time consent was given: it is not read, and not kept
  pre.splice(0).forEach((e) => m !== 'off' && route(e));
  if (m === 'off') wasOff = true;
  // Accepted after a refusal: the view of the current page was dropped, so it is counted now. Without it the visit has clicks but no page.
  // Not when this page's view was already kept (by the exempt measurement, before a refusal of it).
  else if (wasOff) { wasOff = false; if (o.pageviews !== false && pvSeen !== lastHref) { lastHref = undefined; sf(pageview); } }
  activateScripts();
  maybeReplay();
  if (pendingId && mayIdentify()) { identify(...pendingId); pendingId = null; }
  saveQ();
  if (q.length && canSend()) timer ||= setTimeout(() => { timer = 0; void flush(); }, o.batchInterval) as unknown as number; // events kept from a previous page
}
/** x: the exempt measurement is refused too. Kept from the previous choice until analytics is accepted. */
function apply(choices: Choices, source: ConsentRecord['source'], x = !!ck?.x) {
  const prev = valid(ck) ? ck.c : null;
  const c: Choices = { ...choices, necessary: true };
  const withdrew = source === 'withdraw' || (!!prev && CATS.some((k) => prev[k] && !c[k]));
  ck = { id: ck?.id || uuid7(), v: cfg?.consent?.version ?? 0, t: Date.now(), c, p: withdrew ? 'withdraw' : source, ...(x && !c.analytics && { x: 1 as const }) };
  wr('pt_consent', ck);
  sendProof(ck);
  effects(c);
}
/** What a choice changes, whoever made it (this tab, or another one: 'storage'). */
function effects(c: Choices | null) {
  if (!c?.analytics) wipe();
  else if (!c.personalization) dropUser();
  if (!c?.replay) { rp?.stop(); rp = null; }
  settle();
  fl?.reset();
}
/** Personalization withdrawn: the user is forgotten, and so is what is already queued (id, traits, $identify), here and in pt_q. */
function dropUser() {
  userId = null; traits = {}; pendingId = null; wr('pt_u', null);
  mark(q.filter((e) => e.event === '$identify'));
  q = anon(q); pre = anon(pre);
  saveQ();
}
/** keepalive: the proof must survive a navigation right after "Accept". Kept as pending (c.p) until a 2xx. */
function sendProof(c: Stored) {
  proofOf = c;
  const rec: ConsentRecord = { api_key: key, consent_id: c.id, policy_version: c.v, choices: c.c, source: c.p! };
  proof = proof.then(async () => {
    const st = await post('/i/v1/consent', JSON.stringify(rec), 6, true);
    // Final: 2xx, or a 4xx that retrying cannot change (it would otherwise be sent again on every page load, for ever).
    if ((st > 199 && st < 300) || (st > 399 && st < 500 && ![408, 425, 429].includes(st))) { delete c.p; if (ck === c) wr('pt_consent', c); }
  }).catch(() => {}); // a rejected link would fail every later `await proof` (flush, replay chunks) for the rest of the page
}
function activateScripts() {
  if (!cfg || !confirmed) return;
  document.querySelectorAll<HTMLScriptElement>('script[type="text/plain"][data-pt-category]').forEach((s) => {
    if (!allowed(s.dataset.ptCategory as ConsentCategory)) return;
    const n = document.createElement('script');
    for (const a of Array.from(s.attributes)) if (a.name !== 'type' && a.name !== 'data-pt-category') n.setAttribute(a.name, a.value);
    if (s.nonce) n.nonce = s.nonce; // the attribute reads back empty on a live element: the CSP nonce is only in the property
    if (s.src && !s.hasAttribute('async')) n.async = false; // inserted scripts are async by default: keep the order the page wrote them in
    n.text = s.text;
    s.replaceWith(n);
  });
}
async function showBanner(manage: boolean) {
  const k = cfg?.consent;
  if (!k || bannerOpen) return;
  bannerOpen = true;
  try {
    const m = await import('./consent.js');
    m.show({ cfg: k, current: manage && ck ? ck.c : null, onChoice: (c, x) => apply(c, 'banner', x), onClose: () => { bannerOpen = false; void manageButton(); } });
    unManage?.(); unManage = undefined; // only once the banner is up: if the module fails to load, or the banner fails to build, the "manage" button stays
  } catch { bannerOpen = false; void manageButton(); }
}
/** Floating "Manage my cookies" once a choice exists, unless the site has its own [data-pt-consent-open] link. */
async function manageButton() {
  const k = cfg?.consent;
  if (!k?.enabled || !valid(ck) || bannerOpen || unManage || managing || typeof document === 'undefined') return;
  managing = true;
  try {
    if (document.readyState === 'loading') await new Promise((r) => document.addEventListener('DOMContentLoaded', r, { once: true }));
    await new Promise((r) => setTimeout(r, 1000)); // let a client-rendered app draw its own footer link first
    if (bannerOpen || unManage || document.querySelector('[data-pt-consent-open]')) return;
    unManage = (await import('./consent.js')).manage(k, () => void showBanner(true));
  } catch { /* chunk blocked */ } finally { managing = false; }
}
function onConfig() {
  // Expired, or another policy version: nothing persistent may stay behind, in storage or already loaded in memory (no choice at all: another tab may have stored its own).
  if (ck && !valid(ck)) adopted ? wipe() : forget();
  if (ck?.p && ck !== proofOf && valid(ck)) sendProof(ck); // never acknowledged (offline, tab closed): before any event
  syncConsole?.();
  settle();
  fl?.reset(); // flags that need the server (and consent to ask it) can be evaluated now
  const k = cfg?.consent;
  if (k?.enabled && !valid(ck) && !gpc() && (k.regions === 'always' || likelyEU())) void showBanner(false);
  else void manageButton();
}

// ---- replay (lazy) ----
/**
 * The replay decision, sent as `$replay` so the dashboard can say why a session has no replay. Undefined while the fresh config is
 * unknown. 'on' also before the recorder has loaded: a failed load turns it into 'script_blocked'. `t`: a trigger just fired.
 */
function rWhy(t?: boolean): ReplayState | undefined {
  const r = cfg?.replay, g = r?.triggers;
  if (!confirmed || !r) return;
  sid();
  return rpDenied || (rpPaused ? 'paused' : !r.enabled ? 'disabled'
    : mode() !== 'full' ? (!valid(ck) && nb() ? (cfg!.consent?.enabled ? 'out_of_region' : 'no_banner') : 'no_consent') : !allowed('replay') ? 'no_consent'
    : rpErr === sess!.id ? 'script_blocked' : rp || rpLoading || t || sess!.v < r.sample_rate ? 'on'
    : g && (g.on_error || g.events?.length || g.url_patterns?.length) ? 'trigger_not_met' : 'not_sampled');
}
function maybeReplay(triggered = false) {
  if (typeof document === 'undefined' || rp || rpLoading) return;
  const w = rWhy(triggered);
  if ((w !== 'on' && w !== 'script_blocked') || sess!.u >= cfg!.sampling.sessions) return; // a failed load is tried again (offline, then online)
  const r = cfg!.replay;
  rpLoading = true;
  import('./replay.js').then((m) => {
    if (rp || mode() !== 'full' || !allowed('replay')) return;
    const path = (s: string, n: number) => `/i/v1/replay/${s}/chunks?key=${encodeURIComponent(key)}&seq=${n}`;
    rp = m.start({
      cfg: r, dropParams: drop(), sessionId: sid, distinctId: () => userId ?? anonId, consent: cs,
      nextSeq: () => { sid(); return saveSess(1); },
      post: async (s, n, json) => { await proof; const st = await post(path(s, n), json, 6, false, () => mode() === 'full' && allowed('replay')); if (st === 403) { rp?.stop(); rp = null; rpDenied = cfg?.replay.enabled === false ? 'disabled' : 'no_consent'; } return st; },
      beacon: (s, n, body) => !!navigator.sendBeacon?.(host + path(s, n), typeof body === 'string' ? new Blob([body], { type: 'text/plain' }) : body),
    });
    rpErr = '';
  }).catch(() => {
    // The lazy chunk was blocked (CSP, ad blocker, CORS) or the recorder failed to start (old browser): what is still queued says so.
    rpErr = sess!.id;
    for (const e of q) if (e.props?.$replay === 'on') e.props.$replay = 'script_blocked';
  }).finally(() => { rpLoading = false; });
}
function trigger(name: string) {
  const t = cfg?.replay.triggers;
  if (!t || rp) return;
  const path = location.pathname + location.search;
  // Lists only (a string `events` would substring-match), strings only, `on_error` strictly true: same reading as the Android SDK.
  const any = (a: unknown, f: (s: string) => boolean) => Array.isArray(a) && a.some((s) => typeof s === 'string' && f(s));
  if ((name === '$error' && t.on_error === true) || any(t.events, (e) => e === name) || (name === '$pageview' && any(t.url_patterns, (p) => glob(p, path)))) maybeReplay(true);
}

// ---- pageviews (History API + popstate) ----
function pageview() {
  const href = cleanUrl(location.href, drop());
  if (href === lastHref) return;
  ref = lastHref ?? (document.referrer ? cleanUrl(document.referrer, drop()) : ''); // cleanUrl('') resolves to the current page
  lastHref = href;
  const fresh = utmOf(new URL(location.href).searchParams);
  if (Object.keys(fresh).length) utm = fresh; // a new campaign replaces the old one, it does not mix with it
  else if (Date.now() - utmAt >= SESSION_MS) utm = {}; // a page left open for more than a session: its campaign is over
  utmAt = Date.now();
  saveUtm();
  capture('$pageview');
}
function watchNavigation() {
  for (const m of ['pushState', 'replaceState'] as const) {
    const orig = history[m];
    history[m] = function (this: History, ...a: Parameters<History['pushState']>) {
      navHooks.forEach((f) => sf(() => f()));
      const r = orig.apply(this, a);
      sf(pageview);
      return r;
    };
  }
  addEventListener('popstate', () => { navHooks.forEach((f) => sf(() => f(true))); sf(pageview); });
}

// ---- public API ----
export const init = g((publicKey: string, options: InitOptions) => {
  // Refused before anything is installed: a missing host would otherwise throw half-way, leaving listeners and patches in place.
  if (inited || typeof window === 'undefined') return;
  o = { batchInterval: 5000, batchSize: 20, ...options };
  if (!publicKey || typeof publicKey !== 'string' || typeof o.host !== 'string' || !o.host.trim()) return hint(publicKey);
  inited = true;
  key = publicKey;
  host = o.host.replace(/\/$/, '');
  env = o.environment;
  ck = rd('pt_consent');
  if (!isCk(ck)) ck = null;
  utmAt = Date.now();
  const stored = ck?.c.analytics ? rd('pt_cfg') : null, age = Date.now() - stored?.t, cached = isObj(stored) && age >= 0 && age < CFG_TTL ? stored.c : null; // {t, c}: older, future-dated or unstamped copies are ignored
  if (isCfg(cached) && cached.consent?.version === ck!.v) { cfg = cached; onConfig(); utm = loadUtm(); } // same policy version: safe to trust the stored choice
  fl = createFlags({ // after the cached config: its cache is only readable once mode() can be 'full'
    key, env, pollMs: o.flagsPollMs ?? 30000, capture, json: getJson, id: () => userId ?? anonId,
    props: () => ({ ...props(), $platform: 'web', ...traits }),
    load: () => (mode() === 'full' ? localStorage.getItem('pt_flags') : null), save: (v) => w('pt_flags', JSON.parse(v)),
    canPost: () => canSend(), off: () => !cfg || strict(),
  });
  void loadCfg();

  const nav = (cb: (popped?: boolean) => void) => { navHooks.push(cb); };
  if (o.autocapture !== false) installScroll(capture, nav, () => lastHref ?? undefined);
  addEventListener('online', () => { wakers.forEach((f) => f()); void loadCfg(); });
  // Another tab changed the choice: this one follows (a withdrawal there must stop this tab too). 'storage' never fires in the tab that wrote.
  addEventListener('storage', (e) => {
    if (e.key && e.key !== 'pt_consent') return;
    sf(() => {
      const was = mode(), prev = valid(ck) ? ck.c : null, s = rd('pt_consent');
      ck = isCk(s) ? s : null;
      const c = valid(ck) ? ck.c : null;
      if (JSON.stringify(c) !== JSON.stringify(prev) || mode() !== was) effects(c);
    });
  });
  // Any element with data-pt-consent-open (a footer "Manage my cookies" link) reopens the banner, no code needed.
  document.addEventListener('click', (e) => {
    if (!(e.target as Element | null)?.closest?.('[data-pt-consent-open]')) return;
    e.preventDefault();
    void consent.open();
  });
  addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') { if (!rpPaused) rp?.resume(); return; }
    onHide();
    rp?.pause(); // no recording, and no session kept alive, in a hidden tab
  });
  addEventListener('pagehide', onHide);
  if (o.pageviews !== false) { watchNavigation(); pageview(); }
  const onError = o.autocapture !== false ? installClicks(capture, nav, { frustration: o.frustration !== false }) : undefined;
  syncConsole = installDebug(capture, {
    errors: o.errors !== false, network: o.network !== false, vitals: o.vitals !== false,
    console: consoleLevels, drop, host, release: o.release, onError,
  }, nav);
  document.addEventListener('DOMContentLoaded', activateScripts);
});

export const track = g((event: string, p?: Record<string, unknown>) => { if (inited && event && typeof event === 'string') capture(event, p); });

export const identify = g((userId_: string, t: Record<string, unknown> = {}) => {
  if (typeof userId_ === 'number' && Number.isFinite(userId_)) userId_ = String(userId_); // a numeric id is an id
  if (!inited || !userId_ || typeof userId_ !== 'string') return;
  t = ser(isObj(t) ? t : {}) ?? {}; // traits that cannot be serialised are dropped, the identification is kept
  if (!mayIdentify()) { pendingId = [userId_, t]; return; } // applied when consent is granted
  const anonymous_id = anonId;
  traits = { ...(userId === userId_ ? traits : {}), ...t }; // another user: nothing of the previous one's traits
  userId = userId_;
  w('pt_u', { u: userId, tr: traits });
  capture('$identify', {}, { anonymous_id, traits: t });
  fl?.reset();
});

export const reset = g(() => {
  userId = null; traits = {}; pendingId = null; sess = undefined;
  anonId = 'anon_' + uuid7();
  wr('pt_u', null); wr('pt_s', null);
  w('pt_id', anonId);
  fl?.reset();
});

const after = (f: () => void) => (cfg ? f() : void ready.then(f)); // a call made before init() is applied once the config is known: a refusal is never dropped
export const optIn = g((cats?: ConsentCategory[]) => after(() => apply(Object.fromEntries((cats ?? CATS).map((k) => [k, true])), 'api')));
/** Refuses everything, the exempt measurement included (remembered for the consent validity, 180 days without a banner). */
export const optOut = g(() => {
  // Config not known yet: the refusal is written now (on the version of the choice it replaces), or a reload before the config arrives
  // would find the old "analytics: true", and the events held until then would go out with the exempt measurement.
  if (!cfg) { ck = { id: uuid7(), v: 0, ...(isCk(ck) && ck), c: { necessary: true }, t: Date.now(), p: 'withdraw', x: 1 }; wr('pt_consent', ck); wipe(); notify(); }
  after(() => apply({}, 'withdraw', true)); // its receipt on the real policy version (the server answers a repeat with the same row)
});

export const consent = {
  open: g(() => ready.then(() => showBanner(true))),
  /** The visitor's choice per category, or null while there is none (or it expired, or the policy version changed). */
  get: g((): ConsentChoices | null => (valid(ck) ? { ...ck.c } : null)),
  /** Called with consent.get() each time it changes; returns the unsubscribe function. */
  onChange: g((cb: (c: ConsentChoices | null) => void) => { consentSubs.add(cb); return () => { consentSubs.delete(cb); }; }),
};
export const replay = {
  pause: g(() => { rpPaused = true; rp?.pause(); }),
  resume: g(() => { rpPaused = false; rpDenied = ''; rp ? rp.resume() : maybeReplay(); }), // also retries after a server refusal, as before
};
export const flags = {
  isEnabled: g((k: string) => fl?.isEnabled(k) ?? false),
  getVariant: g((k: string) => fl?.getVariant(k)),
  getPayload: g((k: string) => fl?.getPayload(k)),
  reload: g(() => fl?.reload()),
  onChange: g((cb: () => void) => fl?.onChange(cb) ?? (() => {})),
};
