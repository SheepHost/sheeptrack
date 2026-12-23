// Player-level tests: index.html + main.ts driven through postMessage, with animation frames stepped by hand.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SKIP_LEAD_MS } from './activity.js';
import html from '../index.html?raw';


let rafs: FrameRequestCallback[] = [];
let now = 1000;
const sent: { type: string; [k: string]: unknown }[] = [];

/** Runs `n` animation frames, `dt` ms apart. */
function step(dt: number, n = 1) {
  for (let i = 0; i < n; i++) {
    now += dt;
    const due = rafs; rafs = [];
    for (const f of due) f(now);
  }
}
const post = (data: unknown) => window.dispatchEvent(new MessageEvent('message', { data, source: window }));
const lastTime = () => sent.filter((m) => m.type === 'time').at(-1) as { current: number; playing: boolean } | undefined;

// 14 frames chunks of 10 s; checkpoints at 0 (implicit) and 12.
const T0 = 1_700_000_000_000;
const N = 14;
const index = Array.from({ length: N }, (_, i) => ({ seq: i, first_ts: T0 + i * 10_000, last_ts: T0 + i * 10_000 + 9_999, ...(i === 12 ? { checkpoint: true } : {}) }));
function framesChunk(i: number, touches: number[]) {
  const first = T0 + i * 10_000;
  return {
    first_ts: first, last_ts: first + 9_999,
    frames: Array.from({ length: 10 }, (_, k) => ({ ts: first + k * 1000, w: 100, h: 200, mime: 'image/webp', data: 'AAAA' })),
    events: touches.map((t) => ({ ts: T0 + t, type: 'touch', data: { x: 1, y: 1 } })),
  };
}

beforeAll(async () => {
  document.documentElement.innerHTML = html.replace(/^[\s\S]*?<html[^>]*>/, '').replace(/<\/html>[\s\S]*$/, '');
  vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => { rafs.push(f); return rafs.length; });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.spyOn(window, 'postMessage').mockImplementation((m: unknown) => { sent.push(m as never); });
  await import('./main.js');
});
beforeEach(() => { sent.length = 0; });

/** A touch every second over chunks `from`..`to` (busy user: nothing to skip there). */
const busy = (from: number, to: number) => Object.fromEntries(Array.from({ length: to - from + 1 }, (_, k) => [from + k, Array.from({ length: 10 }, (_, j) => (from + k) * 10_000 + j * 1000)]));

function load(touchesByChunk: Record<number, number[]>) {
  post({ type: 'load', mode: 'frames', meta: { totalChunks: N, chunks: index } });
  const answer = () => {
    for (const m of sent.splice(0)) if (m.type === 'needChunk') post({ type: 'chunk', seq: m.seq, data: framesChunk(m.seq as number, touchesByChunk[m.seq as number] ?? []) });
  };
  return { answer };
}

describe('player: size of the recorded window', () => {
  const sizes = () => sent.filter((m) => m.type === 'pageSize').map((m) => [m.width, m.height]);
  it('is told once per recording, with the first chunk that carries it', () => {
    post({ type: 'load', mode: 'frames', meta: { totalChunks: N, chunks: index } });
    expect(sizes()).toEqual([]);
    post({ type: 'chunk', seq: 0, data: framesChunk(0, []) });
    post({ type: 'chunk', seq: 1, data: framesChunk(1, []) });
    expect(sizes()).toEqual([[100, 200]]);
    post({ type: 'load', mode: 'frames', meta: { totalChunks: N, chunks: index } });
    post({ type: 'chunk', seq: 0, data: framesChunk(0, []) });
    expect(sizes()).toEqual([[100, 200], [100, 200]]);
  });
});

