// sheeptrack setup: installs the web SDK into a project. Detects the framework from package.json, builds a plan (files to create or
// edit, as a diff), and writes it only once confirmed. No dependency: Node's fs and child_process.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline/promises';

export const SETUP_USAGE = `Usage:
  sheeptrack setup [--dir <project>] [--key <pk_...>] [--host <server>] [--dry-run] [--json] [--yes] [--no-install] [--framework <name>]

  --dir         project folder (default: current folder)
  --key         project PUBLIC key (pk_...), from Settings > Installation (default: $SHEEPTRACK_KEY). A private key (sk_...) is refused
  --host        your SheepTrack server, https only (http for localhost) (default: $SHEEPTRACK_HOST)
  --dry-run     show what would change, write nothing
  --json        machine output: one JSON object on stdout, no prompt
  --yes         apply without asking (without it, a terminal asks; with no terminal nothing is written and the exit code is 3)
  --no-install  do not run the package manager
  --framework   skip detection: angular, next, astro, vite, html

  Exit codes: 0 done (or nothing to do), 1 failed, 2 usage error, 3 confirmation needed
`;

/** A usage error: reported without a stack, exit code 2. */
const usageError = (message) => Object.assign(new Error(message), { usage: true });

export const FRAMEWORKS = ['angular', 'next', 'astro', 'vite', 'html'];

/** Framework from the dependencies of a package.json (object, or null when there is none). Order matters: Next and Astro ship React/Vite too. */
export function detectFramework(pkg) {
  const deps = { ...pkg?.devDependencies, ...pkg?.dependencies };
  const has = (n) => Object.hasOwn(deps, n);
  if (has('@angular/core')) return 'angular';
  if (has('next')) return 'next';
  if (has('astro')) return 'astro';
  if (has('nuxt')) return 'nuxt'; // detected, not supported: reported as such
  if (has('vite')) return 'vite';
  return null;
}

/** Package manager from the lockfile (and the packageManager field), else npm. */
export function detectPackageManager(files, pkg) {
  const pm = /^(pnpm|yarn|bun|npm)@/.exec(pkg?.packageManager ?? '')?.[1];
  if (pm) return pm;
  if (files.has('pnpm-lock.yaml')) return 'pnpm';
  if (files.has('yarn.lock')) return 'yarn';
  if (files.has('bun.lock') || files.has('bun.lockb')) return 'bun';
  return 'npm';
}
export const installCommand = (pm) => [pm, pm === 'npm' ? 'install' : 'add', '@sheeptrack/web'];

// ---- text helpers (pure) ----
const eolOf = (s) => (s.includes('\r\n') ? '\r\n' : '\n');
/** Lines written with \n are converted to the file's own line ending. */
const withEol = (text, eol) => (eol === '\n' ? text : text.replace(/\n/g, eol));
const IMPORT_RE = /^import\b[^;'"]*?(?:from\s*)?(['"])[^'"\n]+\1[^\n;]*;?[ \t]*$/gm;

/** Inserts lines after the last top-level import (or at the top of the file when it has none). Returns the new text. */
export function addAfterImports(src, importLine, code) {
  const eol = eolOf(src);
  let end = 0;
  for (const m of src.matchAll(IMPORT_RE)) end = m.index + m[0].length;
  const block = withEol(end ? '\n' + importLine + '\n' + (code ? '\n' + code : '') : importLine + '\n' + (code ? '\n' + code + '\n\n' : '\n'), eol);
  if (!end) return block + src;
  const head = src.slice(0, end), tail = src.slice(end);
  return head + block.replace(/\s+$/, '') + (tail.startsWith(eol) || !tail ? '' : eol) + tail;
}

/** Inserts a line before </head>, indented one level deeper than that tag. Null when the page has no </head>. */
export function addToHead(html, tag) {
  const m = /^([ \t]*)<\/head>/im.exec(html);
  const eol = eolOf(html);
  if (m) return html.slice(0, m.index) + m[1] + '  ' + tag + eol + html.slice(m.index);
  const i = html.search(/<\/head>/i); // </head> in the middle of a line
  return i < 0 ? null : html.slice(0, i) + tag + html.slice(i);
}

