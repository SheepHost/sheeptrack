import { describe, expect, it } from 'vitest';
import { checkpointAt, chunkAt, restartAt } from './checkpoints.js';
import { fromSnapshot } from './dom-engine.js';
import { parseParentMessage } from './messages.js';

// 10 chunks of 10 s each, checkpoints at 0 (implicit), 4 and 8.
const T0 = 1_700_000_000_000;
const chunks = Array.from({ length: 10 }, (_, i) => ({ seq: i, first_ts: T0 + i * 10_000, last_ts: T0 + i * 10_000 + 9_000, ...(i === 4 || i === 8 ? { checkpoint: true } : {}) }));

describe('checkpoints', () => {
  it('finds the chunk holding a time and the checkpoint before it', () => {
    expect(chunkAt(chunks, 0)).toBe(0);
    expect(chunkAt(chunks, 45_000)).toBe(4);
    expect(chunkAt(chunks, 1e9)).toBe(9);
    expect(checkpointAt(chunks, 3)).toBe(0);
    expect(checkpointAt(chunks, 7)).toBe(4);
    expect(checkpointAt(chunks, 9)).toBe(8);
  });

  it('restarts from the nearest checkpoint on a far seek, keeps the engine otherwise', () => {
    expect(restartAt(chunks, 95_000, 0, 1)).toBe(8); // far ahead: from checkpoint 8, not from chunk 1
    expect(restartAt(chunks, 15_000, 0, 1)).toBeNull(); // just ahead, no checkpoint in between: keep loading
    expect(restartAt(chunks, 25_000, 0, 6)).toBeNull(); // already loaded
    expect(restartAt(chunks, 55_000, 4, 6)).toBeNull();
    expect(restartAt(chunks, 75_000, 4, 6)).toBeNull(); // checkpoint 4 already behind the loaded data
    expect(restartAt(chunks, 35_000, 8, 10)).toBe(0); // before what the engine holds: back to the previous checkpoint
    expect(restartAt(chunks, 65_000, 8, 10)).toBe(4);
    expect(restartAt(undefined, 65_000, 0, 1)).toBeNull(); // no index: sequential loading as before
  });

  it('a replay started from a checkpoint skips the incremental events before the full snapshot', () => {
    expect(fromSnapshot([{ type: 3 }, { type: 3 }, { type: 4 }, { type: 2 }, { type: 3 }]).map((e) => e.type)).toEqual([4, 2, 3]);
    expect(fromSnapshot([{ type: 4 }, { type: 3 }, { type: 2 }]).map((e) => e.type)).toEqual([4, 2]);
    expect(fromSnapshot([{ type: 4 }, { type: 2 }, { type: 3 }]).map((e) => e.type)).toEqual([4, 2, 3]);
    expect(fromSnapshot([{ type: 3 }, { type: 3 }]).map((e) => e.type)).toEqual([3, 3]);
  });

  it('the load message keeps checkpoint flags, only when true', () => {
    const m = parseParentMessage({ type: 'load', mode: 'dom', meta: { totalChunks: 2, chunks: [{ seq: 0, first_ts: 1, last_ts: 2, checkpoint: true }, { seq: 1, first_ts: 2, last_ts: 3, checkpoint: 'yes' }] } });
    expect(m?.type === 'load' && m.meta.chunks).toEqual([{ seq: 0, first_ts: 1, last_ts: 2, checkpoint: true }, { seq: 1, first_ts: 2, last_ts: 3 }]);
  });
});

describe('DomEngine started from a checkpoint', () => {
  it('replays from the full snapshot, on the session timeline, in an iframe without allow-scripts', async () => {
    const { DomEngine } = await import('./dom-engine.js');
    const stage = document.body.appendChild(document.createElement('div'));
    const origin = 1_700_000_000_000, ts = origin + 120_000; // checkpoint chunk 2 min into the session
    const doc = { type: 0, id: 1, childNodes: [{ type: 2, id: 2, tagName: 'html', attributes: {}, childNodes: [{ type: 2, id: 3, tagName: 'body', attributes: {}, childNodes: [{ type: 3, id: 4, textContent: 'after checkout' }] }] }] };
    const engine = new DomEngine(stage, undefined, origin);
    engine.addChunk(12, {
      first_ts: ts - 1000, last_ts: ts + 2000,
      events: [
        { type: 3, data: { source: 0, adds: [], removes: [{ parentId: 99, id: 98 }], texts: [], attributes: [] }, timestamp: ts - 1000 }, // depends on the previous snapshot
        { type: 4, data: { href: 'http://x', width: 800, height: 600 }, timestamp: ts },
        { type: 2, data: { node: doc, initialOffset: { top: 0, left: 0 } }, timestamp: ts + 1 },
        { type: 3, data: { source: 2, type: 2, id: 4, x: 1, y: 1 }, timestamp: ts + 2000 },
      ],
    });
    expect(engine.loadedEnd()).toBe(122_000);
    engine.seek(121_000);
    await new Promise((r) => setTimeout(r, 50));
    expect(engine.current()).toBeGreaterThanOrEqual(120_000);
    const frame = stage.querySelector('iframe') as HTMLIFrameElement;
    expect(frame.getAttribute('sandbox')).toBe('allow-same-origin'); // SEC-07: present, and never allow-scripts
    expect(frame.contentDocument!.body.textContent).toContain('after checkout');
    engine.destroy();
  });
});
