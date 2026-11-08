import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { allowedTools, flagView, issueView, TOOLS } from './tools.js';

const READ = TOOLS.filter((t) => !t.write).map((t) => t.name);
const ALL = TOOLS.map((t) => t.name);
const names = (s: Parameters<typeof allowedTools>[0], scopes?: string[]) => allowedTools(s, scopes).map((t) => t.name);

test('gating: disabled serves nothing, the allow-list filters, writes need the switch and the write scope', () => {
  assert.deepEqual(names({ mcpEnabled: false, mcpTools: ALL, mcpWrite: true }, ['read', 'write']), []);
  assert.deepEqual(names({ mcpEnabled: true, mcpTools: ['list_flags', 'query_trends'], mcpWrite: false }, ['read']), ['query_trends', 'list_flags']);
  assert.deepEqual(names({ mcpEnabled: true, mcpTools: ALL, mcpWrite: false }, ['read', 'write']), READ, 'write switch off');
  assert.deepEqual(names({ mcpEnabled: true, mcpTools: ALL, mcpWrite: true }, ['read']), READ, 'read-only key');
  assert.deepEqual(names({ mcpEnabled: true, mcpTools: ALL, mcpWrite: true }, ['read', 'write']), ALL);
  assert.deepEqual(names({ mcpEnabled: true, mcpTools: READ, mcpWrite: true }, ['read', 'write']), READ, 'write tools still need the allow-list');
});

test('the column default (schema + migration) allows exactly the read tools', () => {
  const schema = readFileSync(new URL('../../prisma/schema.prisma', import.meta.url), 'utf8');
  const migration = readFileSync(new URL('../../prisma/migrations/20261108000000_mcp_settings/migration.sql', import.meta.url), 'utf8');
  assert.equal(schema.match(/mcpTools .*@default\(\[(.*?)\]\)/)![1], READ.map((n) => `"${n}"`).join(', '));
  assert.equal(migration.match(/ARRAY\[(.*?)\]/)![1], READ.map((n) => `'${n}'`).join(', '));
});

test('shaping: flags lose targeting rules and payloads, issues keep counts only', () => {
  const flag = {
    id: 'f1', key: 'beta', name: 'Beta', environment: 'dev', active: true, effectiveActive: true, rolloutPercent: 50, updatedAt: new Date(0),
    filters: [{ conditions: [{ property: 'email', operator: 'in', value: ['alice@example.com'] }] }], payloads: { on: { secret: 'x' } },
    variants: [{ key: 'control', weight: 50, payload: 'p' }, { key: 'test', weight: 50 }], updatedBy: 'user-1',
  };
  const v = flagView(flag);
  assert.deepEqual(Object.keys(v).sort(), ['active', 'effectiveActive', 'environment', 'id', 'key', 'name', 'rolloutPercent', 'updatedAt', 'variants']);
  assert.deepEqual(v.variants, [{ key: 'control', weight: 50 }, { key: 'test', weight: 50 }]);
  assert.ok(!JSON.stringify(v).includes('alice@'));

  const issue = { id: 'i1', title: 'TypeError', status: 'open', count: 12n, firstSeen: new Date(0), lastSeen: new Date(0), lastVersion: '1.2', versions: ['1.2'], projectId: 'p', organizationId: 'o', fingerprint: 'fp' };
  const i = issueView(issue);
  assert.equal(i.count, 12);
  assert.deepEqual(Object.keys(i).sort(), ['count', 'firstSeen', 'id', 'lastSeen', 'lastVersion', 'status', 'title']);
});