describe('player: inactivity skipping', () => {
  it('jumps over a long idle stretch to just before the next interaction, then keeps playing', () => {
    const { answer } = load({ ...busy(3, N - 1), 0: [1000], 2: [25_000, 27_000, 29_000] }); // idle from 1 s to 25 s, all loaded
    answer(); step(16); answer(); step(16); answer(); step(16); answer(); // every chunk loaded
    post({ type: 'play' });
    step(16, 200); // ~3.2 s of playback: reaches the idle stretch at 1 s + gap
    const t = lastTime()!;
    expect(t.current).toBeGreaterThanOrEqual(25_000 - SKIP_LEAD_MS);
    expect(t.playing).toBe(true);
    const before = t.current;
    step(16, 40);
    expect(lastTime()!.current).toBeGreaterThan(before); // continues after the jump
  });

  it('never skips over chunks that are not loaded (activity kept from a far checkpoint)', () => {
    const { answer } = load({ 0: [2000], 6: [60_000], 12: [122_000] });
    answer(); // chunks 0..3 requested and answered
    post({ type: 'seek', ms: 125_000 }); // far seek: restarts from checkpoint 12
    answer(); step(16); answer();
    post({ type: 'seek', ms: 5000 }); // back before the checkpoint: restarts from chunk 0
    // Answer only chunk 0: chunks 1..11 (with the activity at 60 s) stay unloaded.
    for (const m of sent.splice(0)) if (m.type === 'needChunk' && m.seq === 0) post({ type: 'chunk', seq: 0, data: framesChunk(0, [2000]) });
    post({ type: 'play' });
    step(16, 30);
    sent.length = 0; step(16, 20); // let a 'time' message go out
    const cur = lastTime()!.current;
    expect(cur).toBeGreaterThan(5000);
    expect(cur).toBeLessThan(20_000); // no jump towards 122 s across unloaded data
  });
});

describe('player: far seek', () => {
  it('a far seek while playback waits for chunks resumes at the target (guard; the DOM engine case is covered by using wantPlay)', () => {
    load({ ...busy(0, N - 1) });
    for (const m of sent.splice(0)) if (m.type === 'needChunk' && m.seq === 0) post({ type: 'chunk', seq: 0, data: framesChunk(0, busy(0, 0)[0]) });
    post({ type: 'play' });
    step(16, 800); // ~12.8 s: chunk 0 played out, the engine waits for chunk 1 (not answered)
    sent.length = 0;
    post({ type: 'seek', ms: 125_000 });
    const answerAll = () => { for (const m of sent.splice(0)) if (m.type === 'needChunk') post({ type: 'chunk', seq: m.seq, data: framesChunk(m.seq as number, busy(0, N - 1)[m.seq as number]) }); };
    answerAll(); step(16); answerAll(); step(16, 20);
    const t = lastTime()!;
    expect(t.playing).toBe(true);
    expect(t.current).toBeGreaterThanOrEqual(125_000);
  });

  it('holds playback until the far target is loaded, then resumes from the target', () => {
    const { answer } = load({ ...busy(0, N - 1) });
    answer(); step(16);
    post({ type: 'play' });
    step(16, 5);
    sent.length = 0;
    post({ type: 'seek', ms: 125_000 }); // restarts from checkpoint 12, not loaded yet
    step(16, 20);
    expect(lastTime()!.playing).toBe(false); // does not play the checkpoint from its start meanwhile
    answer(); step(16); answer(); step(16, 20);
    const t = lastTime()!;
    expect(t.playing).toBe(true);
    expect(t.current).toBeGreaterThanOrEqual(125_000);
  });
});

describe('player: panel and track', () => {
  it('toggles a console level in place, keeping keyboard focus on the chip', () => {
    load({});
    if (document.getElementById('panel')!.hidden) document.getElementById('panel-btn')!.click();
    document.getElementById('tab-con')!.click(); // level chips show on the console tab
    const chip = document.querySelector<HTMLButtonElement>('#levels .chip')!;
    chip.focus();
    chip.click();
    expect(document.querySelector('#levels .chip')).toBe(chip);
    expect(chip.getAttribute('aria-pressed')).toBe('false');
    expect(document.activeElement).toBe(chip);
    chip.click();
    expect(chip.getAttribute('aria-pressed')).toBe('true');
  });

  it('dims future rows right after a render, even while paused at 0', () => {
    load({});
    post({ type: 'console', items: [{ t: 0, level: 'log', text: 'now' }, { t: 5000, level: 'log', text: 'later' }] });
    if (document.getElementById('panel')!.hidden) document.getElementById('panel-btn')!.click();
    document.getElementById('tab-con')!.click();
    step(300);
    const rows = [...document.querySelectorAll('#list-con li')];
    expect(rows.map((r) => r.classList.contains('future'))).toEqual([false, true]);
  });
});

