/** Immutable list/set edits for signal state (`update((d) => ({ ...d, steps: patchAt(d.steps, i, p) }))`). */
export const patchAt = <T>(a: readonly T[], i: number, p: Partial<T>): T[] => a.map((x, j) => (j === i ? { ...x, ...p } : x));
export const removeAt = <T>(a: readonly T[], i: number): T[] => a.filter((_, j) => j !== i);
export const toggleIn = <T>(s: ReadonlySet<T>, v: T): Set<T> => { const n = new Set(s); if (!n.delete(v)) n.add(v); return n; };
