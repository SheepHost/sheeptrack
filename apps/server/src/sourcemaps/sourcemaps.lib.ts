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
  /** Explicit removal (e.g. a map was re-uploaded) releases the value like an eviction does. */
  delete(k: K) {
    const v = this.m.get(k);
    if (this.m.delete(k) && v !== undefined) this.onEvict?.(v);
  }
}

// ---------- JavaScript ----------
export interface PositionLookup {
  originalPositionFor(p: { line: number; column: number }): { source: string | null; line: number | null; column: number | null; name: string | null };
}
// "at fn (url:1:2)", "at url:1:2", "fn@url:1:2"
// Stack text is client-controlled and de-obfuscated synchronously on the event loop (up to a page of stacks per request):
// the input is bounded and every scan below is linear (no backtracking regex on a whole line).
const MAX_STACK_CHARS = 20_000;
const MAX_STACK_LINES = 200;
const MAX_LINE_CHARS = 1_000;
const clampLines = (stack: string) => stack.slice(0, MAX_STACK_CHARS).split('\n', MAX_STACK_LINES).map((l) => l.slice(0, MAX_LINE_CHARS));
/** The stack as every helper below sees it (bounded size and line count); comparing a result with it tells whether anything was rewritten. */
export const clampStack = (stack: string) => clampLines(stack).join('\n');
const lines = clampLines;

const SPACE = /\s/;
const isDigit = (s: string, i: number) => { const c = s.charCodeAt(i); return c >= 48 && c <= 57; };
const isUrlChar = (ch: string) => !SPACE.test(ch) && ch !== '(' && ch !== ')' && ch !== '@';

export interface Frame { prefix: string; url: string; line: number; column: number }
/**
 * `<prefix><url>:<line>:<column>[)]<spaces>`, read from the end in one pass. The url is the longest run of characters
 * without space, parenthesis or "@" before ":line:column"; what precedes it is the prefix ("at fn (", "fn@", ...).
 */
export function parseFrame(line: string): Frame | null {
  let end = line.length;
  while (end > 0 && SPACE.test(line[end - 1])) end--;
  if (end > 0 && line[end - 1] === ')') end--;
  const digitsBefore = (to: number) => { let i = to; while (i > 0 && isDigit(line, i - 1)) i--; return i; };
  const colStart = digitsBefore(end);
  if (colStart === end || colStart === 0 || line[colStart - 1] !== ':') return null;
  const lineEnd = colStart - 1;
  const lineStart = digitsBefore(lineEnd);
  if (lineStart === lineEnd || lineStart === 0 || line[lineStart - 1] !== ':') return null;
  const urlEnd = lineStart - 1;
  let urlStart = urlEnd;
  while (urlStart > 0 && isUrlChar(line[urlStart - 1])) urlStart--;
  if (urlStart === urlEnd) return null;
  return { prefix: line.slice(0, urlStart), url: line.slice(urlStart, urlEnd), line: Number(line.slice(lineStart, lineEnd)), column: Number(line.slice(colStart, end)) };
}

const pathOf = (url: string) => {
  try { return new URL(url).pathname; } catch { return url.split(/[?#]/)[0]; }
};

/** Script URLs mentioned by the frames of a JS stack. */
export function frameUrls(stack: string): string[] {
  return [...new Set(lines(stack).map((l) => parseFrame(l)?.url).filter((u): u is string => !!u))];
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
    const m = parseFrame(line);
    const consumer = m && lookup(m.url);
    if (!m || !consumer) return line;
    const pos = consumer.originalPositionFor({ line: m.line, column: Math.max(0, m.column - 1) });
    if (!pos.source || pos.line === null) return line;
    const fn = pos.name ?? m.prefix.trim().replace(/^at\s+/, '').replace(/[@(]\s*$/, '').trim();
    const where = `${pos.source}:${pos.line}:${(pos.column ?? 0) + 1}`;
    return `    at ${fn ? `${fn} (${where})` : where}`;
  }).join('\n');
}

// ---------- Android R8 / ProGuard mapping.txt ----------
/** `from..to`: obfuscated line range (0 when the mapping has none); `origStart..origEnd`: the original lines it stands for (0 when unknown). */
interface MethodEntry { from: number; to: number; origStart: number; origEnd: number; name: string; cls: string }
interface ClassEntry { name: string; methods: Map<string, MethodEntry[]> }
export interface R8Mapping { classes: Map<string, ClassEntry> }

const CLASS_LINE = /^(\S+) -> (\S+):$/;
// `[from:to:]type [declaringClass.]name(args)[:origStart[:origEnd]] -> obfuscatedName`
const METHOD_LINE = /^\s+(?:(\d+):(\d+):)?\S+ (?:([\w.$]+)\.)?([\w$<>]+)\([^)]*\)(?::(\d+)(?::(\d+))?)? -> ([\w$<>]+)\s*$/;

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
    const list = cur.methods.get(m[7]) ?? [];
    const origStart = m[5] ? Number(m[5]) : 0;
    list.push({ from: m[1] ? Number(m[1]) : 0, to: m[2] ? Number(m[2]) : 0, origStart, origEnd: m[6] ? Number(m[6]) : origStart, name: m[4], cls: m[3] ?? cur.name });
    cur.methods.set(m[7], list);
  }
  return { classes };
}

