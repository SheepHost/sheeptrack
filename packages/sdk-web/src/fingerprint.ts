import { murmur3 } from '@sheeptrack/protocol';

/**
 * Error fingerprint without build noise: a bundler renames its output `index-Dk9HfQzL.js` on every build and a minifier
 * renames functions (`at Ut (…)` today, `at e (…)` tomorrow), which would open a new issue per deployment.
 * The server trusts this fingerprint, so the normalisation lives here. apps/server/src/ingest/ingest.lib.ts has its own version for events
 * that carry none (other SDKs, old clients): it is NOT a copy. It keeps 1 stack frame (the SDK 3), hashes with sha256 (the SDK
 * murmur3), scans in linear time with its own caps, and keeps readable names that the SDK, short of bytes, treats as hashes (an
 * 8-letter PascalCase file name, `utils2024`). The two must agree on the common cases, or one error gets two issues:
 * test/fingerprint.test.ts compiles the server's block and compares both on a corpus.
 * Here the inputs are capped before normalising (message 500 and type 100, as on the server; stack 4000): the regexes below are
 * quadratic on hostile text (`a.a.a.…`, a long run of spaces), so they must never see an unbounded string on the site's main thread.
 */
/**
 * One of four shapes (a regex alternative each): a lowercase hex digest of 8+ digits, which also covers a timestamp / build number
 * (webpack contenthash); letters AND digits, 6+ word characters (webpack short hash, rollup/vite/esbuild base64url or base36 hash);
 * no digit at all (~1 rollup/vite hash in 4; those are exactly 8 chars): mixed case, since an 8-letter PascalCase file name is stripped
 * too (a random mixed-case hash looks just like one; that only merges paths, whereas keeping a hash splits every deploy);
 * esbuild chunk hashes are 8 chars of [A-Z0-9]: without a digit (1 in 14) they are 8 capitals.
 */
const isHashToken = (t: string): boolean => /^[0-9a-f]{8,}$|^(?=.*\d)(?=.*[A-Za-z])\w{6,}$|^(?=.*[a-z])(?=.*[A-Z])[A-Za-z_]{8}$|^[A-Z]{8}$/.test(t);

/** A base64url hash (Vite/Rollup, 8 chars) can itself contain `-`, which would otherwise split it into two harmless-looking tokens: the last 8 characters are judged as a whole. */
const stripHash = (p: string): string =>
  p.replace(/(^|.-)([\w-]{8})$/, (m, a: string, h: string) => (/^[a-z]{2,}-\d+$/.test(h) || !isHashToken(h.replace(/-/g, '_')) ? m : a.slice(0, -1))); // `jquery-3` / `react-18` are a name and a version, not a hash

/** Normalises a URL or path: no origin, no query/hash, no `:line:col`, build hashes removed from the file name (directories are kept as they are). */
function normalizeLocation(loc: string): string {
  const path = loc.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*|[?#].*$|:\d+(?::\d+)?$/gi, ''); // origin, query / hash, :line:col
  const dir = path.slice(0, path.lastIndexOf('/') + 1);
  const parts = path.slice(dir.length).split('.');
  const ext = parts.length > 1 ? '.' + parts.pop() : '';
  const stem = parts.map((p) => stripHash(p).split('-').filter((t) => t && !isHashToken(t)).join('-')).filter(Boolean).join('.');
  return dir + stem + ext;
}

/** Minified identifiers are 1-3 characters long (`e`, `Ut`, `$e_`); such a name differs from one build to the next. */
const normalizeFunctionName = (fn: string): string =>
  fn.replace(/^(?:async|new)\s+/, '').split('.').map((p) => (/^(?:[A-Za-z_$][\w$]{0,2})?$/.test(p) ? '?' : p)).join('.'); // anonymous (empty) is as unstable as minified

/** One stack-trace line (V8 `at fn (url:1:2)`, Firefox/Safari `fn@url:1:2`, Dart `#0 fn (url:1:2)`) as `function|path`; '' if it is not a frame. */
export function normalizeStackFrame(line: string): string {
  const l = line.trim();
  const m = /^(?:at\s+|#\d+\s+)(?:async\s+)?(?:(.+?)\s+\()?(.+?)\)?$/.exec(l) || /^([^\s@]*)@(\S.*)$/.exec(l);
  return m ? `${normalizeFunctionName(m[1] ?? '')}|${normalizeLocation(m[2])}` : '';
}

/** The first `max` frame lines of a stack (the `Type: message` header and anything not shaped like a frame are skipped). */
export const stackFrames = (stack: string, max: number): string[] => stack.split('\n').map(normalizeStackFrame).filter(Boolean).slice(0, max);

/** Error message without what varies between occurrences or builds: numbers, hex addresses, URL origin/query and bundle hashes. */
export function normalizeErrorMessage(message: string): string {
  return message
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s)'"]*[^\s)'".,;:!?]/gi, (u) => normalizeLocation(u))
    .replace(/\b0x[0-9a-f]+\b/gi, 'X')
    .replace(/\d+/g, '0');
}

/** The fingerprint of an error, from its capped type, message and stack. */
export const fingerprint = (type: string, message: string, stack: string): string => murmur3([type, normalizeErrorMessage(message), ...stackFrames(stack, 3)].join('|')).toString(16);
