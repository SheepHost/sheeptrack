#!/usr/bin/env node
// sheeptrack setup [--dry-run] [--json] [--yes]: installs the web SDK (see setup.mjs)
// sheeptrack sourcemaps upload --release 1.4.2 --dir dist [--file app/build/outputs/mapping/release/mapping.txt]
// No dependency: Node's fetch / FormData / fs. The private key (scope "sourcemaps") comes from --key or SHEEPTRACK_API_KEY.
import { realpathSync } from 'node:fs';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SETUP_USAGE, setup, terminalAsk } from './setup.mjs';

const USAGE = `Usage:
  sheeptrack setup [--dry-run] [--json] [--yes] [--key <pk_...>] [--host <server>]   (install the web SDK in a project: sheeptrack setup --help)
  sheeptrack sourcemaps upload --release <version> [--dir <folder>] [--file <mapping.txt>] [--url <server>] [--key <sk_...>]

  --release   release / app version the files belong to (SDK "release" option or app_version)
  --dir       folder searched recursively for *.map files (names are kept relative to it); repeatable
  --file      an Android R8 mapping.txt (uploaded as "mapping.txt"), or a single .map file; repeatable with --dir
  --url       server base URL, https only (http is accepted for localhost); default: $SHEEPTRACK_URL
  --key       private API key with the "sourcemaps" scope (default: $SHEEPTRACK_API_KEY). Prefer the variable: an argument shows up in the process list and the shell history
`;

const REPEATABLE = new Set(['dir', 'file']);
/** Options without a value ("--dry-run"): they never take the next token. */
const FLAGS = new Set(['dry-run', 'json', 'yes', 'no-install']);

/** Parses "--name value" pairs; returns { positional, opts }. */
export function parseArgs(argv) {
  const positional = [];
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const name = eq > 0 ? a.slice(2, eq) : a.slice(2);
      if (FLAGS.has(name)) {
        if (eq > 0) throw new Error(`--${name} takes no value`);
        opts[name] = true;
        continue;
      }
      // "--key --release 1": the next token is another option, not the value (it would swallow the flag and send "--release" as the key).
      const value = eq > 0 ? a.slice(eq + 1) : argv[i + 1]?.startsWith('--') ? undefined : argv[++i];
      if (value === undefined) throw new Error(`Missing value for --${name}`);
      // --dir and --file may be given several times: one occurrence stays a string, more become a list.
      opts[name] = REPEATABLE.has(name) && name in opts ? [...[].concat(opts[name]), value] : value;
    } else positional.push(a);
  }
  return { positional, opts };
}

/**
 * Recursive search of *.map. Real files and folders come first, then the symbolic links, which are followed only when their target is
 * under the real path of `root` and not inside a node_modules (or .git) folder (a link must not take the walk to another project, or to
 * dependencies). A real folder is entered once, whatever the number of links to it (this also ends link loops).
 */
async function* walk(root) {
  const base = await realpath(root);
  const seen = new Set([base]); // real paths of the folders already entered
  const links = [];
  const inside = (real) => {
    const r = relative(base, real);
    return !(r === '..' || r.startsWith(`..${sep}`) || isAbsolute(r) || r.split(sep).some((x) => x === 'node_modules' || x === '.git'));
  };
  // A sub-folder that cannot be read (EACCES, vanished meanwhile) is reported and skipped: it must not end the whole walk. The folder
  // given by the user is different: if that one cannot be read, nothing was searched and the error stands.
  async function* scan(dir, top = false) {
    let entries;
    try { entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)); } catch (e) {
      if (top) throw e;
      console.error(`skipped ${dir}: ${e.code ?? e.message}`);
      return;
    }
    for (const e of entries) {
      if (e.name === 'node_modules' || e.name === '.git') continue;
      const p = join(dir, e.name);
      if (e.isSymbolicLink()) links.push(p);
      else if (e.isDirectory()) {
        let real;
        try { real = await realpath(p); } catch { continue; }
        if (!seen.has(real)) { seen.add(real); yield* scan(p); }
      } else if (e.isFile() && e.name.endsWith('.map')) yield p;
    }
  }
  yield* scan(root, true);
  for (let p; (p = links.shift());) { // a followed folder may hold more links: the list grows while it is read
    let real, st;
    try { real = await realpath(p); st = await stat(real); } catch { continue; } // broken link
    if (!inside(real)) continue;
    if (st.isDirectory()) {
      if (!seen.has(real)) { seen.add(real); yield* scan(p); }
    } else if (st.isFile() && basename(p).endsWith('.map')) yield p;
  }
}