const R8_FRAME = /^(\s*at\s+)([\w.$]+)\.([\w$<>]+)\(([^:)]*)(?::(\d+))?\)(.*)$/;
const R8_HEAD = /^((?:Caused by: |Suppressed: )?)([\w.$]+)(:.*)?$/;

/** Original line of the obfuscated line `n` inside entry `e` (R8: `origStart + (n - from)`, never past `origEnd`); `n` itself when the mapping gives no original range. */
function originalLine(e: MethodEntry, n: number): number {
  if (e.from <= 0 || e.origStart <= 0) return n;
  return Math.min(e.origStart + (n - e.from), Math.max(e.origEnd, e.origStart));
}

/** Frames one obfuscated frame is expanded to at most (a mapping file is uploaded by the project, not trusted to be small). */
const MAX_INLINED_FRAMES = 20;
/**
 * Lines added by unfolding in one stack (beyond one line per input line). The stack is client-controlled and every frame can be aimed at the
 * deepest inline group of the mapping: without this, a stack of MAX_STACK_LINES frames would come out MAX_INLINED_FRAMES times longer.
 * Once spent, the remaining frames are still retraced, on one line each.
 */
export const MAX_UNFOLDED_LINES = 400;

/**
 * Restores class and method names of an Android stack trace; line numbers are mapped back to the source when the mapping carries the original range.
 * R8 inlining: several entries share the same obfuscated range (the inlined callee first, then its callers, as in the file); the frame is then
 * replaced by one line per entry, innermost first, like R8's own retrace.
 */
export function retrace(stack: string, map: R8Mapping): string {
  let unfolded = 0;
  return lines(stack).flatMap((line) => {
    const f = R8_FRAME.exec(line);
    if (f) {
      const cls = map.classes.get(f[2]);
      if (!cls) return [line];
      const entries = cls.methods.get(f[3]) ?? [];
      const n = f[5] ? Number(f[5]) : undefined;
      const inRange = n !== undefined ? entries.filter((x) => x.to > 0 && x.from <= n && n <= x.to).slice(0, MAX_INLINED_FRAMES) : [];
      const frame = (e: MethodEntry | undefined, shown: string) => `${f[1]}${e ? e.cls : cls.name}.${e ? e.name : f[3]}(${f[4]}${shown})${f[6]}`;
      if (inRange.length && n !== undefined) {
        const shown = inRange.slice(0, 1 + Math.min(inRange.length - 1, MAX_UNFOLDED_LINES - unfolded));
        unfolded += shown.length - 1;
        return shown.map((e) => frame(e, `:${originalLine(e, n)}`));
      }
      return [frame(entries.find((x) => x.to === 0) || entries[0], f[5] ? `:${f[5]}` : '')];
    }
    const h = R8_HEAD.exec(line);
    const cls = h && map.classes.get(h[2]);
    return [h && cls ? `${h[1]}${cls.name}${h[3] ?? ''}` : line];
  }).join('\n');
}

const SAFE_NAME = /^(?!.*\.\.)(?!\/)[A-Za-z0-9_.@+\/-]{1,300}$/;
const SAFE_RELEASE = /^[A-Za-z0-9_.+@-]{1,100}$/;
export const safeRelease = (r: string) => SAFE_RELEASE.test(r);
/** Uploaded file names end up in S3 keys: no traversal, no odd characters. */
export const safeFileName = (n: string) => SAFE_NAME.test(n);
