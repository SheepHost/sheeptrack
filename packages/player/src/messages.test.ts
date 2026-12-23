import { describe, expect, it } from 'vitest';
import { parseParentMessage, PROTOCOL_VERSION } from './messages.js';

describe('parseParentMessage', () => {
  it('accepts every documented message', () => {
    const ok = [
      { type: 'load', mode: 'dom', meta: { totalChunks: 3 } },
      { type: 'chunk', seq: 0, data: { events: [] } },
      { type: 'chunk', seq: 1, data: { frames: [], events: [] } },
      { type: 'seek', ms: 1000 }, { type: 'play' }, { type: 'pause' },
      { type: 'speed', value: 0.5 }, { type: 'skipInactive', value: true },
      { type: 'theme', value: 'dark' }, { type: 'reducedMotion', value: false }, { type: 'lang', value: 'fr' }, { type: 'view', value: 'page' }, { type: 'view', value: 'player' },
      { type: 'markers', items: [{ t: 1, kind: 'rage' }, { t: 2, kind: 'errorclick' }, { t: 3, kind: 'comment', label: 'note' }] },
      { type: 'segments', items: [{ start: 0, end: 10, label: '/' }] },
    ];
    for (const m of ok) expect(parseParentMessage(m)?.type).toBe(m.type);
    expect(parseParentMessage({ type: 'view', value: 'page' })).toEqual({ type: 'view', value: 'page' });
    expect(parseParentMessage({ type: 'view', value: 'player' })).toEqual({ type: 'view', value: 'player' });
    const markers = parseParentMessage({ type: 'markers', items: [{ t: 3, kind: 'comment', label: 'note' }] });
    expect(markers).toEqual({ type: 'markers', items: [{ t: 3, kind: 'comment', label: 'note' }] });
  });

  it('keeps the chunk index only when it is complete and in order', () => {
    const idx = (n: number) => Array.from({ length: n }, (_, i) => ({ seq: i * 2, first_ts: i * 10, last_ts: i * 10 + 9, ...(i === 3 ? { checkpoint: true } : {}) }));
    const chunksOf = (meta: unknown) => { const m = parseParentMessage({ type: 'load', mode: 'dom', meta }); return m?.type === 'load' ? m.meta.chunks : null; };
    expect(chunksOf({ totalChunks: 4, chunks: idx(4) })).toEqual(idx(4)); // gaps in stored seq are fine
    const broken = idx(4); broken[1] = { ...broken[1], first_ts: NaN };
    expect(chunksOf({ totalChunks: 4, chunks: broken })).toBeUndefined(); // not filtered: checkpoint 3 would move to position 2
    expect(chunksOf({ totalChunks: 4, chunks: idx(3) })).toBeUndefined(); // does not cover every position
    expect(chunksOf({ totalChunks: 4, chunks: [...idx(4)].reverse() })).toBeUndefined(); // out of order
    expect(chunksOf({ totalChunks: 4, chunks: [...idx(3), 'x'] })).toBeUndefined();
  });

  it('a live visit: needs a chunk index, extends it with consecutive entries, and says when it ends', () => {
    const chunks = [{ seq: 0, first_ts: 1, last_ts: 2 }];
    const live = (meta: unknown) => { const m = parseParentMessage({ type: 'load', mode: 'dom', meta }); return m?.type === 'load' ? m.meta.live : null; };
    expect(live({ totalChunks: 1, chunks, live: true })).toBe(true);
    expect(live({ totalChunks: 1, live: true })).toBeUndefined();
    expect(live({ totalChunks: 1, chunks, live: 'yes' })).toBeUndefined();
    const items = [{ seq: 4, first_ts: 5, last_ts: 6, checkpoint: true }, { seq: 5, first_ts: 7, last_ts: 8 }];
    expect(parseParentMessage({ type: 'chunks', items })).toEqual({ type: 'chunks', items });
    for (const bad of [[], undefined, [...items].reverse(), [items[0], 'x'], [{ seq: 4, first_ts: NaN, last_ts: 6 }]]) expect(parseParentMessage({ type: 'chunks', items: bad })).toBeNull();
    expect(parseParentMessage({ type: 'live', value: false })).toEqual({ type: 'live', value: false });
    expect(parseParentMessage({ type: 'live', value: 1 })).toBeNull();
  });

  it('rejects malformed input', () => {
    const bad = [null, 'play', [], {}, { type: 'nope' }, { type: 'load', mode: 'video', meta: { totalChunks: 1 } },
      { type: 'load', mode: 'dom', meta: { totalChunks: -1 } }, { type: 'chunk', seq: 1.5, data: { events: [] } },
      { type: 'chunk', seq: 0, data: 'x' }, { type: 'seek', ms: NaN }, { type: 'speed', value: 3 },
      { type: 'theme', value: 'pink' }, { type: 'lang', value: 'de' }, { type: 'skipInactive', value: 'yes' }, { type: 'view', value: 'full' }];
    for (const m of bad) expect(parseParentMessage(m)).toBeNull();
  });

  it('clamps seek and drops invalid list items', () => {
    expect(parseParentMessage({ type: 'seek', ms: -5 })).toEqual({ type: 'seek', ms: 0 });
    const m = parseParentMessage({ type: 'markers', items: [{ t: 1, kind: 'click' }, { t: 'x', kind: 'click' }, { t: 2, kind: 'bogus' }, 3] });
    expect(m).toEqual({ type: 'markers', items: [{ t: 1, kind: 'click', label: undefined }] });
    const c = parseParentMessage({ type: 'console', items: [{ t: 1, level: 'weird', text: '<script>' }] });
    expect(c).toEqual({ type: 'console', items: [{ t: 1, level: 'log', text: '<script>' }] });
  });

  it('load carries the protocol version when it is a positive integer, otherwise none', () => {
    const v = (x: unknown) => { const m = parseParentMessage({ type: 'load', v: x, mode: 'dom', meta: { totalChunks: 1 } }); return m?.type === 'load' ? m.v : 'rejected'; };
    expect(v(1)).toBe(1);
    expect(v(2)).toBe(2);
    for (const bad of [undefined, 0, -1, 1.5, '2', null, NaN, Infinity]) expect(v(bad), String(bad)).toBeUndefined();
    expect(PROTOCOL_VERSION).toBe(1);
  });

  it('segments: invalid items dropped, start clamped at 0, labels cut to 80 characters, at most 1000', () => {
    const m = parseParentMessage({ type: 'segments', items: [
      { start: -5, end: 10, label: '/' }, { start: 20, end: 10, label: 'backwards' }, { start: 'x', end: 1 }, { start: 30, end: 40, label: 'x'.repeat(200) }, { start: 50, end: 60 }, null,
    ] });
    expect(m).toEqual({ type: 'segments', items: [{ start: 0, end: 10, label: '/' }, { start: 30, end: 40, label: 'x'.repeat(80) }, { start: 50, end: 60, label: '' }] });
    const many = parseParentMessage({ type: 'segments', items: Array.from({ length: 1500 }, (_, i) => ({ start: i, end: i + 1, label: String(i) })) });
    expect(many?.type === 'segments' && many.items.length).toBe(1000);
    const urls = parseParentMessage({ type: 'segments', items: [{ start: 0, end: 1, label: '/', url: 'https://shop.example/' }, { start: 1, end: 2, label: '/x', url: 'javascript:alert(1)' }, { start: 2, end: 3, label: '/y', url: 4 }] });
    expect(urls).toEqual({ type: 'segments', items: [{ start: 0, end: 1, label: '/', url: 'https://shop.example/' }, { start: 1, end: 2, label: '/x' }, { start: 2, end: 3, label: '/y' }] });
    expect(parseParentMessage({ type: 'segments', items: 'nope' })).toEqual({ type: 'segments', items: [] });
  });
});
