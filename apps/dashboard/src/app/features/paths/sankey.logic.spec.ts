import { describe, expect, it } from 'vitest';
import { parsePatterns, sankeyLayout } from './sankey.logic';

const n = (step: number, path: string, sessions: number) => ({ id: `${step}:${path}`, step, path, sessions });

describe('sankey.logic', () => {
  it('lays out columns left to right with a shared scale and stacked nodes', () => {
    const nodes = [n(1, '/a', 100), n(1, '/b', 50), n(2, '/c', 150)];
    const l = sankeyLayout(nodes, [{ source: '1:/a', target: '2:/c', value: 100 }, { source: '1:/b', target: '2:/c', value: 50 }], 400, 200);
    const [a, b, c] = ['1:/a', '1:/b', '2:/c'].map((id) => l.nodes.find((x) => x.id === id)!);
    expect(a.x).toBe(0); expect(c.x).toBeGreaterThan(a.x); expect(b.y).toBeGreaterThan(a.y);
    expect(a.h / b.h).toBeCloseTo(2);
    expect(l.links.map((k) => k.w).sort()).toEqual([expect.any(Number), expect.any(Number)]);
  });
  it('ignores links to unknown nodes and handles empty input', () => {
    expect(sankeyLayout([], [], 100, 100).nodes).toEqual([]);
    expect(sankeyLayout([n(1, '/a', 1)], [{ source: 'x', target: 'y', value: 1 }], 100, 100).links).toEqual([]);
  });
  it('grows the drawing for a crowded column instead of overflowing or collapsing every node', () => {
    const many = Array.from({ length: 80 }, (_, i) => n(1, `/p${i}`, 100 - i));
    const l = sankeyLayout([...many, n(2, '/end', 500)], [], 800, 360);
    expect(l.height).toBeGreaterThanOrEqual(80 * 2 + 8 * 79);
    const bottom = Math.max(...l.nodes.map((x) => x.y + x.h));
    expect(bottom).toBeLessThanOrEqual(l.height);
    const sizes = l.nodes.filter((x) => x.step === 1).map((x) => x.h);
    expect(Math.max(...sizes)).toBeGreaterThan(Math.min(...sizes)); // proportions kept (scale never negative)
    expect(sankeyLayout([n(1, '/a', 5)], [], 400, 200).height).toBe(200); // small graphs keep the requested height
  });
  it('parses grouping patterns', () => { expect(parsePatterns('/p/*, /blog/*\n\n')).toEqual(['/p/*', '/blog/*']); });
});