/** Appends NAME=value lines for the names the file does not define yet. Existing values are never changed. */
export function addEnv(src, vars) {
  const eol = src ? eolOf(src) : '\n';
  const missing = Object.entries(vars).filter(([n]) => !new RegExp('^\\s*(?:export\\s+)?' + n + '\\s*=', 'm').test(src));
  if (!missing.length) return src;
  return src + (src && !src.endsWith('\n') ? eol : '') + missing.map(([n, v]) => n + '=' + v + eol).join('');
}

// ---- diff ----
/** Unified diff (2 lines of context) of two texts, by longest common subsequence; prefix/suffix trimming first, and a plain replace when the middle is huge. */
export function unifiedDiff(file, before, after) {
  const a = before === '' ? [] : before.split(/\r?\n/), b = after === '' ? [] : after.split(/\r?\n/);
  if (a.at(-1) === '') a.pop();
  if (b.at(-1) === '') b.pop();
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a.at(-1 - s) === b.at(-1 - s)) s++;
  const am = a.slice(p, a.length - s), bm = b.slice(p, b.length - s);
  const ops = a.slice(0, p).map((t) => [' ', t]);
  if (am.length * bm.length > 4e6) ops.push(...am.map((t) => ['-', t]), ...bm.map((t) => ['+', t]));
  else {
    const L = Array.from({ length: am.length + 1 }, () => new Uint32Array(bm.length + 1));
    for (let i = am.length - 1; i >= 0; i--) for (let j = bm.length - 1; j >= 0; j--) L[i][j] = am[i] === bm[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    for (let i = 0, j = 0; i < am.length || j < bm.length;) {
      if (i < am.length && j < bm.length && am[i] === bm[j]) { ops.push([' ', am[i]]); i++; j++; }
      else if (i < am.length && (j === bm.length || L[i + 1][j] >= L[i][j + 1])) ops.push(['-', am[i++]]);
      else ops.push(['+', bm[j++]]);
    }
  }
  ops.push(...a.slice(a.length - s).map((t) => [' ', t]));
  const C = 2, keep = ops.map(([k], i) => k !== ' ' || ops.slice(Math.max(0, i - C), i + C + 1).some(([x]) => x !== ' '));
  const out = [before === '' ? '--- /dev/null' : '--- a/' + file, '+++ b/' + file];
  for (let i = 0; i < ops.length; i++) {
    if (!keep[i]) { if (!i || keep[i - 1]) out.push('...'); continue; }
    out.push(ops[i][0] + ops[i][1]);
  }
  return out.join('\n');
}

// ---- planning ----
const first = (ctx, names) => names.find((n) => ctx.has(n));
const kv = (key, host) => ({ key: JSON.stringify(key), host: JSON.stringify(host) });

/** Shared by Vite and Next: variables go to .env.local (created, or appended without touching a defined variable). */
function envChanges(ctx, names) {
  const vars = { [names.key]: ctx.key, [names.host]: ctx.host };
  const out = [];
  const local = ctx.read('.env.local') ?? '';
  const next = addEnv(local, vars);
  if (next !== local) out.push({ file: '.env.local', before: ctx.read('.env.local'), after: next });
  if (ctx.has('.env.example')) {
    const ex = ctx.read('.env.example'), added = addEnv(ex, { [names.key]: '', [names.host]: '' });
    if (added !== ex) out.push({ file: '.env.example', before: ex, after: added });
  }
  return out;
}

/** .env.local is not committed: a build made elsewhere would have neither variable, and the SDK would send nothing. */
const envNote = (names) => 'Set ' + names.key + ' and ' + names.host + ' where the site is built for production too (hosting settings or CI): .env.local stays on this machine.';

