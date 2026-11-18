import '@rrweb/replay/dist/style.css';
import './player.css';
import type { Engine } from './engine.js';
import { DomEngine } from './dom-engine.js';
import { FramesEngine } from './frames-engine.js';
import { restartAt } from './checkpoints.js';
import { parseParentMessage, SPEEDS, type ConsoleEntry, type LoadMeta, type Marker, type NetworkEntry, type PlayerMessage, type PlayerMode } from './messages.js';

const fr = navigator.language.startsWith('fr');
const T = fr
  ? { play: 'Lecture', pause: 'Pause', speed: 'Vitesse de lecture', skip: 'Sauter les inactivités', panel: 'Réseau et console', fs: 'Plein écran', net: 'Réseau', con: 'Console', seek: 'Position de lecture', loading: 'Chargement' }
  : { play: 'Play', pause: 'Pause', speed: 'Playback speed', skip: 'Skip inactivity', panel: 'Network and console', fs: 'Fullscreen', net: 'Network', con: 'Console', seek: 'Playback position', loading: 'Loading' };

const $ = <T extends Element = HTMLElement>(id: string) => document.getElementById(id) as unknown as T;
const stage = $('stage'), track = $('track'), thumb = $('thumb'), fill = $('fill'), buffered = $('buffered');
const root = document.documentElement;
// nosemgrep: javascript.browser.security.wildcard-postmessage-configuration.wildcard-postmessage-configuration
const send = (m: PlayerMessage) => parent.postMessage(m, '*'); // parent origin is unknown from an opaque origin; payloads carry no secret

let engine: Engine | undefined;
let meta: LoadMeta = { totalChunks: 0 };
let mode: PlayerMode = 'dom';
let next = 0; // next seq to deliver to the engine
const pending = new Map<number, unknown>();
const requested = new Set<number>();
let pendingSeek: number | undefined;
let speed = 1, skip = false, wantPlay = false;
let markers: Marker[] = [];
let lastSent = 0;
let dragging = false, dragMs = 0;
const seen = new Set<string>();

const total = () => meta.durationMs ?? (meta.chunks?.length ? meta.chunks[meta.chunks.length - 1].last_ts - meta.chunks[0].first_ts : engine?.loadedEnd() ?? 0);
const fmt = (ms: number) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

// ---- labels ----
const setLabel = (id: string, text: string) => { $(id).setAttribute('aria-label', text); $(id).title = text; };
function labels() {
  setLabel('play', wantPlay ? T.pause : T.play); setLabel('speed', T.speed); setLabel('skip', T.skip); setLabel('panel-btn', T.panel); setLabel('fs', T.fs);
  track.setAttribute('aria-label', T.seek); $('tab-net').textContent = T.net; $('tab-con').textContent = T.con;
  $('ic-play').toggleAttribute('hidden', wantPlay); $('ic-pause').toggleAttribute('hidden', !wantPlay);
  $('speed').textContent = `${speed}×`;
  $('skip').setAttribute('aria-pressed', String(skip));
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
  engine.setSpeed(speed); engine.setSkipInactive(skip);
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
    addMarkers(engine.addChunk(next, pending.get(next)));
    pending.delete(next++);
  }
  engine.setComplete(next >= meta.totalChunks);
  send({ type: 'progress', loaded: loaded(), total: meta.totalChunks });
  if (pendingSeek !== undefined && pendingSeek <= engine.loadedEnd()) { engine.seek(pendingSeek); pendingSeek = undefined; }
  if (wantPlay && engine.waiting()) engine.play();
  request(next); // keeps buffering the rest of the session in the background
}

function seek(ms: number) {
  if (!engine) return;
  const to = Math.max(0, Math.min(ms, total() || ms));
  const from = restartAt(meta.chunks, to, base, next);
  if (from !== null) {
    // Far seek: replay from the nearest checkpoint instead of every chunk since the start.
    const play = engine.playing();
    startEngine(from);
    pendingSeek = to;
    deliver();
    if (play) engine?.play();
    return;
  }
  if (to > engine.loadedEnd() && next < meta.totalChunks) { pendingSeek = to; engine.seek(engine.loadedEnd()); request(next); } else { pendingSeek = undefined; engine.seek(to); }
}

// ---- timeline markers ----
function addMarkers(items: Marker[]) {
  const host = $('markers');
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
    b.title = `${m.kind} ${fmt(m.t)}${m.label ? ' — ' + m.label : ''}`;
    b.setAttribute('aria-label', b.title);
    b.addEventListener('click', (e) => { e.stopPropagation(); seek(m.t); send({ type: 'markerClick', marker: m }); });
    host.append(b);
  }
  placeMarkers();
}
function placeMarkers() {
  const t = total() || 1;
  for (const b of $('markers').children as HTMLCollectionOf<HTMLElement>) b.style.left = `${Math.min(100, (Number(b.dataset.t) / t) * 100)}%`;
}

// ---- network / console panel (text only, via textContent) ----
function rows(listId: string, items: { t: number; text: string; cls?: string }[]) {
  const ul = $(listId);
  ul.replaceChildren(...items.map((i) => {
    const li = document.createElement('li'), b = document.createElement('button'), t = document.createElement('span'), x = document.createElement('span');
    b.type = 'button'; t.className = 't'; t.textContent = fmt(i.t); x.className = `x ${i.cls ?? ''}`; x.textContent = i.text;
    b.append(t, x); b.addEventListener('click', () => seek(i.t)); li.append(b);
    return li;
  }));
}
const showTab = (net: boolean) => {
  $('tab-net').setAttribute('aria-selected', String(net)); $('tab-con').setAttribute('aria-selected', String(!net));
  $('list-net').toggleAttribute('hidden', !net); $('list-con').toggleAttribute('hidden', net);
};
$('tab-net').addEventListener('click', () => showTab(true));
$('tab-con').addEventListener('click', () => showTab(false));
const togglePanel = () => { const open = $('panel').toggleAttribute('hidden'); $('panel-btn').setAttribute('aria-pressed', String(!open)); };
$('panel-btn').addEventListener('click', togglePanel);

