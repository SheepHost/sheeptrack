import { describe, expect, it } from 'vitest';
import { parseParentMessage } from './messages.js';

describe('parseParentMessage', () => {
  it('accepts every documented message', () => {
    const ok = [
      { type: 'load', mode: 'dom', meta: { totalChunks: 3 } },
      { type: 'chunk', seq: 0, data: { events: [] } },
      { type: 'chunk', seq: 1, data: { frames: [], events: [] } },
      { type: 'seek', ms: 1000 }, { type: 'play' }, { type: 'pause' },
      { type: 'speed', value: 0.5 }, { type: 'skipInactive', value: true },
      { type: 'theme', value: 'dark' }, { type: 'reducedMotion', value: false }, { type: 'view', value: 'page' }, { type: 'view', value: 'player' },
      { type: 'markers', items: [{ t: 1, kind: 'rage' }, { t: 2, kind: 'errorclick' }, { t: 3, kind: 'comment', label: 'note' }] },
    ];
    for (const m of ok) expect(parseParentMessage(m)?.type).toBe(m.type);
  });

  it('rejects malformed input', () => {
    const bad = [null, 'play', [], {}, { type: 'nope' }, { type: 'load', mode: 'video', meta: { totalChunks: 1 } },
      { type: 'load', mode: 'dom', meta: { totalChunks: -1 } }, { type: 'chunk', seq: 1.5, data: { events: [] } },
      { type: 'chunk', seq: 0, data: 'x' }, { type: 'seek', ms: NaN }, { type: 'speed', value: 3 },
      { type: 'theme', value: 'pink' }, { type: 'skipInactive', value: 'yes' }, { type: 'view', value: 'full' }];
    for (const m of bad) expect(parseParentMessage(m)).toBeNull();
  });

  it('clamps seek and drops invalid list items', () => {
    expect(parseParentMessage({ type: 'seek', ms: -5 })).toEqual({ type: 'seek', ms: 0 });
    const m = parseParentMessage({ type: 'markers', items: [{ t: 1, kind: 'click' }, { t: 'x', kind: 'click' }, { t: 2, kind: 'bogus' }, 3] });
    expect(m).toEqual({ type: 'markers', items: [{ t: 1, kind: 'click', label: undefined }] });
    const c = parseParentMessage({ type: 'console', items: [{ t: 1, level: 'weird', text: '<script>' }] });
    expect(c).toEqual({ type: 'console', items: [{ t: 1, level: 'log', text: '<script>' }] });
  });
});
