import '@rrweb/replay/dist/style.css';
import './player.css';
import type { Engine } from './engine.js';
import { DomEngine } from './dom-engine.js';
import { FramesEngine } from './frames-engine.js';
import { restartAt } from './checkpoints.js';
import { labelBatches } from './labels.js';
import { parseParentMessage, LOG_LEVELS, PROTOCOL_VERSION, SPEEDS, type ChunkEntry, type ConsoleEntry, type LoadMeta, type Marker, type NetworkEntry, type PlayerMessage, type PlayerMode, type Segment } from './messages.js';
import { addRange, contextAt, loadedInactiveRanges, skipTarget, type Range } from './activity.js';
import { filterConsole, filterNetwork, fmtMs, fmtSize, isFailed, reqStart, waterfall, type Level } from './panels.js';

const TEXTS = {
  fr: { play: 'Lecture', pause: 'Pause', speed: 'Vitesse de lecture', skip: 'Sauter les inactivités (S)', panel: 'Réseau et console', fs: 'Plein écran', net: 'Réseau', con: 'Console', seek: 'Position de lecture', loading: 'Chargement',
      skipped: 'Inactivité ignorée', filter: 'Filtrer', errors: 'Erreurs', empty: 'Aucune entrée', url: 'Page courante', viewport: 'Taille de la fenêtre', inactive: 'inactif',
      live: 'En direct', liveHint: 'Vous suivez la visite en direct', back: 'Revenir au direct', backShort: 'Direct', backHint: 'Revenir au direct (L)' },
  en: { play: 'Play', pause: 'Pause', speed: 'Playback speed', skip: 'Skip inactivity (S)', panel: 'Network and console', fs: 'Fullscreen', net: 'Network', con: 'Console', seek: 'Playback position', loading: 'Loading',
      skipped: 'Inactivity skipped', filter: 'Filter', errors: 'Errors', empty: 'No entries', url: 'Current page', viewport: 'Viewport size', inactive: 'inactive',
      live: 'Live', liveHint: 'You are following the visit live', back: 'Back to live', backShort: 'Live', backHint: 'Back to live (L)' },
};
/** The dashboard's language (`lang` message), the browser's until it is known. */
let T = TEXTS[navigator.language.startsWith('fr') ? 'fr' : 'en'];

const $ = <T extends Element = HTMLElement>(id: string) => document.getElementById(id) as unknown as T;
const stage = $('stage'), track = $('track'), thumb = $('thumb'), fill = $('fill'), buffered = $('buffered');
const root = document.documentElement;
// nosemgrep: javascript.browser.security.wildcard-postmessage-configuration.wildcard-postmessage-configuration
const send = (m: PlayerMessage) => parent.postMessage(m, '*'); // NOSONAR S2819: parent origin is unknown from an opaque origin; payloads carry no secret

let engine: Engine | undefined;
let meta: LoadMeta = { totalChunks: 0 };
let mode: PlayerMode = 'dom';
let next = 0; // next seq to deliver to the engine
const pending = new Map<number, unknown>();
const requested = new Set<number>();
let pendingSeek: number | undefined;
let resumeAfterSeek = false; // a far seek during playback: play again once the target is applied
let speed = 1, skip = true, wantPlay = false, pageView = false; // inactivity skipping is on by default, like PostHog (the dashboard sends the saved preference)
let markers: Marker[] = [];
let lastSent = 0;
let dragging = false, dragMs = 0;
let live = false; // the visit is still going on: the end of the data is not the end of the replay
let following = false; // live, and the viewer watches its latest moment (not paused, not looking at an earlier one)
const seen = new Set<string>();

const total = () => meta.durationMs ?? (meta.chunks?.length ? meta.chunks[meta.chunks.length - 1].last_ts - meta.chunks[0].first_ts : engine?.loadedEnd() ?? 0);
/** m:ss (h:mm:ss past an hour), whole seconds rounded down: the dashboard writes positions the same way (story.text.ts clock()). */
const fmt = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), two = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
};