const PLANNERS = {
  angular(ctx) {
    const f = first(ctx, ['src/main.ts', 'main.ts']);
    if (!f) return { notes: ['No src/main.ts found: add init() by hand where the app starts (see /llms.txt on your server).'] };
    const src = ctx.read(f);
    if (/@sheeptrack\/web/.test(src)) return { done: true };
    const { key, host } = kv(ctx.key, ctx.host);
    return {
      needsPackage: true,
      changes: [{ file: f, before: src, after: addAfterImports(src, "import { init } from '@sheeptrack/web';", 'init(' + key + ', { host: ' + host + ' });') }],
      notes: ['The public key is written in ' + f + ' (it is public by design). Move it to src/environments/ if you prefer.'],
    };
  },

  vite(ctx) {
    const f = first(ctx, ['src/main.tsx', 'src/main.ts', 'src/main.jsx', 'src/main.js']);
    if (!f) return { notes: ['No src/main.(ts|tsx|js|jsx) found: add init() by hand where the app starts (see /llms.txt on your server).'] };
    const src = ctx.read(f);
    if (/@sheeptrack\/web/.test(src)) return { done: true };
    const envNames = { key: 'VITE_SHEEPTRACK_KEY', host: 'VITE_SHEEPTRACK_HOST' };
    const code = "init(import.meta.env.VITE_SHEEPTRACK_KEY, {\n  host: import.meta.env.VITE_SHEEPTRACK_HOST,\n  environment: import.meta.env.DEV ? 'dev' : 'prod',\n  debug: import.meta.env.DEV,\n});";
    return {
      needsPackage: true,
      changes: [{ file: f, before: src, after: addAfterImports(src, "import { init } from '@sheeptrack/web';", code) }, ...envChanges(ctx, envNames)],
      notes: [envNote(envNames)],
    };
  },

  next(ctx) {
    const layout = first(ctx, ['app/layout.tsx', 'src/app/layout.tsx', 'app/layout.jsx', 'src/app/layout.jsx', 'app/layout.js', 'src/app/layout.js']);
    const envNames = { key: 'NEXT_PUBLIC_SHEEPTRACK_KEY', host: 'NEXT_PUBLIC_SHEEPTRACK_HOST' };
    const initCode = "init(process.env.NEXT_PUBLIC_SHEEPTRACK_KEY, {\n  host: process.env.NEXT_PUBLIC_SHEEPTRACK_HOST,\n  environment: process.env.NODE_ENV === 'production' ? 'prod' : 'dev',\n  debug: process.env.NODE_ENV !== 'production',\n});";
    if (layout) {
      const src = ctx.read(layout);
      if (/sheeptrack/i.test(src)) return { done: true };
      const ts = layout.endsWith('.tsx');
      const dir = dirname(layout), comp = join(dir, ts ? 'sheeptrack.tsx' : layout.endsWith('.jsx') ? 'sheeptrack.jsx' : 'sheeptrack.js').split(sep).join('/');
      const body = /<body\b[^>]*>/.exec(src);
      if (!body) return { notes: ['No <body> found in ' + layout + ': render <SheepTrack /> (from ' + comp + ') inside it by hand.'], changes: ctx.has(comp) ? [] : [{ file: comp, before: null, after: nextComponent(ts, ctx) }], needsPackage: true };
      const eol = eolOf(src);
      const lineStart = src.lastIndexOf('\n', body.index) + 1, indent = /^[ \t]*/.exec(src.slice(lineStart))[0];
      const at = body.index + body[0].length;
      let after = src.slice(0, at) + eol + indent + '  <SheepTrack />' + src.slice(at);
      after = addAfterImports(after, "import { SheepTrack } from './sheeptrack';", '');
      const changes = [{ file: layout, before: src, after }];
      const notes = [envNote(envNames)];
      if (ctx.has(comp)) notes.push(comp + ' already exists and was left as it is.');
      else changes.push({ file: comp, before: null, after: nextComponent(ts, ctx) });
      return { needsPackage: true, changes: [...changes, ...envChanges(ctx, envNames)], notes };
    }
    const pageApp = first(ctx, ['pages/_app.tsx', 'src/pages/_app.tsx', 'pages/_app.jsx', 'src/pages/_app.jsx', 'pages/_app.js', 'src/pages/_app.js']);
    if (!pageApp) return { notes: ['Neither app/layout nor pages/_app found: add init() by hand in a client component (see /llms.txt on your server).'] };
    const src = ctx.read(pageApp);
    if (/@sheeptrack\/web/.test(src)) return { done: true };
    // init() does nothing on the server, so a module-level call is safe in _app.
    return { needsPackage: true, changes: [{ file: pageApp, before: src, after: addAfterImports(src, "import { init } from '@sheeptrack/web';", initCode) }, ...envChanges(ctx, envNames)], notes: [envNote(envNames)] };
  },

  astro(ctx) {
    const f = ctx.list('src/layouts').find((n) => n.endsWith('.astro') && /<\/head>/i.test(ctx.read(n)));
    if (!f) return { notes: ['No layout with a <head> found in src/layouts: add the script tag by hand (see /llms.txt on your server).'] };
    const src = ctx.read(f);
    if (/sheeptrack/i.test(src)) return { done: true };
    const after = addToHead(src, scriptTag(ctx, ' is:inline'));
    return after === null ? { notes: ['No </head> in ' + f] } : { changes: [{ file: f, before: src, after }] };
  },

  html(ctx) {
    const f = first(ctx, ['index.html', 'public/index.html', 'src/index.html']);
    if (!f) return { notes: ['No index.html found: add the script tag to your pages by hand (see /llms.txt on your server).'] };
    const src = ctx.read(f);
    if (/sheeptrack/i.test(src)) return { done: true };
    const after = addToHead(src, scriptTag(ctx, ''));
    return after === null ? { notes: ['No </head> in ' + f + ': add the script tag by hand.'] } : { changes: [{ file: f, before: src, after }] };
  },
};

