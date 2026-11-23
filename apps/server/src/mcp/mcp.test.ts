import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { guideText } from './guide.js';
import { allowedTools, annotationView, cohortView, dashboardView, flagView, issueView, summaryView, TOOLS } from './tools.js';

const READ = TOOLS.filter((t) => !t.write).map((t) => t.name);
/** The column default: read tools minus the opt-in ones (AI summaries cost a model call). */
const DEFAULT_READ = TOOLS.filter((t) => !t.write && !t.optIn).map((t) => t.name);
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

test('resource scopes: a key sees the tools of its areas only, wildcards unchanged', () => {
  const on = { mcpEnabled: true, mcpTools: ALL, mcpWrite: true };
  assert.deepEqual(names(on, ['flags:read']), ['list_flags']);
  assert.deepEqual(names(on, ['flags:read', 'flags:write']), ['list_flags', 'toggle_flag', 'set_flag_rollout']);
  assert.deepEqual(names(on, ['flags:write']), ['toggle_flag', 'set_flag_rollout'], 'write alone lists only the write tools, as read/write do');
  assert.deepEqual(names(on, ['errors:read']), ['list_errors']);
  assert.deepEqual(names(on, ['export', 'sourcemaps']), [], 'no read scope, no tool');
  assert.ok(!names({ ...on, mcpWrite: false }, ['flags:write']).includes('toggle_flag'), 'the project switch still wins');
});

test('the column default (schema + migration) allows exactly the read tools that are not opt-in', () => {
  const schema = readFileSync(new URL('../../prisma/schema.prisma', import.meta.url), 'utf8');
  // The newest migration that sets the default wins: each change of the catalog adds one that redefines it.
  const dir = new URL('../../prisma/migrations/', import.meta.url);
  const migration = readdirSync(dir).filter((d) => /^\d+_/.test(d)).sort().reverse().map((d) => readFileSync(new URL(`${d}/migration.sql`, dir), 'utf8')).find((sql) => /mcp_tools/.test(sql) && /ARRAY\[/.test(sql))!;

  assert.equal(schema.match(/mcpTools .*@default\(\[(.*?)\]\)/)![1], DEFAULT_READ.map((n) => `"${n}"`).join(', '));
  assert.equal(migration.match(/ARRAY\[(.*?)\]/)![1], DEFAULT_READ.map((n) => `'${n}'`).join(', '));
  assert.ok(!DEFAULT_READ.includes('summarize_session'), 'AI summaries stay off until an admin enables them');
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

test('shaping: a session summary carries texts, outcome and segments only', () => {
  const row = {
    sessionId: 's1', projectId: 'p', organizationId: 'o', distinctId: 'jane@example.com', summary: 'Paid', intent: 'Buy', outcome: 'success',
    frictions: [], reproSteps: [], segments: [{ startMs: 0, endMs: 10, tone: 'good', label: 'Checkout' }], model: 'm', costUsd: 0.01, createdAt: new Date(0),
  };
  const v = summaryView(row);
  assert.deepEqual(Object.keys(v).sort(), ['frictions', 'generatedAt', 'intent', 'outcome', 'reproSteps', 'segments', 'summary']);
  assert.ok(!JSON.stringify(v).includes('jane@'));
  const leaky = summaryView({ ...row, summary: 'Paid as jane@example.com', reproSteps: ['Open /u/3f2b8c1e-1d2a-4c3b-9a8b-0123456789ab'], frictions: [{ t: 1, text: 'ip 10.0.0.12' }] });
  for (const leak of ['jane@', '3f2b8c1e', '10.0.0.12']) assert.ok(!JSON.stringify(leaky).includes(leak), `${leak} returned`);
});

test('summarize_session is not advertised as read-only: it can spend budget and store a summary', () => {
  const t = TOOLS.find((x) => x.name === 'summarize_session')!;
  assert.equal(!t.write && !t.sideEffects, false);
});

test('shaping: cohorts lose rules and members, dashboards lose widget queries, annotation text is redacted', () => {
  const at = new Date('2026-11-01T00:00:00Z');
  const c = cohortView({ id: 'c', name: 'Beta', kind: 'dynamic', memberCount: 4, lastComputedAt: at, createdAt: at, definition: { rules: [{ value: 'jane@example.com' }] } } as never);
  assert.deepEqual(Object.keys(c).sort(), ['createdAt', 'id', 'kind', 'lastComputedAt', 'memberCount', 'name']);
  const d = dashboardView({ id: 'd', name: 'Growth', createdAt: at, widgets: [{ id: 'w', title: 'Signups', type: 'trends', params: { filters: { properties: [{ value: 'jane@example.com' }] } }, layout: {} }] });
  assert.deepEqual(d.widgets, [{ id: 'w', title: 'Signups', type: 'trends' }]);
  assert.deepEqual(dashboardView({ id: 'd', name: 'Empty', createdAt: at, widgets: null }).widgets, [], 'a dashboard without widgets');
  assert.ok(!annotationView({ id: 'a', ts: at, text: 'Ask jane@example.com' }).text.includes('jane@example.com'));
});

test('guide: lists the tools of the key and nothing else, habits follow the tools', () => {
  const only = (...n: string[]) => guideText(TOOLS.filter((t) => n.includes(t.name)));
  const g = only('list_flags');
  assert.match(g, /`list_flags`/);
  assert.ok(!g.includes('list_events') && !g.includes('toggle_flag') && !g.includes('A write tool'));
  assert.match(only('list_events', 'toggle_flag'), /Start with `list_events`[\s\S]*A write tool/);
  assert.match(guideText([]), /none: ask an admin/);
});

test('every tool has a resource, a description and a name the dashboard catalog can show', () => {
  assert.equal(new Set(TOOLS.map((t) => t.name)).size, TOOLS.length);
  for (const t of TOOLS) assert.ok(t.resource && t.description.length > 20 && /^[a-z_]+$/.test(t.name), t.name);
});