// ---- labels ----
const setLabel = (id: string, text: string) => { $(id).setAttribute('aria-label', text); $(id).title = text; };
function labels() {
  setLabel('play', wantPlay ? T.pause : T.play); setLabel('speed', T.speed); setLabel('skip', T.skip); setLabel('panel-btn', T.panel); setLabel('fs', T.fs);
  track.setAttribute('aria-label', T.seek); $('tab-net').textContent = T.net; $('tab-con').textContent = T.con;
  $('ic-play').toggleAttribute('hidden', wantPlay); $('ic-pause').toggleAttribute('hidden', !wantPlay);
  $('speed').textContent = `${speed}×`;
  $('skip').setAttribute('aria-pressed', String(skip));
  $<HTMLInputElement>('q').placeholder = T.filter; $('q').setAttribute('aria-label', T.filter);
  $('f-err').textContent = T.errors; $('empty').textContent = T.empty;
  $('live').toggleAttribute('hidden', !live);
  $('live').classList.toggle('on', following);
  $('live').title = following ? T.liveHint : T.backHint;
  $('live-text').textContent = following ? T.live : T.back;
  $('live-short').textContent = following ? T.live : T.backShort;
  root.toggleAttribute('data-live', live);
  $('url').title = T.url; $('vp').title = T.viewport;
}

// ---- chunk delivery (strictly in seq order, from chunk 0 or from a checkpoint) ----
const AHEAD = 4; // chunks requested in parallel ahead of the delivery point
let base = 0; // position the current engine started from (0 or a checkpoint chunk)

/** (Re)creates the engine fed from position `from`; chunks already received from there on are kept. */
function startEngine(from: number) {
  engine?.destroy();
  stage.replaceChildren();
  const origin = meta.chunks?.[0]?.first_ts; // times stay relative to chunk 0 whatever the starting chunk
  engine = mode === 'dom' ? new DomEngine(stage, meta.base, origin) : new FramesEngine(stage, origin);
  engine.setSpeed(speed);
  if (pageView) engine.setPageView?.(true, reportPage);
  base = next = from;
  for (const k of [...pending.keys()]) if (k < from) pending.delete(k);
}
/** Asks for the chunks from `seq` on, AHEAD at a time (answers can come back in any order). */
function request(seq: number) {
  for (let s = seq; s < Math.min(meta.totalChunks, seq + AHEAD); s++) {
    if (pending.has(s) || requested.has(s)) continue;
    requested.add(s);
    send({ type: 'needChunk', seq: s });
  }
}
function loaded() { return next; }
function onChunk(seq: number, data: unknown) {
  requested.delete(seq);
  if (!engine || seq < next || seq >= meta.totalChunks) return;
  pending.set(seq, data);
  deliver();
}
function deliver() {
  if (!engine) return;
  while (pending.has(next)) {
    try {
      engine.addChunk(next, pending.get(next));
    } catch (e) {
      // A chunk the engine cannot take is skipped: the ones after it still play.
      console.warn(`[sheeptrack player] chunk ${next} skipped: ${e instanceof Error ? e.message : String(e)}`);
    }
    cover(next);
    pending.delete(next++);
  }
  engine.setComplete(!live && next >= meta.totalChunks);
  // Click labels read in the recorded page: plain text only (SEC-07), so the dashboard can tell "Click on « Pay »".
  const found = engine.takeLabels?.();
  // In batches: the dashboard keeps at most LABELS_MAX per message, and a long session prefetched at once can have more clicks.
  for (const items of labelBatches(found ?? [])) send({ type: 'labels', items });
  send({ type: 'progress', loaded: loaded(), total: meta.totalChunks });
  // Everything is loaded and the target is still beyond it (the recorded duration can exceed the last frame): go to the end instead of waiting forever.
  if (pendingSeek !== undefined && (pendingSeek <= engine.loadedEnd() || next >= meta.totalChunks)) {
    engine.seek(Math.min(pendingSeek, engine.loadedEnd()));
    pendingSeek = undefined;
    if (resumeAfterSeek && !dragging) { resumeAfterSeek = false; engine.play(); } // never mid-drag: the release decides (endDrag)
  }
  if (wantPlay && engine.waiting() && !dragging) engine.play();
  request(next); // keeps buffering the rest of the session in the background
  keepUp();
}

// ---- live visit: chunks keep arriving, a few seconds each ----
/**
 * How far before the latest chunk the playback may be while following. A chunk that arrives while the end of the previous one still plays is
 * normal (no jump then); more than this is a pause of the visitor or a delay of the network, which would otherwise add up for the whole visit.
 */