const netRow = (n: NetworkEntry) => ({ t: n.t, text: `${n.method} ${n.url} ${n.status}${n.durationMs !== undefined ? ` ${Math.round(n.durationMs)}ms` : ''}`, cls: n.status >= 400 || n.status === 0 ? 'bad' : '' });
const conRow = (c: ConsoleEntry) => ({ t: c.t, text: `[${c.level}] ${c.text}`, cls: c.level === 'error' ? 'bad' : c.level === 'warn' ? 'warn' : '' });

// ---- transport ----
function play() { wantPlay = true; engine?.play(); if (engine?.waiting()) request(next); labels(); }
function pause() { wantPlay = false; engine?.pause(); labels(); }
const toggle = () => (wantPlay ? pause() : play());
const setSpeed = (i: number) => { speed = SPEEDS[Math.max(0, Math.min(SPEEDS.length - 1, i))]; engine?.setSpeed(speed); labels(); };
const stepSpeed = (d: number) => setSpeed(SPEEDS.indexOf(speed as never) + d);
const setSkip = (v: boolean) => { skip = v; engine?.setSkipInactive(v); labels(); };
$('play').addEventListener('click', toggle);
$('speed').addEventListener('click', () => setSpeed((SPEEDS.indexOf(speed as never) + 1) % SPEEDS.length));
$('skip').addEventListener('click', () => setSkip(!skip));
$('fs').addEventListener('click', () => (document.fullscreenElement ? document.exitFullscreen() : root.requestFullscreen?.())?.catch(() => {}));

// ---- scrubber: 1:1 tracking with pointer capture; the thumb follows the pointer, not the engine ----
const ratioAt = (e: PointerEvent) => { const r = track.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)); };
let seekRaf = 0;
track.addEventListener('pointerdown', (e) => {
  if (!engine) return;
  track.setPointerCapture(e.pointerId);
  dragging = true;
  dragMs = ratioAt(e) * total();
  engine.pause();
  seek(dragMs);
});
track.addEventListener('pointermove', (e) => {
  if (!dragging) return;
  dragMs = ratioAt(e) * total();
  if (!seekRaf) seekRaf = requestAnimationFrame(() => { seekRaf = 0; seek(dragMs); });
});
const endDrag = () => { if (!dragging) return; dragging = false; seek(dragMs); if (wantPlay) engine?.play(); };
track.addEventListener('pointerup', endDrag);
track.addEventListener('pointercancel', endDrag);

document.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const onButton = (e.target as HTMLElement).tagName === 'BUTTON';
  const now = dragging ? dragMs : engine?.current() ?? 0;
  if (e.key === ' ' && !onButton) toggle();
  else if (e.key === 'ArrowLeft') seek(now - 5000);
  else if (e.key === 'ArrowRight') seek(now + 5000);
  else if (e.key === '[') stepSpeed(-1);
  else if (e.key === ']') stepSpeed(1);
  else if (e.key === 'f') $('fs').click();
  else return;
  e.preventDefault();
});

// ---- render loop ----
let trackW = 0;
new ResizeObserver(() => { trackW = track.clientWidth; }).observe(track);
function frame(now: number) {
  engine?.tick(now);
  if (engine?.waiting()) request(next);
  const tot = total();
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
  }
  requestAnimationFrame(frame);
}

// ---- inbound messages ----
// nosemgrep: javascript.browser.security.insufficient-postmessage-origin-validation.insufficient-postmessage-origin-validation -- sandboxed iframe has an opaque origin (e.origin is "null"), so the sender is authenticated by window identity instead
window.addEventListener('message', (e) => {
  if (e.source !== parent) return; // only the embedding dashboard may drive the player
  const m = parseParentMessage(e.data);
  if (!m) return;
  switch (m.type) {
    case 'load':
      $('markers').replaceChildren();
      for (const id of ['list-net', 'list-con']) $(id).replaceChildren();
      markers = []; seen.clear(); pending.clear(); requested.clear(); pendingSeek = undefined; wantPlay = false;
      mode = m.mode; meta = m.meta;
      startEngine(0);
      labels();
      send({ type: 'progress', loaded: 0, total: meta.totalChunks });
      request(0);
      break;
    case 'chunk': onChunk(m.seq, m.data); break;
    case 'seek': seek(m.ms); break;
    case 'play': play(); break;
    case 'pause': pause(); break;
    case 'speed': setSpeed(SPEEDS.indexOf(m.value)); break;
    case 'skipInactive': setSkip(m.value); break;
    case 'theme': root.dataset.theme = m.value; break;
    case 'reducedMotion': root.toggleAttribute('data-reduced-motion', m.value); break;
    case 'markers': addMarkers(m.items); break;
    case 'network': rows('list-net', m.items.map(netRow)); addMarkers(m.items.filter((n) => n.status >= 400 || n.status === 0).map((n) => ({ t: n.t, kind: 'network' as const, label: `${n.method} ${n.url}` }))); break;
    case 'console': rows('list-con', m.items.map(conRow)); break;
  }
  if (m.type === 'load' || m.type === 'chunk') placeMarkers();
});

labels();
requestAnimationFrame(frame);
send({ type: 'ready', version: 1 });