const playBtn = () => document.getElementById('play')!;
/** Delivers every chunk asked for until nothing is left to ask (each round may trigger the next window of requests). */
function loadAll(touches: Record<number, number[]>, meta: Record<string, unknown> = {}) {
  post({ type: 'load', mode: 'frames', meta: { totalChunks: N, chunks: index, ...meta } });
  const answerAll = () => { for (let round = 0; round < 20; round++) { const asked = sent.splice(0).filter((m) => m.type === 'needChunk'); if (!asked.length) break; for (const m of asked) post({ type: 'chunk', seq: m.seq, data: framesChunk(m.seq as number, touches[m.seq as number] ?? []) }); step(16); } };
  answerAll();
  return answerAll;
}

describe('player: end of the recording', () => {
  it('playing to the end puts the button back to "play" and stops the clock', () => {
    loadAll(busy(0, N - 1));
    post({ type: 'play' });
    expect(playBtn().getAttribute('aria-label')).toBe('Pause');
    step(16, 20);
    step(2000, 100); // 200 s of playback > the 140 s recording
    expect(playBtn().getAttribute('aria-label')).toBe('Play');
    expect(lastTime()!.playing).toBe(false);
    expect(document.getElementById('ic-play')!.hasAttribute('hidden')).toBe(false);
    // Play at the end starts over
    post({ type: 'play' });
    step(16, 20);
    expect(lastTime()!.current).toBeLessThan(10_000);
    expect(lastTime()!.playing).toBe(true);
  });

  it('a seek past the last loaded frame (recorded duration longer than the data) ends at the end instead of waiting forever', () => {
    const answerAll = loadAll(busy(0, N - 1), { durationMs: 200_000 });
    post({ type: 'play' });
    step(16, 10);
    post({ type: 'seek', ms: 190_000 }); // far: restarts from checkpoint 12, whose data ends at 139.999 s
    answerAll();
    step(16, 20);
    const t = lastTime()!;
    expect(t.current).toBeGreaterThan(139_000); // went to the end of what exists, not stuck at the checkpoint start
    expect(document.getElementById('ring')!.classList.contains('on')).toBe(false); // not "loading" forever
    step(2000, 5);
    expect(playBtn().getAttribute('aria-label')).toBe('Play'); // and the end of playback is noticed
  });

  it('same seek while paused: lands at the end, stays paused, nothing pending', () => {
    const answerAll = loadAll(busy(0, N - 1), { durationMs: 200_000 });
    post({ type: 'seek', ms: 190_000 });
    answerAll();
    step(16, 20);
    expect(lastTime()!.current).toBeGreaterThan(139_000);
    expect(lastTime()!.playing).toBe(false);
    expect(document.getElementById('ring')!.classList.contains('on')).toBe(false);
  });
});