const LIVE_LAG_MS = 3000;
const lastStart = () => { const c = meta.chunks!; return c[c.length - 1].first_ts - c[0].first_ts; };
/** Plays from the start of the latest chunk. */
function toLatest() {
  seek(lastStart());
  if (pendingSeek === undefined) engine?.play(); else resumeAfterSeek = true;
}
function goLive() {
  if (!live) return;
  following = true; wantPlay = true;
  setSpeed(SPEEDS.indexOf(1)); // faster than the visitor would only wait at the end
  toLatest();
  labels();
}
function keepUp() {
  if (!live || !following || dragging || !engine || pendingSeek !== undefined || next < meta.totalChunks) return;
  if (engine.current() < lastStart() - LIVE_LAG_MS) toLatest();
}
/** The viewer chose another moment (or paused): the visit goes on without them until they come back to it. */
function unfollow() { if (following) { following = false; labels(); } }
/** New entries of the index. Entries already known are skipped; a hole would shift every later position, so nothing is taken then. */
function appendChunks(items: ChunkEntry[]) {
  const c = meta.chunks;
  if (!c?.length) return;
  const fresh = items.filter((x) => x.seq >= c.length);
  if (!fresh.length || fresh.some((x, i) => x.seq !== c.length + i)) return;
  const last = c.length - 1, had = finalCovered;
  meta = { ...meta, chunks: [...c, ...fresh], totalChunks: c.length + fresh.length, durationMs: undefined };
  finalCovered = false;
  if (had) cover(last); // it now reaches the start of the next one
  engine?.setComplete(false);
  send({ type: 'progress', loaded: loaded(), total: meta.totalChunks });
  request(next);
  keepUp();
}
function setLive(on: boolean) {
  if (on === live || (on && !meta.chunks?.length)) return;
  live = on; liveSent = '';
  if (on) {
    // The visitor came back: whoever stayed at the end keeps following, whoever watches an earlier moment is left there.
    engine?.setComplete(false);
    if (engine && !dragging && pendingSeek === undefined && next >= meta.totalChunks && engine.current() >= engine.loadedEnd() - 500) { following = true; wantPlay = true; engine.play(); }
  } else {
    following = false;
    engine?.setComplete(next >= meta.totalChunks);
  }
  labels();
}
let liveSent = '';
/** Tells the dashboard who follows, and since when the visitor does nothing in the recording (whole seconds). */
function reportLive() {
  if (!live || !engine || next < meta.totalChunks) return;
  const c = meta.chunks!, idleMs = Math.max(0, Math.floor((engine.loadedEnd() - Math.max(lastAct, c[Math.min(base, c.length - 1)].first_ts - c[0].first_ts)) / 1000) * 1000);
  const key = `${following}|${idleMs}`;
  if (key === liveSent) return;
  liveSent = key;
  send({ type: 'live', following, idleMs });
}

/** A seek the viewer asked for. */
function jump(ms: number) { unfollow(); seek(ms); }
function seek(ms: number) {
  if (!engine) return;
  const to = Math.max(0, Math.min(ms, total() || ms));
  const from = restartAt(meta.chunks, to, base, next);
  if (from !== null) {
    // Far seek: replay from the nearest checkpoint instead of every chunk since the start.
    // Stay paused until the target is applied: the new engine would otherwise play from the checkpoint start.
    // The viewer's intent, not engine.playing(): an engine waiting for chunks reports false while Pause still shows. A drag resumes on release.
    resumeAfterSeek = (wantPlay && !dragging) || engine.playing() || resumeAfterSeek;
    startEngine(from);
    pendingSeek = to;
    deliver();
    return;
  }
  if (to > engine.loadedEnd() && next < meta.totalChunks) { pendingSeek = to; engine.seek(engine.loadedEnd()); request(next); return; }
  pendingSeek = undefined;
  engine.seek(to);
  if (resumeAfterSeek && !dragging) { resumeAfterSeek = false; engine.play(); }
}

