// Stack trace de-obfuscation helpers (unit-tested in sourcemaps.lib.test.ts): JS source maps and Android R8 mapping.txt.

/** Minimal LRU (Map keeps insertion order). */
export class Lru<K, V> {
  private m = new Map<K, V>();
  constructor(private readonly max: number, private readonly onEvict?: (v: V) => void) {}
  get(k: K): V | undefined {
    const v = this.m.get(k);
    if (v !== undefined) { this.m.delete(k); this.m.set(k, v); }
    return v;
  }
  set(k: K, v: V) {
    this.m.delete(k);
    this.m.set(k, v);
    while (this.m.size > this.max) {
      const [oldest, val] = this.m.entries().next().value as [K, V];
      this.m.delete(oldest);
      this.onEvict?.(val);
    }
  }
  delete(k: K) { this.m.delete(k); }
}

// ---------- JavaScript ----------
export interface PositionLookup {
  originalPositionFor(p: { line: number; column: number }): { source: string | null; line: number | null; column: number | null; name: string | null };
}
// "at fn (url:1:2)", "at url:1:2", "fn@url:1:2"
// Bounded input keeps the frame regexes' backtracking cheap (stack text is client-controlled).
const lines = (stack: string) => stack.slice(0, 20_000).split('\n', 200).map((l) => l.slice(0, 1_000));
const FRAME = /^(.*?)((?:[a-z][a-z0-9+.-]*:\/\/)?[^\s()@]+?):(\d+):(\d+)(\)?)\s*$/i;

const pathOf = (url: string) => {
  try { return new URL(url).pathname; } catch { return url.split(/[?#]/)[0]; }
};

/** Script URLs mentioned by the frames of a JS stack. */
export function frameUrls(stack: string): string[] {
  return [...new Set(lines(stack).map((l) => FRAME.exec(l)?.[2]).filter((u): u is string => !!u))];
}

/** The uploaded map ("assets/app.js.map") that belongs to a script URL: longest matching path suffix, else same basename. */
export function pickMapFile(url: string, files: string[]): string | undefined {
  const path = pathOf(url).replace(/^\/+/, '');
  const base = path.split('/').pop();
  const scored = files.filter((f) => f.endsWith('.map')).map((f) => ({ f, s: f.slice(0, -4).replace(/^\/+/, '') }))
    .filter(({ s }) => path === s || path.endsWith(`/${s}`) || s.split('/').pop() === base);
  scored.sort((a, b) => (path.endsWith(b.s) ? b.s.length : 0) - (path.endsWith(a.s) ? a.s.length : 0));
  return scored[0]?.f;
}

/** Rewrites every frame that has a map; others are left untouched. */
export function mapStack(stack: string, lookup: (url: string) => PositionLookup | undefined): string {
  return lines(stack).map((line) => {
    const m = FRAME.exec(line);
    const consumer = m && lookup(m[2]);
    if (!m || !consumer) return line;
    const pos = consumer.originalPositionFor({ line: Number(m[3]), column: Math.max(0, Number(m[4]) - 1) });
    if (!pos.source || pos.line === null) return line;
    const fn = pos.name ?? m[1].trim().replace(/^at\s+/, '').replace(/[@(]\s*$/, '').trim();
    const where = `${pos.source}:${pos.line}:${(pos.column ?? 0) + 1}`;
    return `    at ${fn ? `${fn} (${where})` : where}`;
  }).join('\n');
}

// ---------- Android R8 / ProGuard mapping.txt ----------
interface MethodEntry { from: number; to: number; name: string; cls: string }
interface ClassEntry { name: string; methods: Map<string, MethodEntry[]> }
export interface R8Mapping { classes: Map<string, ClassEntry> }

const CLASS_LINE = /^(\S+) -> (\S+):$/;
const METHOD_LINE = /^\s+(?:(\d+):(\d+):)?\S+ (?:([\w.$]+)\.)?([\w$<>]+)\([^)]*\)(?::\d+(?::\d+)?)? -> ([\w$<>]+)\s*$/;

export function parseR8(text: string): R8Mapping {
  const classes: R8Mapping['classes'] = new Map();
  let cur: ClassEntry | undefined;
  for (const line of text.split('\n')) {
    if (!line || line.startsWith('#')) continue;
    if (!line.startsWith(' ')) {
      const c = CLASS_LINE.exec(line.trimEnd());
      cur = c ? { name: c[1], methods: new Map() } : undefined;
      if (c && cur) classes.set(c[2], cur);
      continue;
    }
    const m = cur && METHOD_LINE.exec(line);
    if (!cur || !m) continue;
    const list = cur.methods.get(m[5]) ?? [];
    list.push({ from: m[1] ? Number(m[1]) : 0, to: m[2] ? Number(m[2]) : 0, name: m[4], cls: m[3] ?? cur.name });
    cur.methods.set(m[5], list);
  }
  return { classes };
}

const R8_FRAME = /^(\s*at\s+)([\w.$]+)\.([\w$<>]+)\(([^:)]*)(?::(\d+))?\)(.*)$/;
const R8_HEAD = /^((?:Caused by: |Suppressed: )?)([\w.$]+)(:.*)?$/;

/** Restores class and method names of an Android stack trace (line numbers are kept as they are). */
export function retrace(stack: string, map: R8Mapping): string {
  return lines(stack).map((line) => {
    const f = R8_FRAME.exec(line);
    if (f) {
      const cls = map.classes.get(f[2]);
      if (!cls) return line;
      const entries = cls.methods.get(f[3]) ?? [];
      const n = f[5] ? Number(f[5]) : undefined;
      const e = (n !== undefined && entries.find((x) => x.to > 0 && x.from <= n && n <= x.to)) || entries.find((x) => x.to === 0) || entries[0];
      return `${f[1]}${e ? e.cls : cls.name}.${e ? e.name : f[3]}(${f[4]}${f[5] ? `:${f[5]}` : ''})${f[6]}`;
    }
    const h = R8_HEAD.exec(line);
    const cls = h && map.classes.get(h[2]);
    return h && cls ? `${h[1]}${cls.name}${h[3] ?? ''}` : line;
  }).join('\n');
}

const SAFE_NAME = /^(?!.*\.\.)(?!\/)[A-Za-z0-9_.@+\/-]{1,300}$/;
const SAFE_RELEASE = /^[A-Za-z0-9_.+@-]{1,100}$/;
export const safeRelease = (r: string) => SAFE_RELEASE.test(r);
/** Uploaded file names end up in S3 keys: no traversal, no odd characters. */
export const safeFileName = (n: string) => SAFE_NAME.test(n);
