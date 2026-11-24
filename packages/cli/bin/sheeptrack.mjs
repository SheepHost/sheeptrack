#!/usr/bin/env node
// sheeptrack sourcemaps upload --release 1.4.2 --dir dist [--file app/build/outputs/mapping/release/mapping.txt]
// No dependency: Node's fetch / FormData / fs. The private key (scope "sourcemaps") comes from --key or SHEEPTRACK_API_KEY.
import { realpathSync } from 'node:fs';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { basename, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const USAGE = `Usage:
  sheeptrack sourcemaps upload --release <version> [--dir <folder>] [--file <mapping.txt>] [--url <server>] [--key <sk_...>]

  --release   release / app version the files belong to (SDK "release" option or app_version)
  --dir       folder searched recursively for *.map files (names are kept relative to it); repeatable
  --file      an Android R8 mapping.txt (uploaded as "mapping.txt"), or a single .map file; repeatable with --dir
  --url       server base URL, https only (http is accepted for localhost); default: $SHEEPTRACK_URL
  --key       private API key with the "sourcemaps" scope (default: $SHEEPTRACK_API_KEY). Prefer the variable: an argument shows up in the process list and the shell history
`;

const REPEATABLE = new Set(['dir', 'file']);

/** Parses "--name value" pairs; returns { positional, opts }. */
export function parseArgs(argv) {
  const positional = [];
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const name = eq > 0 ? a.slice(2, eq) : a.slice(2);
      const value = eq > 0 ? a.slice(eq + 1) : argv[++i];
      if (value === undefined) throw new Error(`Missing value for --${name}`);
      // --dir and --file may be given several times: one occurrence stays a string, more become a list.
      opts[name] = REPEATABLE.has(name) && name in opts ? [...[].concat(opts[name]), value] : value;
    } else positional.push(a);
  }
  return { positional, opts };
}

/** Recursive search of *.map. Symbolic links are followed (a link to a .map or to a folder counts); `up` = real paths of the folders being walked, so a link back to one of them is not entered again. */
async function* walk(dir, up) {
  up ??= new Set([await realpath(dir)]);
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.git') continue;
    const p = join(dir, e.name);
    let st = e;
    if (e.isSymbolicLink()) {
      try { st = await stat(p); } catch { continue; } // broken link
    }
    if (st.isDirectory()) {
      const real = await realpath(p);
      if (!up.has(real)) yield* walk(p, new Set([...up, real]));
    } else if (st.isFile() && e.name.endsWith('.map')) yield p;
  }
}

/** Files to upload: [{ path, name }] where name is the logical file name stored on the server. */
export async function collect({ dir, file }) {
  const out = [];
  for (const d of [].concat(dir ?? [])) {
    if (!(await stat(d)).isDirectory()) throw new Error(`${d} is not a directory`);
    for await (const p of walk(d)) out.push({ path: p, name: relative(d, p).split(sep).join('/') });
  }
  // The server only takes a source map (*.map) or an R8 file named exactly mapping.txt: mapping-1.4.2.txt must be sent under that name.
  for (const f of [].concat(file ?? [])) out.push({ path: f, name: f.endsWith('.map') ? basename(f) : 'mapping.txt' });
  return out;
}

const RETRY_STATUS = new Set([429, 502, 503, 504]);
const RETRY_MAX_WAIT_MS = 10_000;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** Retry-After as a delay in ms (seconds or an HTTP date), capped; undefined when absent or unreadable. */
function retryAfter(res) {
  const h = res.headers.get('retry-after');
  if (!h) return undefined;
  const ms = /^\d+$/.test(h.trim()) ? Number(h) * 1000 : Date.parse(h) - Date.now();
  return Number.isFinite(ms) ? Math.min(Math.max(ms, 0), RETRY_MAX_WAIT_MS) : undefined;
}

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
      res = await fetch(`${base}/api/v1/sourcemaps`, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: form });
    } catch (e) {
      last = new Error(`${f.name}: ${e.cause?.code ?? e.cause?.message ?? e.message}`); // a network error otherwise carries no file name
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
  const { positional, opts } = parseArgs(argv);
  if (positional[0] !== 'sourcemaps' || positional[1] !== 'upload') {
    console.error(USAGE);
    return positional.length ? 2 : 0;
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
  const files = await collect(opts);
  if (!files.length) {
    console.error('No *.map file found');
    return 1;
  }
  let failed = 0;
  const baseMs = Number(env.SHEEPTRACK_RETRY_BASE_MS ?? 500); // first retry delay (tests shorten it)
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