// ---- timeline markers (problems and comments, all from the dashboard) ----
/** Replaces every marker: the dashboard sends the whole list each time (a deleted or edited comment must not keep its old marker). */
function setMarkers(items: Marker[]) {
  const host = $('markers');
  host.replaceChildren();
  markers = []; seen.clear();
  const t = total() || 1;
  for (const m of items) {
    const key = `${m.kind}:${Math.round((m.t / t) * 400)}`; // coalesce markers closer than 1/400 of the track
    if (seen.has(key)) continue;
    seen.add(key);
    markers.push(m);
    const b = document.createElement('button');
    b.className = 'marker';
    b.dataset.kind = m.kind;
    b.dataset.t = String(m.t);
    // The kind is only for styling (data-kind): the label is the plain sentence the dashboard sent.
    b.title = m.label ? `${fmt(m.t)} — ${m.label}` : fmt(m.t);
    b.setAttribute('aria-label', b.title);
    b.addEventListener('click', (e) => { e.stopPropagation(); jump(m.t); send({ type: 'markerClick', marker: m }); });
    host.append(b);
  }
  placeMarkers();
}
function placeMarkers() {
  const t = total() || 1;
  for (const b of $('markers').children as HTMLCollectionOf<HTMLElement>) b.style.left = `${Math.min(100, (Number(b.dataset.t) / t) * 100)}%`;
  for (const el of $('segments').children as HTMLCollectionOf<HTMLElement>) {
    const start = Number(el.dataset.start), end = Number(el.dataset.end);
    el.style.left = `${Math.min(100, (start / t) * 100)}%`;
    el.style.width = `${Math.max(0, Math.min(100, (end / t) * 100) - Math.min(100, (start / t) * 100))}%`;
  }
}

// ---- page segments: one per page of the visit, labelled with its path (sent by the dashboard, shown with textContent) ----
let segments: Segment[] = [];
let segNow = -2;
function setSegments(items: Segment[]) {
  segments = [...items].sort((a, b) => a.start - b.start);
  segNow = -2;
  $('segments').replaceChildren(...segments.map((s) => {
    const el = document.createElement('span');
    el.className = 'seg';
    el.dataset.start = String(s.start); el.dataset.end = String(s.end);
    el.textContent = s.label;
    el.title = `${s.label} ${fmt(s.start)}–${fmt(s.end)}`;
    return el;
  }));
  placeMarkers();
}
/** Highlights the page being played. */
function markSegment(cur: number) {
  let i = -1;
  for (let k = 0; k < segments.length; k++) if (segments[k].start <= cur) i = k; else break;
  if (i === segNow) return;
  segNow = i;
  const els = $('segments').children;
  for (let k = 0; k < els.length; k++) els[k].classList.toggle('now', k === i);
}

// ---- network / console panel (text only, via textContent) ----
let netItems: NetworkEntry[] = [], conItems: ConsoleEntry[] = [];
let netTab = true, errorsOnly = false, query = '';
const levels = new Set<Level>(LOG_LEVELS);
let shownRows: { li: HTMLElement; t: number }[] = [];

const span = (cls: string, text: string) => { const e = document.createElement('span'); e.className = cls; e.textContent = text; return e; };
function row(t: number, seekTo: number, cells: HTMLElement[], cls = '') {
  const li = document.createElement('li'), b = document.createElement('button');
  b.type = 'button'; if (cls) b.className = cls;
  b.append(...cells); b.addEventListener('click', () => jump(seekTo)); li.append(b);
  shownRows.push({ li, t });
  return li;
}