const esc = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const scriptTag = (ctx, extra) => '<script' + extra + ' src="' + esc(ctx.host) + '/sdk/sheeptrack.js" data-key="' + esc(ctx.key) + '" data-host="' + esc(ctx.host) + '" defer></script>';
function nextComponent(ts) {
  return "'use client';\nimport { useEffect } from 'react';\nimport { init } from '@sheeptrack/web';\n\nexport function SheepTrack() {\n  useEffect(() => {\n    init(process.env.NEXT_PUBLIC_SHEEPTRACK_KEY" + (ts ? '!' : '') + ", {\n      host: process.env.NEXT_PUBLIC_SHEEPTRACK_HOST" + (ts ? '!' : '') + ",\n      environment: process.env.NODE_ENV === 'production' ? 'prod' : 'dev',\n      debug: process.env.NODE_ENV !== 'production',\n    });\n  }, []);\n  return null;\n}\n";
}

const KEY_RE = /^pk_[A-Za-z0-9_-]{1,96}$/;
const PLACEHOLDER = { key: 'pk_xxx', host: 'https://your-sheeptrack-host' };

/** The key and host as the plan will write them, or a usage error. A dry run without them uses placeholders. */
export function checkTarget({ key, host }, { dryRun }) {
  if (key?.startsWith('sk_')) throw usageError('That is a private key (sk_...). Never put it in a site: use the project public key (pk_...) from Settings > Installation.');
  if (key !== undefined && !KEY_RE.test(key)) throw usageError('The public key must look like pk_... (letters, digits, - and _).');
  let origin;
  if (host !== undefined) {
    let u;
    try { u = new URL(host); } catch { throw usageError('--host is not a valid URL: ' + host); }
    const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname);
    if (!(u.protocol === 'https:' || (u.protocol === 'http:' && local))) throw usageError('--host must be https:// (http:// only for localhost)');
    if (u.username || u.password) throw usageError('--host must not contain credentials');
    if ((u.pathname !== '/' && u.pathname !== '') || u.search || u.hash) throw usageError('--host must be the server address only, such as https://analytics.example.com');
    origin = u.origin;
  }
  if ((key === undefined || origin === undefined) && !dryRun) throw usageError('Missing --key and/or --host (or SHEEPTRACK_KEY / SHEEPTRACK_HOST)');
  return { key: key ?? PLACEHOLDER.key, host: origin ?? PLACEHOLDER.host, placeholders: key === undefined || origin === undefined };
}

/** Everything the plan reads, as a small object over the project folder (read once, so the plan and the staleness check agree). */
async function openProject(root) {
  const cache = new Map();
  const abs = (rel) => join(root, rel);
  const load = async (rel) => {
    if (!cache.has(rel)) cache.set(rel, await readFile(abs(rel), 'utf8').catch(() => null));
    return cache.get(rel);
  };
  const names = ['package.json', '.env.local', '.env.example', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb', 'package-lock.json', 'index.html', 'public/index.html', 'src/index.html', 'src/main.tsx', 'src/main.ts', 'src/main.jsx', 'src/main.js', 'main.ts',
    ...['app', 'src/app'].flatMap((d) => ['tsx', 'jsx', 'js'].map((e) => d + '/layout.' + e)), ...['pages', 'src/pages'].flatMap((d) => ['tsx', 'jsx', 'js'].map((e) => d + '/_app.' + e)),
    ...['app', 'src/app'].flatMap((d) => ['tsx', 'jsx', 'js'].map((e) => d + '/sheeptrack.' + e))];
  await Promise.all(names.map(load));
  const layoutNames = (await readdir(abs('src/layouts')).catch(() => [])).filter((n) => n.endsWith('.astro')).sort().map((n) => 'src/layouts/' + n);
  await Promise.all(layoutNames.map(load));
  return {
    read: (rel) => cache.get(rel) ?? null,
    has: (rel) => cache.get(rel) != null,
    list: (dir) => (dir === 'src/layouts' ? layoutNames : []),
    present: (rel) => existsSync(abs(rel)),
  };
}

