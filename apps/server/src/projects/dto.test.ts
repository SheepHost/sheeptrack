import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validationErrors } from '../analytics/analytics.service.js';
import { CreateApiKeyDto, CreateProjectDto, ProjectRoleDto, RotatePublicKeyDto, UpdateProjectDto } from './dto.js';

/** Properties that fail validation, sorted ('' = valid). */
const bad = async (cls: new () => object, plain: unknown) => (await validationErrors(cls, plain)).map((e) => e.split(':')[0]).sort();
const ok = async (cls: new () => object, plain: unknown, why = JSON.stringify(plain)) => assert.deepEqual(await validationErrors(cls, plain), [], why);

test('CreateProjectDto: a name is required, 1 to 100 characters', async () => {
  assert.deepEqual(await bad(CreateProjectDto, {}), ['name']);
  assert.deepEqual(await bad(CreateProjectDto, { name: '' }), ['name']);
  assert.deepEqual(await bad(CreateProjectDto, { name: 'x'.repeat(101) }), ['name']);
  assert.deepEqual(await bad(CreateProjectDto, { name: 42 }), ['name']);
  await ok(CreateProjectDto, { name: 'x' });
  await ok(CreateProjectDto, { name: 'x'.repeat(100) });
  assert.deepEqual(await bad(CreateProjectDto, { name: 'a', surprise: 1 }), ['surprise'], 'unknown fields are refused, not stored');
});

test('allowedOrigins: scheme + host (+ port), wildcard subdomain, or *; nothing with a path, a space or another scheme', async () => {
  for (const o of ['https://www.example.com', 'http://localhost:3000', 'https://*.example.com', '*', 'HTTPS://EXAMPLE.COM', 'https://a-b.c.example.com:8443']) await ok(UpdateProjectDto, { allowedOrigins: [o] }, o);
  for (const o of ['example.com', 'https://example.com/', 'https://example.com/path', 'ftp://example.com', 'https://', 'https://exa mple.com', 'https://*', 'https://*.', 'javascript:alert(1)', '', 'https://example.com:abc', 'https://x.com?q=1']) {
    assert.deepEqual(await bad(UpdateProjectDto, { allowedOrigins: [o] }), ['allowedOrigins'], JSON.stringify(o));
  }
  await ok(UpdateProjectDto, { allowedOrigins: [] });
  await ok(UpdateProjectDto, { allowedOrigins: Array(100).fill('https://a.example') }, '100 origins');
  assert.deepEqual(await bad(UpdateProjectDto, { allowedOrigins: Array(101).fill('https://a.example') }), ['allowedOrigins'], '101 origins');
  assert.deepEqual(await bad(UpdateProjectDto, { allowedOrigins: 'https://a.example' }), ['allowedOrigins'], 'a list is required');
});

test('allowedAppIds: 1 to 200 characters each, at most 100', async () => {
  await ok(UpdateProjectDto, { allowedAppIds: ['fr.sheep.app', 'x'.repeat(200)] });
  for (const bad_ of [[''], ['x'.repeat(201)], [1], Array(101).fill('a')]) assert.deepEqual(await bad(UpdateProjectDto, { allowedAppIds: bad_ }), ['allowedAppIds']);
});

test('timezone, environment and the sampling rates', async () => {
  await ok(UpdateProjectDto, { timezone: 'Europe/Paris', environmentDefault: 'dev', eventSampleRate: 0, sessionSampleRate: 0.5, replaySampleRate: 1 });
  assert.deepEqual(await bad(UpdateProjectDto, { timezone: 'Mars/Phobos' }), ['timezone']);
  assert.deepEqual(await bad(UpdateProjectDto, { environmentDefault: 'staging' }), ['environmentDefault']);
  for (const k of ['eventSampleRate', 'sessionSampleRate', 'replaySampleRate']) {
    for (const v of [-0.01, 1.01, '0.5', NaN, Infinity, null]) assert.deepEqual(await bad(UpdateProjectDto, { [k]: v }), [k], `${k}=${String(v)}`);
  }
});