function renderNet() {
  const wf = waterfall(filterNetwork(netItems, { text: query, errorsOnly }));
  return wf.rows.map(({ entry: n, left, width }) => {
    const bar = document.createElement('div'), lane = document.createElement('div');
    lane.className = 'wf'; bar.className = 'bar';
    bar.style.left = `${left * 100}%`; bar.style.width = `${width * 100}%`;
    lane.append(bar);
    const url = span('u', n.url); url.title = n.url;
    const start = reqStart(n);
    return row(start, start, [span('t', fmt(start)), span('m', n.method), span('s', n.status ? String(n.status) : 'ERR'), url, span('n', fmtSize(n.size)), span('n', fmtMs(n.durationMs)), lane], isFailed(n) ? 'bad' : '');
  });
}
function renderCon() {
  return filterConsole(conItems, { text: query, levels }).map((c) =>
    row(c.t, c.t, [span('t', fmt(c.t)), span('lv', c.level), span('x', c.text)], c.level === 'error' ? 'bad' : c.level === 'warn' ? 'warn' : ''));
}
function renderPanel() {
  shownRows = [];
  const items = netTab ? renderNet() : renderCon();
  const frag = document.createDocumentFragment(); // no spread: a long session can exceed the argument limit
  for (const li of items) frag.append(li);
  $(netTab ? 'list-net' : 'list-con').replaceChildren(frag);
  $('empty').toggleAttribute('hidden', items.length > 0);
  lastCur = UNSET; // re-apply the past/future styling on the next tick, whatever the position
}
function renderLevels() {
  $('levels').replaceChildren(...LOG_LEVELS.map((l) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'chip'; b.textContent = l; b.setAttribute('aria-pressed', String(levels.has(l)));
    // Updated in place: replacing the button would drop keyboard focus.
    b.addEventListener('click', () => { if (levels.has(l)) levels.delete(l); else levels.add(l); b.setAttribute('aria-pressed', String(levels.has(l))); renderPanel(); });
    return b;
  }));
}
const showTab = (net: boolean) => {
  netTab = net;
  $('tab-net').setAttribute('aria-selected', String(net)); $('tab-con').setAttribute('aria-selected', String(!net));
  $('list-net').toggleAttribute('hidden', !net); $('list-con').toggleAttribute('hidden', net);
  $('f-err').toggleAttribute('hidden', !net); $('levels').toggleAttribute('hidden', net);
  renderPanel();
};
$('tab-net').addEventListener('click', () => showTab(true));
$('tab-con').addEventListener('click', () => showTab(false));
$('q').addEventListener('input', (e) => { query = (e.target as HTMLInputElement).value; renderPanel(); });
$('f-err').addEventListener('click', () => { errorsOnly = !errorsOnly; $('f-err').setAttribute('aria-pressed', String(errorsOnly)); renderPanel(); });
const togglePanel = () => { const open = $('panel').toggleAttribute('hidden'); $('panel-btn').setAttribute('aria-pressed', String(!open)); };
$('panel-btn').addEventListener('click', togglePanel);

/** Dims the rows that happen after the playback position. */
const UNSET = -Infinity; // no styling applied yet: the throttle below never holds it back
let lastCur = UNSET;
function markRows(cur: number) {
  if (Math.abs(cur - lastCur) < 200 || $('panel').hidden) return;
  lastCur = cur;
  for (const r of shownRows) r.li.classList.toggle('future', r.t > cur);
}

// ---- activity: inactive stretches (hatched on the bar), automatic skipping ----
let ranges: Range[] = [];
const actTimes = new Set<number>();
let actKey = '';
/** Time spans of the chunks delivered so far, across engine restarts (sorted, disjoint). Only meaningful with a chunk index. */
let covered: Range[] = [];
let finalCovered = false; // the last chunk was delivered at least once
function cover(seq: number) {
  const c = meta.chunks;
  if (seq === meta.totalChunks - 1) finalCovered = true;
  if (!c?.[seq]) return;
  const o = c[0].first_ts, last = seq === c.length - 1;
  // A chunk covers up to the next one's start: nothing was recorded in between. Chunk 0 starts the timeline.
  covered = addRange(covered, { start: seq === 0 ? 0 : c[seq].first_ts - o, end: last ? Math.max(c[seq].last_ts - o, total()) : c[seq + 1].first_ts - o });
}
/** Loaded spans for the inactivity ranges: without a chunk index the engine never restarts, so what it holds is contiguous. */
function coverage(tot: number): { spans: Range[]; finalEnd?: number } {
  if (meta.chunks?.length) return { spans: covered, finalEnd: finalCovered && !live ? Math.max(tot, covered[covered.length - 1]?.end ?? 0) : undefined };
  const end = engine?.loadedEnd() ?? 0, complete = meta.totalChunks > 0 && loaded() >= meta.totalChunks;
  return complete ? { spans: [{ start: 0, end: Math.max(end, tot) }], finalEnd: Math.max(end, tot) } : { spans: [{ start: 0, end }] };
}
let actEngine: Engine | undefined, actLen = -1, actList: number[] = [], lastAct = 0;
function refreshActivity(tot: number) {
  if (!engine) return;
  // Called every frame: only a new engine or new entries are worth the O(n) pass (a long session holds tens of thousands of mouse moves).
  const fresh = engine.activity();
  if (engine !== actEngine || fresh.length !== actLen) {
    actEngine = engine; actLen = fresh.length;
    for (const t of fresh) { actTimes.add(t); if (t > lastAct) lastAct = t; } // survives restarts from a checkpoint
    actList = [...actTimes];
  }
  const times = actList;
  const cov = coverage(tot);
  const key = `${times.length}|${Math.round(tot)}|${cov.finalEnd}|${cov.spans.map((r) => `${r.start}-${r.end}`).join(',')}`;
  if (key === actKey) return;
  actKey = key;
  // Recomputed before maybeSkip in the same frame: a range only spans data actually loaded (never a missing chunk).
  ranges = loadedInactiveRanges(times, cov.spans, cov.finalEnd);
  const t = tot || 1;
  $('idle').replaceChildren(...ranges.map((r) => {
    const i = document.createElement('i');
    i.style.left = `${(r.start / t) * 100}%`; i.style.width = `${((r.end - r.start) / t) * 100}%`;
    i.title = `${fmt(r.start)}–${fmt(r.end)} ${T.inactive}`;
    return i;
  }));
}