/**
 * The plan: { framework, packageManager, changes: [{ file, action, before, after, diff }], install: [cmd, ...args] | null, notes, status }.
 * status: "ready" (changes to apply), "already_configured", "unsupported" (nothing could be planned; see notes).
 */
export async function plan(root, { key, host, framework, install = true, placeholders = false } = {}) {
  const proj = await openProject(root);
  let pkg = null;
  const raw = proj.read('package.json');
  if (raw !== null) { try { pkg = JSON.parse(raw); } catch { throw usageError('package.json is not valid JSON'); } }
  const fw = framework ?? detectFramework(pkg) ?? (['index.html', 'public/index.html', 'src/index.html'].some((f) => proj.has(f)) ? 'html' : null);
  const packageManager = detectPackageManager(new Set(['pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb'].filter((n) => proj.has(n))), pkg);
  const base = { framework: fw, packageManager, changes: [], install: null, notes: placeholders ? ['Placeholders (pk_xxx, https://your-sheeptrack-host) stand in for --key and --host: pass them to write the real values.'] : [], placeholders };
  if (!fw) return { ...base, status: 'unsupported', notes: ['No supported framework found (looked for Angular, Next, Astro, Vite and an index.html). See /llms.txt on your server for the manual steps.'] };
  if (fw === 'nuxt') return { ...base, status: 'unsupported', notes: ['Nuxt is not set up automatically yet: add a client plugin that calls init() (see /llms.txt on your server).'] };
  const planner = PLANNERS[fw];
  if (!planner) throw usageError('Unknown framework "' + fw + '" (expected one of ' + FRAMEWORKS.join(', ') + ')');
  const r = planner({ ...proj, key, host });
  if (r.done) return { ...base, status: 'already_configured', notes: ['The SDK is already set up in this project: nothing to do.'] };
  const changes = (r.changes ?? []).map((c) => ({ ...c, action: c.before === null ? 'create' : 'modify', diff: unifiedDiff(c.file, c.before ?? '', c.after) }));
  const hasDep = Object.hasOwn({ ...pkg?.dependencies, ...pkg?.devDependencies }, '@sheeptrack/web');
  const needInstall = install && r.needsPackage && !hasDep;
  if (r.needsPackage && !pkg) base.notes.push('No package.json found: install @sheeptrack/web by hand.');
  return {
    ...base, changes, notes: [...base.notes, ...(r.notes ?? [])],
    install: needInstall && pkg ? installCommand(packageManager) : null,
    status: changes.length || needInstall ? 'ready' : 'unsupported',
  };
}

/** Refuses a file that changed since the plan, or a file to create that now exists. */
async function stillValid(root, c) {
  const now = await readFile(join(root, c.file), 'utf8').catch(() => null);
  return now === c.before;
}

/** Writes the changes; if one fails, the ones already written are put back. Returns the files written. */
export async function apply(root, p, { exec = defaultExec } = {}) {
  const base = resolve(root);
  for (const c of p.changes) {
    const rel = relative(base, resolve(base, c.file));
    if (rel.startsWith('..') || isAbsolute(rel)) throw new Error('Refusing to write outside the project: ' + c.file);
    if (!(await stillValid(base, c))) throw new Error(c.file + ' changed since the plan was made: nothing was written. Run the command again.');
  }
  if (p.install) {
    const r = exec(p.install[0], p.install.slice(1), base);
    if (r.status !== 0) throw new Error('"' + p.install.join(' ') + '" failed' + (r.error ? ': ' + r.error.message : ' (exit ' + r.status + ')') + '. Nothing else was written.');
  }
  const done = [];
  try {
    for (const c of p.changes) {
      const path = join(base, c.file);
      await mkdir(dirname(path), { recursive: true });
      const tmp = path + '.sheeptrack-tmp';
      await writeFile(tmp, c.after, { flag: 'wx' });
      await rename(tmp, path);
      done.push(c);
    }
  } catch (e) {
    for (const c of done.reverse()) {
      if (c.before === null) await rm(join(base, c.file), { force: true });
      else await writeFile(join(base, c.file), c.before);
    }
    throw new Error('Could not write ' + e.path + ' (' + (e.code ?? e.message) + '): the files already written were put back.', { cause: e });
  }
  return done.map((c) => c.file);
}

