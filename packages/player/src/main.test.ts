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

  it('clears the previous recording segments on load and redraws them when the duration changes', () => {
    post({ type: 'load', mode: 'frames', meta: { totalChunks: 1 } }); // no index, no duration: known once loaded
    post({ type: 'segments', items: [{ startMs: 0, endMs: 5000, tone: 'good', label: 'a' }, { startMs: 5000, endMs: 10_000, tone: 'bad' }] });
    const bars = () => [...document.querySelectorAll<HTMLElement>('#track .segment')];
    expect(bars().map((b) => b.style.left)).toEqual(['0%', '50%']);
    post({ type: 'chunk', seq: 0, data: { first_ts: T0, last_ts: T0 + 20_000, frames: [{ ts: T0, w: 1, h: 1, mime: 'image/webp', data: 'AAAA' }], events: [] } });
    expect(bars().map((b) => b.style.left)).toEqual(['0%', '25%']);
    post({ type: 'load', mode: 'frames', meta: { totalChunks: 1 } });
    expect(bars()).toHaveLength(0);
  });
});
