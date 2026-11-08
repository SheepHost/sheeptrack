#!/usr/bin/env node
// sheeptrack sourcemaps upload --release 1.4.2 --dir dist [--file app/build/outputs/mapping/release/mapping.txt]
// No dependency: Node's fetch / FormData / fs. The private key (scope "sourcemaps") comes from --key or SHEEPTRACK_API_KEY.
import { realpathSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { basename, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const USAGE = `Usage:
  sheeptrack sourcemaps upload --release <version> [--dir <folder>] [--file <mapping.txt>] [--url <server>] [--key <sk_...>]

  --release   release / app version the files belong to (SDK "release" option or app_version)
  --dir       folder searched recursively for *.map files (names are kept relative to it)
  --file      an Android R8 mapping.txt (uploaded as "mapping.txt"); repeatable with --dir
  --url       server base URL (default: $SHEEPTRACK_URL)
  --key       private API key with the "sourcemaps" scope (default: $SHEEPTRACK_API_KEY)
`;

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
      opts[name] = value;
    } else positional.push(a);
  }
  return { positional, opts };
}

async function* walk(dir) {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.git') continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (e.isFile() && e.name.endsWith('.map')) yield p;
  }
}

/** Files to upload: [{ path, name }] where name is the logical file name stored on the server. */
export async function collect({ dir, file }) {
  const out = [];
  if (dir) {
    if (!(await stat(dir)).isDirectory()) throw new Error(`${dir} is not a directory`);
    for await (const p of walk(dir)) out.push({ path: p, name: relative(dir, p).split(sep).join('/') });
  }
  if (file) out.push({ path: file, name: basename(file) === 'mapping.txt' ? 'mapping.txt' : basename(file) });
  return out;
}

async function upload(base, key, release, f) {
  const form = new FormData();
  form.set('release', release);
  form.set('name', f.name);
  form.set('file', new Blob([await readFile(f.path)]), basename(f.path));
  const res = await fetch(`${base}/api/v1/sourcemaps`, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: form });
  if (!res.ok) throw new Error(`${f.name}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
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
  const files = await collect(opts);
  if (!files.length) {
    console.error('No *.map file found');
    return 1;
  }
  let failed = 0;
  // Small fixed concurrency: friendly to the server's rate limits and to memory.
  const queue = [...files];
  await Promise.all(Array.from({ length: Math.min(4, files.length) }, async () => {
    for (let f; (f = queue.shift());) {
      try {
        await upload(base, key, opts.release, f);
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