let skippedTimer = 0;
function maybeSkip(cur: number, tot: number) {
  if (!skip || following || !wantPlay || dragging || !engine?.playing()) return;
  const to = skipTarget(ranges, cur, tot);
  if (to === null) return;
  seek(to);
  const el = $('skipped');
  el.textContent = `${T.skipped} (${fmt(to - cur)})`;
  el.classList.add('on');
  clearTimeout(skippedTimer);
  skippedTimer = window.setTimeout(() => el.classList.remove('on'), 2000);
}

// ---- current page and viewport ----
let infoText = '';
function refreshInfo(cur: number) {
  if (!engine) return;
  const c = contextAt(engine.context(), cur);
  const url = segments.filter((s) => s.start <= cur && cur <= s.end).at(-1)?.url ?? c.url; // a single-page app changes page without a new recording
  const vp = c.w && c.h ? `${c.w} × ${c.h}` : '';
  const key = `${url ?? ''}|${vp}`;
  if (key === infoText) return;
  infoText = key;
  $('url').textContent = url ?? '';
  $('vp').textContent = vp;
}

// ---- transport ----
function play() {
  wantPlay = true;
  // Play pressed at the end of a fully loaded recording: start over (the engine would just stay at the end).
  if (!live && pendingSeek === undefined && engine && meta.totalChunks > 0 && loaded() >= meta.totalChunks && engine.loadedEnd() > 0 && engine.current() >= engine.loadedEnd()) seek(0);
  if (pendingSeek !== undefined) resumeAfterSeek = true; // starts once the seek target is loaded and applied
  else engine?.play();
  if (engine?.waiting()) request(next);
  labels();
}
function pause() { following = false; wantPlay = false; resumeAfterSeek = false; engine?.pause(); labels(); }
const toggle = () => (wantPlay ? pause() : play());
const setSpeed = (i: number) => { speed = SPEEDS[Math.max(0, Math.min(SPEEDS.length - 1, i))]; engine?.setSpeed(speed); labels(); };
const stepSpeed = (d: number) => setSpeed(SPEEDS.indexOf(speed as never) + d);
const setSkip = (v: boolean, fromUser = false) => { skip = v; labels(); if (fromUser) send({ type: 'skipInactive', value: v }); };
$('live').addEventListener('click', () => { if (!following) goLive(); });
$('play').addEventListener('click', toggle);
$('speed').addEventListener('click', () => setSpeed((SPEEDS.indexOf(speed as never) + 1) % SPEEDS.length));
$('skip').addEventListener('click', () => setSkip(!skip, true));
$('fs').addEventListener('click', () => (document.fullscreenElement ? document.exitFullscreen() : root.requestFullscreen?.())?.catch(() => {}));

// ---- scrubber: 1:1 tracking with pointer capture; the thumb follows the pointer, not the engine ----
const ratioAt = (e: PointerEvent) => { const r = track.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)); };
let seekRaf = 0;
track.addEventListener('pointerdown', (e) => {
  if (!engine) return;
  track.setPointerCapture(e.pointerId);
  dragging = true;
  unfollow();
  dragMs = ratioAt(e) * total();
  engine.pause();
  resumeAfterSeek = false; // a far seek still pending from before must not restart the playback under the pointer; the release resumes (endDrag)
  seek(dragMs);
});
track.addEventListener('pointermove', (e) => {
  if (!dragging) return;
  dragMs = ratioAt(e) * total();
  if (!seekRaf) seekRaf = requestAnimationFrame(() => { seekRaf = 0; seek(dragMs); });
});
const endDrag = () => {
  if (!dragging) return;
  dragging = false;
  if (seekRaf) { cancelAnimationFrame(seekRaf); seekRaf = 0; } // a queued intermediate seek must not run after the final one
  seek(dragMs);
  // The target is not loaded yet (far seek, the drag already restarted the engine at its checkpoint): playing now would start at the checkpoint, so resume once the target is applied.
  if (wantPlay) { if (pendingSeek === undefined) engine?.play(); else resumeAfterSeek = true; }
};
track.addEventListener('pointerup', endDrag);
track.addEventListener('pointercancel', endDrag);