// Windows needs a shell to run npm.cmd / pnpm.cmd. The command is always installCommand(pm): pm matched /^(pnpm|yarn|bun|npm)@/ and the
// arguments are fixed strings, so nothing from the project reaches the shell.
// nosemgrep: javascript.lang.security.audit.spawn-shell-true.spawn-shell-true
const runWith = (stdio) => (cmd, args, cwd) => spawnSync(cmd, args, { cwd, stdio, shell: process.platform === 'win32' });
const defaultExec = runWith('inherit');
/** With --json, stdout holds the one JSON object only: what the package manager prints goes to stderr. */
const jsonExec = runWith(['ignore', 2, 2]);

const render = (p) => [
  p.framework ? 'Framework: ' + p.framework + ' (package manager: ' + p.packageManager + ')' : 'Framework: not detected',
  ...p.changes.map((c) => '\n' + (c.action === 'create' ? 'Create ' : 'Edit ') + c.file + '\n' + c.diff),
  ...(p.install ? ['\nRun: ' + p.install.join(' ')] : []),
  ...p.notes.map((n) => '\nNote: ' + n),
].join('\n');

/**
 * setup command. Returns the exit code. io: { out, err, ask(question) -> Promise<boolean> | null, exec }.
 */
export async function setup(opts, env, io) {
  const json = opts.json !== undefined, dryRun = opts['dry-run'] !== undefined, yes = opts.yes !== undefined;
  const out = (o) => (json ? io.out(JSON.stringify(o)) : null);
  const fail = (message, code) => { if (json) io.out(JSON.stringify({ ok: false, error: message })); else io.err(message); return code; };
  let target, p;
  try {
    target = checkTarget({ key: opts.key ?? env.SHEEPTRACK_KEY, host: opts.host ?? env.SHEEPTRACK_HOST }, { dryRun });
    p = await plan(resolve(opts.dir ?? '.'), { ...target, framework: opts.framework, install: opts['no-install'] === undefined });
  } catch (e) {
    if (!e.usage) return fail(e.message, 1);
    return fail(e.message, 2);
  }
  const summary = { framework: p.framework, packageManager: p.packageManager, status: p.status, changes: p.changes.map(({ file, action, diff }) => ({ file, action, diff })), install: p.install, notes: p.notes, placeholders: p.placeholders };
  if (p.status !== 'ready') {
    out({ ok: p.status === 'already_configured', dryRun, applied: false, ...summary });
    if (!json) io.out(render(p));
    return p.status === 'already_configured' ? 0 : 1;
  }
  if (dryRun) {
    out({ ok: true, dryRun: true, applied: false, ...summary });
    if (!json) io.out(render(p) + '\n\nDry run: nothing was written.');
    return 0;
  }
  if (!json) io.out(render(p));
  let go = yes;
  if (!go && !json && io.ask) go = await io.ask('\nApply these changes? [y/N] ');
  if (!go) {
    out({ ok: false, dryRun: false, applied: false, needsConfirmation: true, ...summary });
    if (!json) io.err(io.ask ? 'Nothing was written.' : 'Nothing was written: run again with --yes to apply (or --dry-run to preview).');
    return 3;
  }
  try {
    const written = await apply(opts.dir ?? '.', p, { exec: io.exec ?? (json ? jsonExec : undefined) });
    out({ ok: true, dryRun: false, applied: true, written, ...summary });
    if (!json) io.out('\nDone: ' + (written.length ? written.join(', ') : 'dependency installed') + '.\nCheck the install: ' + target.host + '/i/v1/doctor?key=' + target.key + '&origin=<your site origin>');
    return 0;
  } catch (e) {
    return fail(e.message, 1);
  }
}

/** Terminal prompt; null when there is no terminal to ask on. */
export const terminalAsk = () => (process.stdin.isTTY && process.stdout.isTTY
  ? async (q) => { const rl = createInterface({ input: process.stdin, output: process.stdout }); try { return /^y(es)?$/i.test((await rl.question(q)).trim()); } finally { rl.close(); } }
  : null);
