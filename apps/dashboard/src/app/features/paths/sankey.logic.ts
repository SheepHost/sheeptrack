import { PathLink, PathNode } from '../../core/api-analytics';

export interface SNode extends PathNode { x: number; y: number; h: number }
export interface SLink { source: string; target: string; value: number; d: string; w: number; sy: number; ty: number }
export interface SankeyLayout { nodes: SNode[]; links: SLink[]; columns: number }

/**
 * Light Sankey layout: one column per step, nodes stacked by size, one vertical scale shared by all columns
 * (so flows keep their thickness across steps). Links are cubic curves drawn as thick strokes.
 * shortcut: no crossing minimisation beyond ordering by size, fine up to ~40 nodes, upgrade to d3-sankey beyond.
 */
export function sankeyLayout(nodes: PathNode[], links: PathLink[], width: number, height: number, nodeW = 10, gap = 8, labelW = 0): SankeyLayout {
  const steps = [...new Set(nodes.map((n) => n.step))].sort((a, b) => a - b);
  if (!steps.length) return { nodes: [], links: [], columns: 0 };
  const cols = steps.map((s) => nodes.filter((n) => n.step === s).sort((a, b) => b.sessions - a.sessions || a.path.localeCompare(b.path)));
  const scale = Math.min(...cols.map((c) => (height - gap * (c.length - 1)) / Math.max(1, c.reduce((a, n) => a + n.sessions, 0))));
  const usable = width - nodeW - labelW;
  const out: SNode[] = cols.flatMap((c, ci) => {
    let y = 0;
    return c.map((n) => { const h = Math.max(2, n.sessions * scale), node = { ...n, x: steps.length < 2 ? 0 : (ci / (steps.length - 1)) * usable, y, h }; y += h + gap; return node; });
  });
  const byId = new Map(out.map((n) => [n.id, n]));
  const outOff = new Map<string, number>(), inOff = new Map<string, number>();
  const valid = links.filter((l) => byId.has(l.source) && byId.has(l.target));
  // Order so that bigger flows sit on top at both ends: fewer crossings than arbitrary order.
  const sorted = [...valid].sort((a, b) => byId.get(a.target)!.y - byId.get(b.target)!.y || b.value - a.value);
  const laid = sorted.sort((a, b) => byId.get(a.source)!.y - byId.get(b.source)!.y || byId.get(a.target)!.y - byId.get(b.target)!.y).map((l) => {
    const s = byId.get(l.source)!, t = byId.get(l.target)!, w = Math.max(1, l.value * scale);
    const sy = s.y + (outOff.get(s.id) ?? 0) + w / 2, ty = t.y + (inOff.get(t.id) ?? 0) + w / 2;
    outOff.set(s.id, (outOff.get(s.id) ?? 0) + w); inOff.set(t.id, (inOff.get(t.id) ?? 0) + w);
    const x0 = s.x + nodeW, x1 = t.x, xm = (x0 + x1) / 2;
    return { source: l.source, target: l.target, value: l.value, w, sy, ty, d: `M${x0} ${sy.toFixed(1)}C${xm} ${sy.toFixed(1)} ${xm} ${ty.toFixed(1)} ${x1} ${ty.toFixed(1)}` };
  });
  return { nodes: out, links: laid, columns: steps.length };
}

/** "/products/*" style patterns, one per line or comma separated -> clean list. */
export const parsePatterns = (raw: string): string[] => raw.split(/[\n,]/).map((s) => s.trim()).filter(Boolean).slice(0, 50);