describe('player: scrubber drag', () => {
  const track = () => document.getElementById('track')!;
  const ptr = (type: string, clientX: number) => track().dispatchEvent(new MouseEvent(type, { clientX, bubbles: true }));
  beforeAll(() => {
    track().getBoundingClientRect = () => ({ left: 0, width: 1000, top: 0, height: 10, right: 1000, bottom: 10, x: 0, y: 0, toJSON() {} });
    (track() as unknown as { setPointerCapture: () => void }).setPointerCapture = () => {};
  });

  it('releasing on a far target while playing does not replay from the start of the checkpoint', () => {
    const touches = busy(0, N - 1);
    const { answer } = load(touches); // only the first chunks are loaded: the far target needs a restart from checkpoint 12
    answer(); step(16);
    post({ type: 'play' });
    step(16, 20);
    sent.length = 0;
    ptr('pointerdown', 100); // 14 s
    step(16, 3);
    ptr('pointermove', 900); // 126 s: beyond checkpoint 12 (120 s)
    step(16, 3);
    ptr('pointerup', 900);
    step(16, 20); // chunks not delivered yet: the fresh engine must stay paused
    expect(lastTime()!.playing).toBe(false);
    const seen: number[] = [];
    for (let i = 0; i < 6; i++) { answer(); step(16, 20); const t = lastTime(); if (t) seen.push(t.current); }
    expect(seen.length).toBeGreaterThan(0);
    for (const c of seen) expect(c, `current ${c}`).toBeGreaterThanOrEqual(125_000); // never shows the checkpoint's own start (120 s) or 0
    expect(lastTime()!.playing).toBe(true);
  });

  it('a far seek still pending when the pointer goes down cannot restart the playback in the middle of the drag; the release resumes it', () => {
    const touches = busy(0, N - 1);
    const { answer } = load(touches);
    answer(); step(16);
    post({ type: 'play' });
    step(16, 20);
    post({ type: 'seek', ms: 125_000 }); // far seek while playing: restarts from checkpoint 12, "play again once applied" is armed
    // its chunks are not delivered yet (their requests stay unanswered in `sent`)
    ptr('pointerdown', 100); // the user grabs the thumb (14 s) before they arrive
    step(16, 3);
    for (let i = 0; i < 6; i++) { answer(); step(16, 20); } // the chunks the drag needs arrive while the pointer is still down
    expect(lastTime()!.playing, 'playing under the pointer').toBe(false);
    ptr('pointermove', 300); // 42 s, still dragging
    for (let i = 0; i < 6; i++) { answer(); step(16, 20); }
    expect(lastTime()!.playing, 'playing under the pointer after a move').toBe(false);
    ptr('pointerup', 300);
    for (let i = 0; i < 6; i++) { answer(); step(16, 20); }
    expect(lastTime()!.playing).toBe(true); // the viewer was playing: the release resumes at the dropped position
    expect(lastTime()!.current).toBeGreaterThanOrEqual(42_000 - 1);
    expect(lastTime()!.current).toBeLessThan(60_000);
  });

  it('releasing while paused stays paused', () => {
    const answerAll = loadAll(busy(0, N - 1));
    post({ type: 'pause' });
    ptr('pointerdown', 100); ptr('pointermove', 900); ptr('pointerup', 900);
    answerAll(); step(16, 20);
    expect(lastTime()!.playing).toBe(false);
    expect(lastTime()!.current).toBeGreaterThanOrEqual(125_000);
  });
});

describe('player: protocol version and ignored messages', () => {
  const errors = () => sent.filter((m) => m.type === 'error');
  it('a load announcing a newer protocol warns, reports an error to the dashboard, and still loads', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    post({ type: 'load', v: 99, mode: 'frames', meta: { totalChunks: 1 } });
    expect(errors()).toEqual([{ type: 'error', code: 'unsupported_version', message: expect.stringContaining('v99') }]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('v99'));
    expect(sent.some((m) => m.type === 'needChunk' && m.seq === 0)).toBe(true); // best-effort load
    warn.mockRestore();
  });
  it('the current version, an older one, or none: no error', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const v of [1, undefined, 0, '2']) post({ type: 'load', v, mode: 'frames', meta: { totalChunks: 1 } });
    expect(errors()).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
  it('an unknown message type is reported once on the console instead of vanishing silently', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    post({ type: 'frobnicate-xyz' }); post({ type: 'frobnicate-xyz' }); post({ type: 'seek', ms: 'nope' }); post('not an object'); post(null);
    const msgs = warn.mock.calls.map((c) => String(c[0]));
    expect(msgs.filter((m) => m.includes('frobnicate-xyz'))).toHaveLength(1);
    expect(msgs.some((m) => m.includes('"seek"'))).toBe(true); // known type, invalid payload
    expect(msgs.some((m) => m.includes('"?"'))).toBe(true); // no usable type
    warn.mockRestore();
  });
});

describe('player: activity bookkeeping', () => {
  it('does not rebuild the activity set on frames where nothing new was loaded, and still follows new chunks', () => {
    const answerAll = loadAll(busy(0, N - 1));
    step(16, 3);
    const add = vi.spyOn(Set.prototype, 'add');
    step(16, 40);
    expect(add.mock.calls.filter(([v]) => typeof v === 'number')).toHaveLength(0); // jsdom adds strings to its own sets
    add.mockRestore();
    // a restart from a checkpoint gives a new engine: its activity is merged again, the idle stretches still drawn
    post({ type: 'seek', ms: 125_000 });
    answerAll(); step(16, 5);
    expect(document.querySelector('#density')).toBeNull(); // the density bars are gone (they counted mouse moves)
    expect(document.querySelector('#idle')).not.toBeNull();
  });
});

