import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { DASHBOARD_ROUTES, dashboardShell, isDashboardRoute, noindexHost } from './dashboard-shell.js';

test('DASHBOARD_ROUTES has the first segment of every route of the dashboard, and nothing else', () => {
  const source = readFileSync(fileURLToPath(new URL('../../dashboard/src/app/app.routes.ts', import.meta.url)), 'utf8');
  const paths = [...source.matchAll(/^.*\bpath: '([^']*)'/gm)].filter((m) => !m[0].includes('isDevMode()')).map((m) => m[1].split('/')[0]);
  assert.ok(paths.length > 20, 'the routes were found in the file');
  assert.deepEqual([...DASHBOARD_ROUTES].sort(), [...new Set(paths)].filter((p) => p && p !== '**').sort());
});

test('isDashboardRoute: first segment only, decoded, with its case', () => {
  for (const path of ['/', '/login', '/login/', '/login/reset-password', '/projects/abc/events', '/%6Cogin', '/login;x=1', '/share/tok.en']) assert.equal(isDashboardRoute(path), true, path);
  for (const path of ['', '//', '//login', '/Login', '/loginx', '/blog/tonte-2026', '/dev/kit', '/%', '/%E0%A4%A/x', '/robots.txt', '/chunk-old.js', '/__proto__', '/constructor']) assert.equal(isDashboardRoute(path), false, path);
});

test('the dashboard page: noindex everywhere, 404 for an address that is no route, the page is sent in both cases', async () => {
  const root = mkdtempSync(join(tmpdir(), 'st-shell-'));
  const dir = join(root, '.hidden', 'dash');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'index.html'), 'shell');
  writeFileSync(join(dir, 'main.js'), 'js');
  const app = express();
  app.use(noindexHost('Player.Example'));
  app.use(dashboardShell(dir));
  app.use((_req, res) => { res.status(418).send('server'); });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const { port } = server.address() as AddressInfo;
  const get = (path: string, { method = 'GET', ...headers }: Record<string, string> = {}) =>
    new Promise<{ status?: number; robots?: string | string[]; body: string }>((resolve, reject) => {
      request({ host: '127.0.0.1', port, path, method, headers: { accept: '*/*', ...headers }, agent: false }, (res) => {
        let body = '';
        res.on('data', (c: Buffer) => { body += c.toString(); });
        res.on('end', () => resolve({ status: res.statusCode, robots: res.headers['x-robots-tag'], body }));
      }).on('error', reject).end();
    });
  try {
    for (const path of ['/', '/login', '/login?create=1', '/signup', '/projects/abc/events', '/index.html']) assert.deepEqual(await get(path), { status: 200, robots: 'noindex', body: 'shell' }, path);
    for (const path of ['/blog/tonte-2026', '/robots.txt', '/chunk-old.js', '/%E0%A4%A', '//evil.example/']) assert.deepEqual(await get(path), { status: 404, robots: 'noindex', body: 'shell' }, path);
    assert.deepEqual(await get('/login', { method: 'HEAD' }), { status: 200, robots: 'noindex', body: '' });
    assert.deepEqual(await get('/blog/x', { method: 'HEAD' }), { status: 404, robots: 'noindex', body: '' });
    // A byte range must not turn the 404 into a 206 or a 416.
    for (const range of ['bytes=0-1', 'bytes=9999-']) {
      assert.deepEqual(await get('/blog/x', { range }), { status: 404, robots: 'noindex', body: 'shell' }, range);
      assert.deepEqual(await get('/login', { range }), { status: 200, robots: 'noindex', body: 'shell' }, range);
    }
    assert.deepEqual(await get('/main.js'), { status: 200, robots: undefined, body: 'js' });
    for (const [path, headers] of [['/api/v1/x', {}], ['/mcp', {}], ['/i/v1/x', {}], ['/llms.txt', {}], ['/healthz', {}], ['/login', { method: 'POST' }], ['/login', { accept: 'application/json' }]] as const) {
      assert.deepEqual(await get(path, headers), { status: 418, robots: undefined, body: 'server' }, path);
    }
    // The player's host: every answer, files and server paths included, whatever the case or the port.
    for (const host of ['player.example', 'PLAYER.example:8443', 'player.example.', 'player.example.:8443']) for (const path of ['/main.js', '/login', '/llms.txt']) assert.equal((await get(path, { host })).robots, 'noindex', host + path);
    assert.equal((await get('/main.js', { host: 'player.example.evil' })).robots, undefined);
  } finally {
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
});
