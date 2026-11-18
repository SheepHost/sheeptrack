import { describe, expect, it } from 'vitest';
import { parseParentMessage } from './messages.js';
import { drawSegments } from './segments.js';

describe('segments message', () => {
  it('keeps valid segments only, labels as bounded text', () => {
    const m = parseParentMessage({ type: 'segments', items: [
      { startMs: 0, endMs: 1000, tone: 'good', label: 'Browsing' },
      { startMs: 1000, endMs: 500, tone: 'bad' }, { startMs: -1, endMs: 5, tone: 'good' }, { startMs: 0, endMs: 5, tone: 'pink' },
      { startMs: 1000, endMs: 3000, tone: 'bad', label: 'x'.repeat(500) }, 'nope',
    ] });
    expect(m?.type).toBe('segments');
    const items = m?.type === 'segments' ? m.items : [];
    expect(items.map((s) => [s.startMs, s.tone])).toEqual([[0, 'good'], [1000, 'bad']]);
    expect(items[1].label?.length).toBe(120);
    expect(parseParentMessage({ type: 'segments' })).toEqual({ type: 'segments', items: [] });
  });

  it('draws one bar per segment on the track and replaces them on the next message', () => {
    const track = document.createElement('div');
    drawSegments(track, [{ startMs: 0, endMs: 2500, tone: 'good', label: '<img src=x onerror=alert(1)>' }, { startMs: 2500, endMs: 10_000, tone: 'bad' }], 10_000);
    const bars = [...track.querySelectorAll<HTMLElement>('.segments > .segment')];
    expect(bars.map((b) => [b.dataset.tone, b.style.left, b.style.width])).toEqual([['good', '0%', '25%'], ['bad', '25%', '75%']]);
    expect(bars[0].title).toBe('<img src=x onerror=alert(1)>');
    // Labelled bars: hoverable and named for assistive technology; unlabelled ones stay out of the way.
    expect([bars[0].getAttribute('aria-label'), bars[0].style.pointerEvents, bars[0].getAttribute('aria-hidden')]).toEqual(['<img src=x onerror=alert(1)>', 'auto', null]);
    expect([bars[1].getAttribute('aria-label'), bars[1].style.pointerEvents, bars[1].getAttribute('aria-hidden')]).toEqual([null, '', 'true']);
    expect(track.querySelector('.segments')!.getAttribute('aria-hidden')).toBeNull();
    expect(track.querySelector('img')).toBeNull();
    drawSegments(track, [], 10_000);
    expect(track.querySelectorAll('.segments').length).toBe(1);
    expect(track.querySelectorAll('.segment').length).toBe(0);
  });
});