describe('player: hidden tab', () => {
  it('visibilitychange resyncs the engine clock: coming back after a long absence does not jump by the whole absence', () => {
    loadAll(busy(0, N - 1));
    post({ type: 'play' });
    step(16, 10);
    sent.length = 0; step(16, 20);
    const before = lastTime()!.current;
    now += 60_000; // rAF was suspended for a minute: the next frame carries the new clock
    document.dispatchEvent(new Event('visibilitychange'));
    sent.length = 0; step(16, 20);
    const after = lastTime()!.current;
    expect(after - before).toBeLessThan(2000); // ~320 ms of playback, not 60 s
    expect(after).toBeGreaterThan(before);
  });
});

describe('player: a chunk the engine cannot take', () => {
  it('is skipped: the chunks after it are still delivered and loading completes', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    post({ type: 'load', mode: 'frames', meta: { totalChunks: N, chunks: index } });
    const bad = { first_ts: T0, last_ts: T0 + 9_999, get frames(): unknown[] { throw new RangeError('Maximum call stack size exceeded'); }, events: [] };
    const progress: number[] = [];
    for (let round = 0; round < 20; round++) {
      const batch = sent.splice(0);
      progress.push(...batch.filter((x) => x.type === 'progress').map((x) => x.loaded as number));
      const asked = batch.filter((x) => x.type === 'needChunk');
      if (!asked.length) break;
      for (const a of asked) post({ type: 'chunk', seq: a.seq, data: a.seq === 0 ? bad : framesChunk(a.seq as number, []) });
    }
    progress.push(...sent.filter((x) => x.type === 'progress').map((x) => x.loaded as number));
    expect(warn.mock.calls.some(([s]) => String(s).includes('chunk 0 skipped'))).toBe(true);
    expect(Math.max(...progress)).toBe(N);
    warn.mockRestore();
  });
});

describe('player: markers, page segments and the technical panel', () => {
  const pins = () => [...document.querySelectorAll<HTMLElement>('#markers .marker')];
  it('a markers message replaces the previous ones: a deleted or edited comment loses its old marker', () => {
    loadAll(busy(0, N - 1));
    post({ type: 'markers', items: [{ t: 10_000, kind: 'comment', label: 'old text' }, { t: 50_000, kind: 'error', label: 'TypeError' }] });
    expect(pins().map((b) => b.title)).toEqual(['0:10 — old text', '0:50 — TypeError']); // no internal kind in the text
    expect(pins()[0].getAttribute('aria-label')).toBe('0:10 — old text');
    post({ type: 'markers', items: [{ t: 10_000, kind: 'comment', label: 'new text' }] });
    expect(pins()).toHaveLength(1);
    expect(pins()[0].title).toContain('new text');
    post({ type: 'markers', items: [] });
    expect(pins()).toHaveLength(0);
  });
  it('failed requests from the network message are not drawn a second time (the dashboard sends them as problems)', () => {
    loadAll(busy(0, N - 1));
    post({ type: 'markers', items: [] });
    post({ type: 'network', items: [{ t: 5000, method: 'POST', url: '/api/promo', status: 500 }] });
    expect(pins()).toHaveLength(0);
  });
  it('draws the page segments as plain text, positioned on the bar, and highlights the page being played', () => {
    loadAll(busy(0, N - 1));
    post({ type: 'segments', items: [{ start: 70_000, end: 140_000, label: '/cart' }, { start: 0, end: 70_000, label: '<img src=x onerror=alert(1)>' }] });
    const segs = [...document.querySelectorAll<HTMLElement>('#segments .seg')];
    expect(segs.map((s) => s.textContent)).toEqual(['<img src=x onerror=alert(1)>', '/cart']);
    expect(document.querySelector('#segments img')).toBeNull(); // text, never HTML
    expect(segs[0].style.left).toBe('0%');
    expect(parseFloat(segs[1].style.left)).toBeCloseTo(50, 0);
    post({ type: 'seek', ms: 100_000 });
    sent.length = 0; step(16, 20);
    expect(segs[1].classList.contains('now')).toBe(true);
    expect(segs[0].classList.contains('now')).toBe(false);
    // replaced by the next message, cleared by a new load
    post({ type: 'segments', items: [{ start: 0, end: 140_000, label: '/' }] });
    expect(document.querySelectorAll('#segments .seg')).toHaveLength(1);
    post({ type: 'load', mode: 'frames', meta: { totalChunks: N, chunks: index } });
    expect(document.querySelectorAll('#segments .seg')).toHaveLength(0);
  });
  it('shows the address of the page being played, from the segments: the recording only names the page it started on', () => {
    loadAll(busy(0, N - 1));
    post({ type: 'segments', items: [{ start: 1000, end: 70_000, label: '/', url: 'https://shop.example/' }, { start: 70_000, end: 100_000, label: '/cart', url: 'https://shop.example/cart' }] });
    const at = (ms: number) => { post({ type: 'seek', ms }); step(16, 20); return document.getElementById('url')!.textContent; };
    expect(at(30_000)).toBe('https://shop.example/');
    expect(at(80_000)).toBe('https://shop.example/cart');
    post({ type: 'segments', items: [{ start: 1000, end: 100_000, label: '/cart', url: 'https://shop.example/new' }] }); // sent again: followed at once
    step(16, 20);
    expect(document.getElementById('url')!.textContent).toBe('https://shop.example/new');
    expect(at(120_000)).toBe(''); // outside the segments: what the recording says (nothing here)
  });
  it('speaks the language the dashboard asks for, not only the browser one', () => {
    const texts = () => [document.getElementById('play')!.title, document.getElementById('tab-net')!.textContent, document.documentElement.lang];
    post({ type: 'lang', value: 'fr' });
    expect(texts()).toEqual(['Lecture', 'Réseau', 'fr']);
    post({ type: 'lang', value: 'en' });
    expect(texts()).toEqual(['Play', 'Network', 'en']);
  });
  it('the network and console panel button only shows once the dashboard sends that detail (never on a share link)', () => {
    post({ type: 'load', mode: 'frames', meta: { totalChunks: N, chunks: index } });
    expect(document.getElementById('panel-btn')!.hidden).toBe(true);
    post({ type: 'console', items: [] });
    expect(document.getElementById('panel-btn')!.hidden).toBe(false);
    post({ type: 'load', mode: 'frames', meta: { totalChunks: N, chunks: index } });
    expect(document.getElementById('panel-btn')!.hidden).toBe(true);
  });
});