test('retention days (events 1..3650, replay 1..90), replay quota (>= 0, or null for none) and settings (an object)', async () => {
  await ok(UpdateProjectDto, { retentionEventsDays: 1, retentionReplayDays: 90, replayQuotaMonth: 0 });
  await ok(UpdateProjectDto, { retentionEventsDays: 3650, retentionReplayDays: 1 });
  assert.deepEqual(await bad(UpdateProjectDto, { retentionReplayDays: 91 }), ['retentionReplayDays'], 'beyond 90 days is the extended_replay module');
  await ok(UpdateProjectDto, { replayQuotaMonth: null }, 'null removes the quota');
  await ok(UpdateProjectDto, { replayQuotaMonth: 100000 });
  for (const k of ['retentionEventsDays', 'retentionReplayDays']) {
    for (const v of [0, -1, k === 'retentionEventsDays' ? 3651 : 91, 1.5, '30', null]) assert.deepEqual(await bad(UpdateProjectDto, { [k]: v }), [k], `${k}=${String(v)}`);
  }
  for (const v of [-1, 1.5, '5']) assert.deepEqual(await bad(UpdateProjectDto, { replayQuotaMonth: v }), ['replayQuotaMonth'], `replayQuotaMonth=${String(v)}`);
  await ok(UpdateProjectDto, { settings: { replay: { enabled: false } } });
  for (const v of ['x', 1, [], null]) assert.deepEqual(await bad(UpdateProjectDto, { settings: v }), ['settings'], `settings=${JSON.stringify(v)}`);
  await ok(UpdateProjectDto, {}, 'an update may carry nothing');
  await ok(UpdateProjectDto, { name: 'renamed' });
  assert.deepEqual(await bad(UpdateProjectDto, { name: '' }), ['name']);
});

test('RotatePublicKeyDto, CreateApiKeyDto and ProjectRoleDto', async () => {
  for (const d of [0, 7, 30]) await ok(RotatePublicKeyDto, { overlapDays: d });
  await ok(RotatePublicKeyDto, {});
  for (const d of [-1, 31, 1.5, '7']) assert.deepEqual(await bad(RotatePublicKeyDto, { overlapDays: d }), ['overlapDays'], String(d));
  await ok(CreateApiKeyDto, { name: 'ci', scopes: ['read'] });
  await ok(CreateApiKeyDto, { name: 'ci', scopes: ['analytics:read', 'flags:write', 'export', 'sourcemaps'] });
  assert.deepEqual(await bad(CreateApiKeyDto, { name: 'ci', scopes: [] }), ['scopes'], 'at least one scope');
  assert.deepEqual(await bad(CreateApiKeyDto, { name: 'ci', scopes: ['read', 'read'] }), ['scopes'], 'no duplicates');
  assert.deepEqual(await bad(CreateApiKeyDto, { name: 'ci', scopes: ['admin'] }), ['scopes']);
  assert.deepEqual(await bad(CreateApiKeyDto, { name: '', scopes: ['read'] }), ['name']);
  assert.deepEqual(await bad(CreateApiKeyDto, { scopes: ['read'] }), ['name']);
  await ok(ProjectRoleDto, { role: 'viewer' });
  await ok(ProjectRoleDto, { role: 'admin' });
  assert.deepEqual(await bad(ProjectRoleDto, { role: 'owner' }), ['role'], 'owner cannot be a project override');
  assert.deepEqual(await bad(ProjectRoleDto, {}), ['role']);
});

test('settings: the replay mask selectors must be valid lists (hiding is a privacy setting: a typo must not pass silently)', async () => {
  const mask = (m: unknown) => ({ settings: { replay: { mask: m } } });
  for (const s of ['.card', '#a > .b, [data-x="1,2"]', ':is(.a, .b):not(.c)', '.sm\\:hidden', "[title='it)s']", '.a::before', '', '  ']) for (const k of ['block_selector', 'text_selector']) await ok(UpdateProjectDto, mask({ [k]: s }), `${k} ${s}`);
  for (const s of ['.a[', '.a, , .b', '.a,', ',', '.a)', '.a:is(.b', '[x="1]', '.a{display:none}', 5, ['.a']]) for (const k of ['block_selector', 'text_selector']) assert.deepEqual(await bad(UpdateProjectDto, mask({ [k]: s })), ['settings'], `${k} ${s}`);
  for (const settings of [{}, { replay: null }, { replay: { enabled: false } }, { replay: { mask: { all_inputs: false, block_selector: null } } }]) await ok(UpdateProjectDto, { settings });
  assert.match((await validationErrors(UpdateProjectDto, mask({ block_selector: '.a[' })))[0], /settings\.replay\.mask\.block_selector must be a valid CSS selector/);
});