document.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const tag = (e.target as HTMLElement).tagName;
  if (tag === 'INPUT') return; // typing in the panel filter
  const onButton = tag === 'BUTTON';
  const now = dragging ? dragMs : engine?.current() ?? 0;
  if (e.key === ' ' && !onButton) toggle();
  else if (e.key === 'ArrowLeft') jump(now - 5000);
  else if (e.key === 'ArrowRight') jump(now + 5000);
  else if (e.key === '[') stepSpeed(-1);
  else if (e.key === ']') stepSpeed(1);
  else if (e.key === ',') jump(now - 1000);
  else if (e.key === '.') jump(now + 1000);
  else if (e.key === 's') setSkip(!skip, true);
  else if (e.key === 'l' && live) { if (!following) goLive(); }
  else if (e.key === 'f') $('fs').click();
  else return;
  e.preventDefault();
});

// A hidden tab suspends requestAnimationFrame: the first frame back must not advance the media clock by the whole absence.
document.addEventListener('visibilitychange', () => { if (!document.hidden) engine?.resync?.(performance.now()); });

// ---- render loop ----
let trackW = 0;
new ResizeObserver(() => { trackW = track.clientWidth; }).observe(track);
function frame(now: number) {
  engine?.tick(now);
  // The engine stopped on its own at the end of a fully loaded recording: the button must not keep saying "Pause".
  if (!live && wantPlay && engine && !dragging && pendingSeek === undefined && !resumeAfterSeek && !engine.playing() && meta.totalChunks > 0 && loaded() >= meta.totalChunks) { wantPlay = false; labels(); }
  if (engine?.waiting()) request(next);
  // Watched up to the latest moment of a live visit: from there on it is followed.
  if (live && !following && wantPlay && !dragging && pendingSeek === undefined && next >= meta.totalChunks && engine?.waiting()) { following = true; setSpeed(SPEEDS.indexOf(1)); }
  const tot = total();
  refreshActivity(tot);
  maybeSkip(engine?.current() ?? 0, tot);
  const cur = dragging ? dragMs : engine?.current() ?? 0;
  const r = tot ? Math.min(1, cur / tot) : 0;
  thumb.style.transform = `translateX(${r * trackW}px)`;
  fill.style.transform = `scaleX(${r})`;
  buffered.style.transform = `scaleX(${tot && engine ? Math.min(1, engine.loadedEnd() / tot) : 0})`;
  $('time').textContent = `${fmt(cur)} / ${fmt(tot)}`;
  track.setAttribute('aria-valuemax', String(Math.round(tot)));
  track.setAttribute('aria-valuenow', String(Math.round(cur)));
  track.setAttribute('aria-valuetext', `${fmt(cur)} / ${fmt(tot)}`);
  // ring: large while nothing is shown yet, discreet when a chunk is missing during playback
  const ring = $('ring');
  const missing = meta.totalChunks > 0 && loaded() < meta.totalChunks;
  const blocked = !engine || engine.loadedEnd() === 0 || (engine.waiting() && missing);
  ring.classList.toggle('on', missing && (blocked || wantPlay || pendingSeek !== undefined));
  ring.classList.toggle('idle', !blocked);
  $('ring-fg').style.strokeDashoffset = String(100 - (meta.totalChunks ? (loaded() / meta.totalChunks) * 100 : 0));
  if (engine && now - lastSent > 250) {
    lastSent = now;
    send({ type: 'time', current: cur, total: tot, playing: engine.playing() });
    refreshInfo(cur);
    markRows(cur);
    markSegment(cur);
    reportLive();
  }
  requestAnimationFrame(frame);
}