describe('player: live visit', () => {
  const liveBtn = () => document.getElementById('live')!;
  const all = busy(0, 40);
  const entry = (i: number, first = T0 + i * 10_000) => ({ seq: i, first_ts: first, last_ts: first + 9_999 });
  const asked: number[] = [];
  /** Answers every request until none is left; `asked` keeps the positions. */
  const answer = () => {
    for (let round = 0; round < 20; round++) {
      const need = sent.splice(0).filter((m) => m.type === 'needChunk');
      if (!need.length) break;
      for (const m of need) { asked.push(m.seq as number); post({ type: 'chunk', seq: m.seq, data: framesChunk(m.seq as number, all[m.seq as number] ?? []) }); }
      step(16);
    }
  };
  const join = (chunks: unknown[] = index) => { asked.length = 0; sent.length = 0; post({ type: 'load', mode: 'frames', meta: { totalChunks: chunks.length, chunks, live: true } }); answer(); step(16, 20); };
  const state = () => sent.filter((m) => m.type === 'live').at(-1) as { following: boolean; idleMs: number } | undefined;
  const play = (ms: number) => step(100, ms / 100);

  it('joins at the latest chunk, from the last checkpoint, without downloading the visit from its start', () => {
    join();
    expect(Math.min(...asked)).toBe(12);
    const t = lastTime()!;
    expect(t.playing).toBe(true);
    expect(t.current).toBeGreaterThanOrEqual(130_000);
    expect(liveBtn().hidden).toBe(false);
    expect(liveBtn().classList.contains('on')).toBe(true);
    expect(state()).toMatchObject({ following: true });
  });

  it('a visit of a single chunk can be joined', () => {
    join([entry(0)]);
    expect(asked).toEqual([0]);
    expect(lastTime()!.playing).toBe(true);
  });

  it('waits at the end instead of stopping, and goes on with the next chunk', () => {
    join();
    play(15_000);
    expect(playBtn().getAttribute('aria-label')).toBe('Pause');
    post({ type: 'chunks', items: [entry(14)] });
    answer(); play(1000);
    const t = lastTime()!;
    expect(t.playing).toBe(true);
    expect(t.current).toBeGreaterThan(139_000);
  });

  it('jumps ahead when chunks pile up or the visitor was away, so the delay never adds up', () => {
    join();
    post({ type: 'chunks', items: [entry(14), entry(15), entry(16), entry(17)] });
    answer(); play(500);
    expect(lastTime()!.current).toBeGreaterThanOrEqual(170_000);
    expect(lastTime()!.current).toBeLessThan(172_000);
  });

  it('does not jump for a chunk that arrives while the previous one still plays', () => {
    join();
    play(8000); // about 138 s
    post({ type: 'chunks', items: [entry(14)] });
    answer(); play(300);
    expect(lastTime()!.current).toBeLessThan(140_000);
  });

  it('pausing or going back leaves the live; new chunks do not move the viewer; the button brings them back at 1x', () => {
    join();
    post({ type: 'seek', ms: 125_000 });
    step(16, 20);
    expect(liveBtn().classList.contains('on')).toBe(false);
    expect(state()).toMatchObject({ following: false });
    post({ type: 'speed', value: 2 });
    post({ type: 'chunks', items: [entry(14), entry(15)] });
    answer(); play(500);
    expect(lastTime()!.current).toBeLessThan(130_000);
    liveBtn().click(); play(500);
    expect(lastTime()!.current).toBeGreaterThanOrEqual(150_000);
    expect(document.getElementById('speed')!.textContent).toMatch(/^1/);
    post({ type: 'pause' }); play(500);
    const at = lastTime()!.current;
    post({ type: 'chunks', items: [entry(16)] });
    answer(); play(500);
    expect(lastTime()).toMatchObject({ current: at, playing: false });
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', bubbles: true })); play(500);
    expect(lastTime()!.current).toBeGreaterThanOrEqual(160_000);
  });

  it('coming back from the very start of the visit works before the middle is loaded', () => {
    join();
    post({ type: 'seek', ms: 0 });
    liveBtn().click(); answer(); play(500);
    expect(lastTime()!.current).toBeGreaterThanOrEqual(130_000);
    expect(lastTime()!.playing).toBe(true);
  });

  it('playing up to the latest moment follows again', () => {
    join();
    post({ type: 'seek', ms: 136_000 });
    expect(liveBtn().classList.contains('on')).toBe(false);
    play(5000);
    expect(liveBtn().classList.contains('on')).toBe(true);
  });

  it('ignores entries already known and refuses a hole', () => {
    join();
    post({ type: 'chunks', items: [entry(12), entry(13)] });
    post({ type: 'chunks', items: [entry(15)] });
    answer();
    expect(asked).not.toContain(15);
    post({ type: 'chunks', items: [entry(13), entry(14), entry(15)] });
    answer();
    expect(asked).toEqual(expect.arrayContaining([14, 15]));
  });

  it('the end of the visit makes it a plain replay; the visitor coming back resumes the live for who stayed at the end', () => {
    join();
    play(12_000);
    post({ type: 'live', value: false });
    play(500);
    expect(liveBtn().hidden).toBe(true);
    expect(playBtn().getAttribute('aria-label')).not.toBe('Pause');
    post({ type: 'live', value: true });
    post({ type: 'chunks', items: [entry(14, T0 + 400_000)] });
    sent.splice(0).filter((m) => m.type === 'needChunk').forEach((m) => post({ type: 'chunk', seq: m.seq, data: { first_ts: T0 + 400_000, last_ts: T0 + 409_999, frames: [{ ts: T0 + 400_000, w: 100, h: 200, mime: 'image/webp', data: 'AAAA' }, { ts: T0 + 409_000, w: 100, h: 200, mime: 'image/webp', data: 'AAAA' }], events: [] } }));
    play(500);
    expect(liveBtn().hidden).toBe(false);
    expect(lastTime()!.current).toBeGreaterThanOrEqual(400_000);
    expect(lastTime()!.playing).toBe(true);
    expect(state()!.idleMs).toBeGreaterThan(200_000); // nothing done since the last touch at 139 s
  });

  it('a plain replay shows no live button and the key does nothing', () => {
    loadAll(all);
    expect(liveBtn().hidden).toBe(true);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', bubbles: true })); play(500);
    expect(lastTime()?.playing).toBe(false);
  });
});
