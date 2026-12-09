import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { start, type Harness } from './harness.js';

// The dashboard folder sits below a dot folder, as an install under ~/.local or a worktree under .claude does.
const root = mkdtempSync(join(tmpdir(), 'st-spa-'));
const dash = join(root, '.hidden', 'dashboard');
mkdirSync(dash, { recursive: true });
writeFileSync(join(dash, 'index.html'), '<!doctype html><title>spa-fallback-marker</title>');
process.env.DASHBOARD_DIR = dash;

let h: Harness;
before(async () => { h = await start(); });
after(async () => { await h.close(); rmSync(root, { recursive: true, force: true }); });

test('a client-side route gets index.html even when the dashboard folder is below a dot folder', async () => {
  for (const path of ['/', '/login', '/projects/abc/events']) {
    const res = await fetch(h.base + path, { headers: { accept: 'text/html' } });
    assert.equal(res.status, 200, path);
    assert.match(await res.text(), /spa-fallback-marker/, path);
  }
});

test('the API and non-HTML requests are not answered with index.html', async () => {
  assert.equal((await fetch(h.base + '/api/v1/nope', { headers: { accept: 'text/html' } })).status, 404);
  assert.equal((await fetch(h.base + '/login', { headers: { accept: 'application/json' } })).status, 404);
  assert.equal((await fetch(h.base + '/login', { method: 'POST', headers: { accept: 'text/html' } })).status, 404);
});
