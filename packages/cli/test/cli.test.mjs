import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collect, parseArgs } from '../bin/sheeptrack.mjs';

test('parseArgs handles "--k v" and "--k=v"', () => {
  assert.deepEqual(parseArgs(['sourcemaps', 'upload', '--release', '1.0', '--dir=dist']), { positional: ['sourcemaps', 'upload'], opts: { release: '1.0', dir: 'dist' } });
  assert.throws(() => parseArgs(['--release']), /Missing value/);
});

test('collect finds nested *.map with portable relative names', async () => {
  const d = await mkdtemp(join(tmpdir(), 'st-cli-'));
  await mkdir(join(d, 'assets'));
  await writeFile(join(d, 'assets', 'app.js.map'), '{}');
  await writeFile(join(d, 'assets', 'app.js'), '');
  assert.deepEqual((await collect({ dir: d })).map((f) => f.name), ['assets/app.js.map']);
});

test('runs through a node_modules/.bin style symlink', async () => {
  const d = await mkdtemp(join(tmpdir(), 'st-cli-'));
  const link = join(d, 'sheeptrack');
  await symlink(fileURLToPath(new URL('../bin/sheeptrack.mjs', import.meta.url)), link);
  const r = spawnSync(process.execPath, [link, 'oops'], { encoding: 'utf8' });
  assert.equal(r.status, 2); // main() ran, instead of a silent exit 0
  assert.match(r.stderr, /Usage:/);
});