/** A usage error: reported without a stack, exit code 2. */
const usageError = (message) => Object.assign(new Error(message), { usage: true });

/** Files to upload: [{ path, name }] where name is the logical file name stored on the server. */
export async function collect({ dir, file }) {
  const out = [];
  for (const d of [].concat(dir ?? [])) {
    if (!(await stat(d)).isDirectory()) throw new Error(`${d} is not a directory`);
    for await (const p of walk(d)) out.push({ path: p, name: relative(d, p).split(sep).join('/') });
  }
  // The server only takes a source map (*.map) or an R8 file named exactly mapping.txt: mapping-1.4.2.txt must be sent under that name.
  const given = [].concat(file ?? []);
  // --file takes a source map or an R8 mapping file; anything else (a .env, a key, a log) would be uploaded to the server as "mapping.txt".
  for (const f of given) if (!/\.map$/.test(f) && !/^mapping.*\.txt$/.test(basename(f))) throw usageError(`--file expects a .map file or an R8 mapping*.txt, got ${f}`);
  const named = [...new Set(given.map((f) => resolve(f)))] // the same file given twice is sent once
    .map((f) => ({ path: f, name: f.endsWith('.map') ? basename(f) : 'mapping.txt' }));
  // Uploads run in parallel and the server keeps one file per name: two --file entries under one name would overwrite each other.
  // (Two --dir folders holding the same relative .map path, or a --dir file and a --file of the same name, still collide: the former behaviour.)
  const r8 = named.filter((f) => f.name === 'mapping.txt');
  if (r8.length > 1) throw usageError(`Only one R8 mapping file per upload (they all go under the name mapping.txt, the last would replace the others): got ${r8.map((f) => f.path).join(', ')}`);
  const byName = new Map();
  for (const f of named) {
    if (byName.has(f.name)) throw usageError(`Two different --file entries would be uploaded as "${f.name}": ${byName.get(f.name)} and ${f.path}`);
    byName.set(f.name, f.path);
  }
  for (const f of named) if (!out.some((o) => o.name === f.name && resolve(o.path) === f.path)) out.push(f); // already found by --dir: one upload
  return out;
}

const RETRY_STATUS = new Set([429, 502, 503, 504]);
const RETRY_MAX_WAIT_MS = 10_000;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/**
 * Retry-After as a delay in ms, capped; undefined when absent or unreadable. Only what the HTTP spec allows counts: whole seconds,
 * or an HTTP date (starting with a day name, as "Wed, 21 Oct 2015 07:28:00 GMT"). Date.parse alone also "reads" `1.5` or `1e3` as a
 * date long past, which would mean no wait at all.
 */
function retryAfter(res) {
  const h = res.headers.get('retry-after')?.trim();
  if (!h) return undefined;
  const ms = /^\d+$/.test(h) ? Number(h) * 1000 : /^[A-Za-z]{3,9},?\s/.test(h) ? Date.parse(h) - Date.now() : Number.NaN;
  return Number.isFinite(ms) ? Math.min(Math.max(ms, 0), RETRY_MAX_WAIT_MS) : undefined;
}
/** First retry delay: $SHEEPTRACK_RETRY_BASE_MS when it is a non-negative number, else 500. */
const retryBase = (env) => {
  const v = env.SHEEPTRACK_RETRY_BASE_MS?.trim();
  return v && Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : 500;
};

