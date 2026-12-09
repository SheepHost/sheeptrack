#!/usr/bin/env node
// Logic of the "Upload source maps" GitHub Action: reads the INPUT_* variables set by action.yml, works out the release and the files,
// then calls @sheeptrack/cli. No dependency (Node 20+). Inputs reach the CLI as arguments, never through a shell.
import { spawn } from 'node:child_process';
import { appendFileSync, realpathSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// Same rule as the server (apps/server/src/sourcemaps/sourcemaps.lib.ts).
const SAFE_RELEASE = /^[A-Za-z0-9_.+@-]{1,100}$/;
const GLOB_CHARS = /[*?{]/;

/** A usage error: reported as a workflow error, no stack. */
const fail = (message) => Object.assign(new Error(message), { usage: true });

/** Release to upload under: the input when given, else the tag name on a tag build, else the commit SHA. */
export function resolveRelease(env) {
  const given = (env.INPUT_RELEASE ?? '').trim();
  const release = given || (env.GITHUB_REF_TYPE === 'tag' ? (env.GITHUB_REF_NAME ?? '').trim() : (env.GITHUB_SHA ?? '').trim());
  if (!release) throw fail('No release: set the "release" input (neither a tag nor a commit SHA is available here).');
  if (!SAFE_RELEASE.test(release)) {
    throw fail(`Release "${release.slice(0, 120)}" is not accepted by SheepTrack (1 to 100 characters of A-Z a-z 0-9 _ . + @ -). Set the "release" input to the value your SDK sends.`);
  }
  return release;
}

/** The "path" input: one entry per line (blank lines and surrounding spaces ignored). Default: dist. */
export function parsePaths(input) {
  const list = String(input ?? '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  return list.length ? list : ['dist'];
}

/** Glob to RegExp over "/"-separated relative paths: "**" any depth, "*" within a folder, "?" one character, "{a,b}" alternatives. */
export function globToRegExp(glob) {
  let re = '';
  let depth = 0;
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      if (glob[i + 2] === '/') { re += '(?:.*/)?'; i += 2; } else { re += '.*'; i += 1; }
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else if (c === '{') { re += '(?:'; depth++; }
    else if (c === '}' && depth > 0) { re += ')'; depth--; }
    else if (c === ',' && depth > 0) re += '|';
    else re += c.replace(/[.+^$()|[\]\\{}]/g, '\\$&');
  }
  if (depth > 0) throw fail(`Unbalanced "{" in the path pattern: ${glob}`);
  // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- the glob is the workflow author's own "path" input (not attacker data) and every regex metacharacter in it is escaped above.
  return new RegExp(`^${re}$`);
}

/** Files under `root` (relative "/"-separated paths); node_modules and .git are skipped, links are not followed. */
async function listFiles(root) {
  const out = [];
  async function scan(dir) {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === '.git') continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) await scan(p);
      else if (e.isFile()) out.push(relative(root, p).split(sep).join('/'));
    }
  }
  await scan(root);
  return out.sort();
}

/**
 * Turns the path entries into CLI arguments. A folder becomes --dir, a file --file. A pattern is expanded here: the *.map files it
 * matches are copied to a staging folder under their path relative to the pattern's fixed prefix (the server picks a map by that path),
 * and that folder becomes --dir; a matching mapping*.txt becomes --file. Returns { args, stage, count }.
 */
export async function buildFileArgs(entries, cwd) {
  const args = [];
  let stage;
  let count = 0;
  for (const [i, entry] of entries.entries()) {
    if (!GLOB_CHARS.test(entry)) {
      const p = resolve(cwd, entry);
      let st;
      try { st = await stat(p); } catch { throw fail(`Path not found: ${entry}`); }
      args.push(st.isDirectory() ? '--dir' : '--file', p);
      count++;
      continue;
    }
    const parts = entry.split('/');
    const at = parts.findIndex((s) => GLOB_CHARS.test(s));
    const prefix = parts.slice(0, at).join('/');
    const base = resolve(cwd, prefix || '.');
    const re = globToRegExp(parts.slice(at).join('/'));
    let files;
    try { files = await listFiles(base); } catch { throw fail(`Folder not found for pattern: ${entry}`); }
    const hits = files.filter((f) => re.test(f));
    const maps = hits.filter((f) => f.endsWith('.map'));
    const mappings = hits.filter((f) => /^mapping.*\.txt$/.test(basename(f)));
    if (!maps.length && !mappings.length) throw fail(`No *.map or mapping*.txt file matches: ${entry}`);
    if (maps.length) {
      stage ??= await mkdtemp(join(tmpdir(), 'sheeptrack-maps-'));
      const dir = join(stage, String(i));
      for (const f of maps) {
        await mkdir(dirname(join(dir, f)), { recursive: true });
        await copyFile(join(base, f), join(dir, f));
      }
      args.push('--dir', dir);
    }
    for (const f of mappings) args.push('--file', join(base, f));
    count += maps.length + mappings.length;
  }
  return { args, stage, count };
}

/** Runs a command without a shell; resolves to its exit code. */
const spawnCode = (cmd, argv, env) => new Promise((done) => {
  const child = spawn(cmd, argv, { stdio: 'inherit', env });
  child.on('error', (e) => { console.error(`Could not start ${cmd}: ${e.message}`); done(1); });
  child.on('close', (code) => done(code ?? 1));
});

/**
 * Runs the action. `cli` is [command, ...leading args] and defaults to npx on @sheeptrack/cli (tests point it at the local CLI).
 * Returns the exit code (0 ok, 1 upload failed, 2 bad input).
 */
export async function run(env = process.env, { cli, cwd = process.cwd() } = {}) {
  let stage;
  try {
    const host = (env.INPUT_HOST ?? '').trim();
    const key = (env.INPUT_API_KEY ?? '').trim();
    if (!host) throw fail('The "host" input is required (your SheepTrack server URL, https).');
    if (!key) throw fail('The "api-key" input is empty. Store a private key with the "Upload source maps" scope in a repository secret and pass it here (secrets are not available to pull requests from forks).');
    if (/\s/.test(key)) throw fail('The "api-key" input contains whitespace: check the secret.');
    console.log(`::add-mask::${key}`);
    const release = resolveRelease(env);
    const built = await buildFileArgs(parsePaths(env.INPUT_PATH), cwd);
    stage = built.stage;
    const version = (env.INPUT_CLI_VERSION ?? '').trim() || 'latest';
    if (!/^[A-Za-z0-9._-]+$/.test(version)) throw fail(`Invalid "cli-version": ${version.slice(0, 40)}`);
    const [cmd, ...lead] = cli ?? ['npx', '--yes', `@sheeptrack/cli@${version}`];
    console.log(`Uploading source maps for release ${release}`);
    // The key goes through the environment, not the arguments (an argument shows up in the process list).
    const childEnv = { ...process.env, ...env, SHEEPTRACK_URL: host, SHEEPTRACK_API_KEY: key };
    for (const k of Object.keys(childEnv)) if (k.startsWith('INPUT_')) delete childEnv[k];
    const code = await spawnCode(cmd, [...lead, 'sourcemaps', 'upload', '--release', release, ...built.args], childEnv);
    if (code === 0 && env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `release=${release}\n`);
    return code;
  } catch (e) {
    if (!e.usage) throw e;
    console.log(`::error::${e.message.replace(/[\r\n]+/g, ' ')}`);
    console.error(e.message);
    return 2;
  } finally {
    if (stage) await rm(stage, { recursive: true, force: true });
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  run().then((code) => { process.exitCode = code; }, (e) => { console.error(e.message); process.exitCode = 1; });
}