const reportPage = (width: number, height: number) => send({ type: 'pageSize', width, height });
/** Player view: the size of the recorded window, once per recording, so the dashboard gives the frame its proportions. */
let sized = false;
function reportWindow() {
  if (sized || pageView || !engine) return;
  const { w, h } = contextAt(engine.context(), 0);
  if (!w || !h) return;
  sized = true;
  reportPage(w, h);
}

// ---- inbound messages ----
/** A message that is not part of the contract (newer dashboard, typo) or malformed: said once per type instead of vanishing. */
const warned = new Set<string>();
function warnIgnored(data: unknown) {
  const t = typeof data === 'object' && data !== null && typeof (data as { type?: unknown }).type === 'string' ? (data as { type: string }).type.slice(0, 40) : '?';
  if (warned.has(t) || warned.size >= 20) return;
  warned.add(t);
  console.warn(`[sheeptrack player] ignored message "${t}": unknown type or invalid payload`);
}

// nosemgrep: javascript.browser.security.insufficient-postmessage-origin-validation.insufficient-postmessage-origin-validation -- sandboxed iframe has an opaque origin (e.origin is "null"), so the sender is authenticated by window identity instead
window.addEventListener('message', (e) => { // NOSONAR S2819: the origin is opaque, the sender is checked by window identity just below
  if (e.source !== parent) return; // only the embedding dashboard may drive the player
  const m = parseParentMessage(e.data);
  if (!m) { warnIgnored(e.data); return; }
  switch (m.type) {
    case 'load':
      if (m.v !== undefined && m.v > PROTOCOL_VERSION) {
        const message = `The dashboard speaks message protocol v${m.v}, this player v${PROTOCOL_VERSION}: update the player; loading anyway, some messages may be ignored`;
        console.warn(`[sheeptrack player] ${message}`);
        send({ type: 'error', code: 'unsupported_version', message });
      }
      $('markers').replaceChildren();
      for (const id of ['list-net', 'list-con', 'segments', 'idle', 'url', 'vp']) $(id).replaceChildren();
      segments = []; segNow = -2;
      $('panel').hidden = true; $('panel-btn').hidden = true; $('panel-btn').setAttribute('aria-pressed', 'false');
      markers = []; seen.clear(); pending.clear(); requested.clear(); pendingSeek = undefined; wantPlay = false; resumeAfterSeek = false;
      netItems = []; conItems = []; ranges = []; actKey = ''; infoText = ''; sized = false; shownRows = []; actTimes.clear(); lastAct = 0; liveSent = ''; actList = []; actEngine = undefined; covered = []; finalCovered = false;
      mode = m.mode; meta = m.meta; live = !!m.meta.live && !!m.meta.chunks?.length; following = false;
      startEngine(0);
      labels();
      send({ type: 'progress', loaded: 0, total: meta.totalChunks });
      if (live) goLive(); // from the last checkpoint: joining a long visit does not download it from the start
      request(next);
      break;
    case 'chunks': appendChunks(m.items); break;
    case 'live': setLive(m.value); break;
    case 'chunk': onChunk(m.seq, m.data); break;
    case 'seek': jump(m.ms); break;
    case 'play': play(); break;
    case 'pause': pause(); break;
    case 'speed': setSpeed(SPEEDS.indexOf(m.value)); break;
    case 'skipInactive': setSkip(m.value); break; // the dashboard's saved preference
    case 'theme': root.dataset.theme = m.value; break;
    case 'reducedMotion': root.toggleAttribute('data-reduced-motion', m.value); break;
    case 'lang': T = TEXTS[m.value]; root.lang = m.value; labels(); break;
    case 'view':
      pageView = m.value === 'page';
      root.toggleAttribute('data-page-view', pageView);
      engine?.setPageView?.(pageView, reportPage);
      break;
    case 'markers': setMarkers(m.items); break;
    case 'segments': setSegments(m.items); break;
    // Technical detail: only when the dashboard sends it (never on a public share link), so the panel button shows only then.
    // Failed requests are not drawn here: the dashboard sends them as problem markers, once.
    case 'network': netItems = m.items; $('panel-btn').hidden = false; renderPanel(); break;
    case 'console': conItems = m.items; $('panel-btn').hidden = false; renderPanel(); break;
  }
  if (m.type === 'load' || m.type === 'chunk' || m.type === 'chunks') { placeMarkers(); reportWindow(); }
});

labels();
renderLevels();
showTab(true);
requestAnimationFrame(frame);
send({ type: 'ready', version: 1 });