/** Up to 3 attempts; only a network error, 429, 502, 503 or 504 is retried (any other status is final). `baseMs`: first backoff, doubled each time. */
async function upload(base, key, release, f, baseMs = 500) {
  const data = await readFile(f.path);
  let last;
  for (let attempt = 0; attempt < 3; attempt++) {
    const form = new FormData(); // a body is consumed by a request: rebuilt for each attempt
    form.set('release', release);
    form.set('name', f.name);
    form.set('file', new Blob([data]), basename(f.path));
    let res;
    try {
      // redirect: 'error': fetch resends the Authorization header to the same origin and drops it across origins, but a redirect from a
      // key-bearing endpoint is never expected, so it is refused rather than followed (a proxy or a compromised host could redirect it).
      res = await fetch(`${base}/api/v1/sourcemaps`, { method: 'POST', redirect: 'error', headers: { authorization: `Bearer ${key}` }, body: form });
    } catch (e) {
      last = new Error(`${f.name}: ${e.cause?.code ?? e.cause?.message ?? e.message}`); // a network error otherwise carries no file name
      if (/redirect/i.test(e.cause?.message ?? '')) throw new Error(`${f.name}: the server answered with a redirect, refused (the API key is not sent to another address)`, { cause: e });
      if (attempt < 2) await wait(baseMs * 2 ** attempt);
      continue;
    }
    if (res.ok) return;
    last = new Error(`${f.name}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
    if (!RETRY_STATUS.has(res.status)) throw last;
    if (attempt < 2) await wait(retryAfter(res) ?? baseMs * 2 ** attempt);
  }
  throw last;
}

export async function main(argv, env = process.env) {
  if (argv.includes('--help') || argv.includes('-h')) { console.log(argv[0] === 'setup' ? SETUP_USAGE : USAGE); return 0; }
  let parsed;
  try { parsed = parseArgs(argv); } catch (e) { console.error(`${e.message}\n\n${USAGE}`); return 2; }
  const { positional, opts } = parsed;
  if (positional[0] === 'setup') {
    if (positional.length > 1) { console.error(SETUP_USAGE); return 2; }
    return setup(opts, env, { out: (s) => console.log(s), err: (s) => console.error(s), ask: terminalAsk() });
  }
  // Anything but "sourcemaps upload" (no argument included) is a usage error: a CI step that calls the wrong command must fail.
  if (positional[0] !== 'sourcemaps' || positional[1] !== 'upload') {
    console.error(USAGE);
    return 2;
  }
  const base = (opts.url ?? env.SHEEPTRACK_URL ?? '').replace(/\/$/, '');
  const key = opts.key ?? env.SHEEPTRACK_API_KEY;
  if (!opts.release || !base || !key || (!opts.dir && !opts.file)) {
    console.error(`Missing --release, --dir/--file, --url (or SHEEPTRACK_URL) or --key (or SHEEPTRACK_API_KEY)\n\n${USAGE}`);
    return 2;
  }
  // The key travels in the Authorization header: never in clear over a network (loopback excepted, for local tests).
  if (!/^https:\/\//i.test(base) && !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(base)) {
    console.error(`Refusing to send the API key over ${base.split('/')[0] || 'a non-https URL'}: use an https:// server URL`);
    return 2;
  }
  let files;
  try { files = await collect(opts); } catch (e) {
    if (!e.usage) throw e;
    console.error(e.message);
    return 2;
  }
  if (!files.length) {
    console.error('No *.map file found');
    return 1;
  }
  let failed = 0;
  const baseMs = retryBase(env); // first retry delay (tests shorten it)
  // Small fixed concurrency: friendly to the server's rate limits and to memory.
  const queue = [...files];
  await Promise.all(Array.from({ length: Math.min(4, files.length) }, async () => {
    for (let f; (f = queue.shift());) {
      try {
        await upload(base, key, opts.release, f, baseMs);
        console.log(`uploaded ${f.name}`);
      } catch (e) {
        failed++;
        console.error(`FAILED ${e.message}`);
      }
    }
  }));
  console.log(`${files.length - failed}/${files.length} files uploaded for release ${opts.release}`);
  return failed ? 1 : 0;
}

// realpath: npm runs bins through a node_modules/.bin symlink, argv[1] is the link.
if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(e.message); process.exitCode = 1; });
}
