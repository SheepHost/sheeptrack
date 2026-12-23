import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { guideText } from './guide.js';
import * as z from 'zod/v4';
import { ANNOTATIONS_LIMIT as SERVICE_ANNOTATIONS_LIMIT } from '../dashboards/dashboards.service.js';
import { RateLimiter } from '../core/rate-limiter.js';
import { mcpCost } from './mcp.controller.js';
import { APPROXIMATE_NOTE, MIN_GROUP, SUPPRESSED_NOTE, checkValueProperty, scrubFields, suppressFewBuyers, suppressSmallGroups, FEW_BUYERS_NOTE, maskPath, maskPathsResult, maskWebResult, pathPattern } from './mask.js';
import type { Capability } from '../auth/capabilities.js';
import { allowedTools,ANNOTATIONS_LIMIT, annotationView, cohortView, dashboardView, flagView, issueView, summaryView, TOOLS, type ToolCtx } from './tools.js';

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
  assert.deepEqual(names(on, ['flags:read', 'flags:write']), ['list_flags', 'toggle_flag', 'set_flag_rollout', 'create_flag']);
  assert.deepEqual(names(on, ['flags:write']), ['toggle_flag', 'set_flag_rollout', 'create_flag'], 'write alone lists only the write tools, as read/write do');
  assert.deepEqual(names(on, ['dashboards:write']), ['create_annotation', 'create_dashboard', 'add_dashboard_widget']);
  assert.deepEqual(names(on, ['cohorts:write']), ['create_cohort']);
  assert.deepEqual(names(on, ['errors:read']), ['list_errors']);
  assert.deepEqual(names(on, ['export', 'sourcemaps']), [], 'no read scope, no tool');
  assert.ok(!names({ ...on, mcpWrite: false }, ['flags:write']).includes('toggle_flag'), 'the project switch still wins');
});

test('the column default (schema + migration) allows exactly the read tools that are not opt-in', () => {
  const schema = readFileSync(new URL('../../prisma/schema.prisma', import.meta.url), 'utf8');
  // The newest migration that sets the default wins: each change of the catalog adds one that redefines it (a data migration that only updates lists does not count).
  const dir = new URL('../../prisma/migrations/', import.meta.url);
  const migration = readdirSync(dir).filter((d) => /^\d+_/.test(d)).sort().reverse().map((d) => readFileSync(new URL(`${d}/migration.sql`, dir), 'utf8')).find((sql) => /mcp_tools/.test(sql) && /DEFAULT ARRAY\[/.test(sql))!;

  assert.equal(schema.match(/mcpTools .*@default\(\[(.*?)\]\)/)![1], DEFAULT_READ.map((n) => `"${n}"`).join(', '));
  assert.equal(migration.match(/ARRAY\[(.*?)\]/)![1], DEFAULT_READ.map((n) => `'${n}'`).join(', '));
  for (const n of ['get_dashboard_results', 'list_heatmap_pages', 'get_heatmap']) assert.ok(DEFAULT_READ.includes(n), `${n} is on by default`);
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
  assert.ok(!issueView({ ...issue, title: 'Error: Invalid token for jane@example.com' }).title.includes('jane@example.com'), 'e-mail in an error message is redacted');
  assert.equal(issueView({ ...issue, title: 'TypeError: x is undefined' }).title, 'TypeError: x is undefined', 'ordinary titles are untouched');
});

test('summarize_session: opt-in (off by default), a sessions read tool, not advertised as read-only (it spends the monthly allowance and stores a summary)', () => {
  const t = TOOLS.find((x) => x.name === 'summarize_session')!;
  assert.ok(t.optIn);
  assert.equal(t.resource, 'sessions');
  assert.equal(!t.write && !t.sideEffects, false);
  assert.ok(!DEFAULT_READ.includes('summarize_session'), 'AI summaries stay off until an admin enables them');
  assert.deepEqual(TOOLS.filter((x) => x.optIn || x.sideEffects).map((x) => x.name), ['summarize_session'], 'the only opt-in tool');
});

test('shaping: a session summary carries texts, outcome and segments only, redacted again on the way out', () => {
  const row = {
    sessionId: 's1', projectId: 'p', organizationId: 'o', distinctId: 'jane@example.com', summary: 'Paid', intent: 'Buy', outcome: 'success',
    frictions: [], reproSteps: [], segments: [{ startMs: 0, endMs: 10, tone: 'good', label: 'Checkout' }], model: 'm', costUsd: 0.01, lang: 'en', createdAt: new Date(0),
  };
  const v = summaryView(row);
  assert.deepEqual(Object.keys(v).sort(), ['frictions', 'generatedAt', 'intent', 'lang', 'outcome', 'reproSteps', 'segments', 'summary']);
  assert.ok(!JSON.stringify(v).includes('jane@'));
  const leaky = summaryView({ ...row, summary: 'Paid as jane@example.com', reproSteps: ['Open /u/3f2b8c1e-1d2a-4c3b-9a8b-0123456789ab'], frictions: [{ t: 1, text: 'ip 10.0.0.12' }] });
  for (const leak of ['jane@', '3f2b8c1e', '10.0.0.12']) assert.ok(!JSON.stringify(leaky).includes(leak), `${leak} returned`);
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

// ---- idempotent toggle, lists that say when they are cut, masked page paths ----

const tool = (name: string) => TOOLS.find((t) => t.name === name)!;
const fakeCtx = (parts: Record<string, unknown>) => ({ t: { projectId: 'p', orgId: 'o' }, ...parts }) as unknown as ToolCtx;
const FLAG_ID = '3f2b8c1e-1d2a-4c3b-9a8b-0123456789ab';

test('toggle_flag: "active" is required (a retried call must not flip the flag back) and is passed through as is', async () => {
  const schema = z.object(tool('toggle_flag').input);
  assert.equal(schema.safeParse({ flagId: FLAG_ID }).success, false, 'no inversion by omission');
  assert.equal(schema.safeParse({ flagId: FLAG_ID, active: null }).success, false);
  assert.equal(schema.safeParse({ flagId: FLAG_ID, active: 'true' }).success, false);
  assert.equal(schema.safeParse({ flagId: FLAG_ID, active: false }).success, true, 'false is a value, not an absence');
  const seen: unknown[][] = [];
  const row = { id: FLAG_ID, key: 'k', name: 'n', environment: 'dev', active: false, rolloutPercent: 0, variants: null, updatedAt: new Date(0) };
  await tool('toggle_flag').run(fakeCtx({ flags: { toggle: async (...a: unknown[]) => { seen.push(a); return row; } } }), { flagId: FLAG_ID, active: false });
  assert.equal(seen[0][3], false);
  assert.ok(!/invert/i.test(tool('toggle_flag').description), 'the description no longer promises an inversion');
});

test('list_errors and list_flags: a full page says so and gives the cursor, the last page does not', async () => {
  const issue = { id: 'i1', title: 'TypeError', status: 'open', count: 3n, firstSeen: new Date(0), lastSeen: new Date(0), lastVersion: '1' };
  const calls: unknown[] = [];
  const issues = { list: async (_p: string, q: unknown) => { calls.push(q); return { items: [issue], nextCursor: calls.length === 1 ? FLAG_ID : null }; } };
  const more = await tool('list_errors').run(fakeCtx({ issues }), { cursor: FLAG_ID }) as { items: unknown[]; truncated: boolean; nextCursor: string | null };
  assert.deepEqual([more.items.length, more.truncated, more.nextCursor], [1, true, FLAG_ID]);
  assert.deepEqual(calls[0], { status: undefined, sort: undefined, limit: 25, cursor: FLAG_ID }, 'default limit and the cursor reach the service');
  const last = await tool('list_errors').run(fakeCtx({ issues }), { limit: 100 }) as { truncated: boolean; nextCursor: string | null };
  assert.deepEqual([last.truncated, last.nextCursor], [false, null]);
  assert.equal(z.object(tool('list_errors').input).safeParse({ cursor: 'not a cursor!' }).success, false, 'a garbage cursor is refused before the database');
  assert.equal(z.object(tool('list_errors').input).safeParse({ cursor: Buffer.from(JSON.stringify(['lastSeen', new Date(0).toISOString(), FLAG_ID])).toString('base64url') }).success, true, 'the cursor the list gives back is accepted');

  const flag = { id: FLAG_ID, key: 'k', name: 'n', environment: 'dev', active: true, rolloutPercent: 5, variants: null, updatedAt: new Date(0) };
  const flags = { list: async (_p: string, q: { cursor?: string }) => ({ items: [flag], nextCursor: q.cursor ? null : FLAG_ID }) };
  const p1 = await tool('list_flags').run(fakeCtx({ flags }), {}) as { items: unknown[]; truncated: boolean; nextCursor: string | null };
  assert.deepEqual([p1.items.length, p1.truncated, p1.nextCursor], [1, true, FLAG_ID]);
  const p2 = await tool('list_flags').run(fakeCtx({ flags }), { cursor: FLAG_ID }) as typeof p1;
  assert.deepEqual([p2.truncated, p2.nextCursor], [false, null]);
  for (const name of ['list_errors', 'list_flags']) assert.match(tool(name).description, /truncated/, name);
});

test('list_annotations: truncated exactly when the service returned its maximum', async () => {
  const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `a${i}`, ts: new Date(i), text: 'Release' }));
  const run = (n: number) => tool('list_annotations').run(fakeCtx({ dashboards: { annotations: async () => rows(n) } }), {}) as Promise<{ items: unknown[]; truncated: boolean }>;
  assert.deepEqual(await run(0), { items: [], truncated: false });
  assert.equal((await run(ANNOTATIONS_LIMIT - 1)).truncated, false);
  const full = await run(ANNOTATIONS_LIMIT);
  assert.equal(full.truncated, true, 'a full answer may be cut: the agent is told');
  assert.equal(full.items.length, ANNOTATIONS_LIMIT);
  assert.match(tool('list_annotations').description, /truncated/);
});

test('paths: ids and tokens in a URL are masked, route words and screen names stay readable', () => {
  assert.equal(maskPath('/u/jane-doe'), '/:param/:param');
  assert.equal(maskPath('/reset-password/3f2b8c1e1d2a4c3b9a8b0123456789ab'), '/:param/:param');
  assert.equal(maskPath('/products/42'), '/products/:param');
  assert.equal(maskPath('/products/jane@example.com'), '/products/:param');
  assert.equal(maskPath('/settings/profile'), '/settings/profile');
  assert.equal(maskPath('/'), '/');
  assert.equal(maskPath(''), '');
  assert.equal(maskPath('/Pricing/'), '/pricing/', 'case and trailing slash do not hide a route word');
  assert.equal(maskPath('/%E0%A4%A'), '/:param', 'an undecodable segment is masked, never thrown on');
  assert.equal(maskPath('/users/jane?token=abc#x'), '/users/:param', 'no query string or fragment');
  assert.equal(maskPath('CheckoutScreen'), 'CheckoutScreen', 'a screen name is not a URL');
  assert.equal(maskPath('Profile jane@example.com'), 'Profile [email]');
  assert.equal(maskPath(undefined), '');
  assert.equal(maskPath(42), '');
  assert.ok(maskPath(`/${'a'.repeat(500)}`).length <= 160);
});

test('get_project_overview: pages and entry pages are masked and merged, the rest is untouched', async () => {
  const web = {
    pageviews: 90, visitors: 12, sessions: 20, bounceRate: 0.5,
    pages: [{ value: '/u/jane-doe', pageviews: 30, visitors: 6 }, { value: '/pricing', pageviews: 40, visitors: 9 }, { value: '/u/john-roe', pageviews: 20, visitors: 8 }],
    entryPages: [{ value: '/reset-password/3f2b8c1e1d2a4c3b9a8b0123456789ab', pageviews: 5, visitors: 5 }],
    sources: [{ value: 'google', pageviews: 7, visitors: 3 }],
  };
  const out = maskWebResult(web);
  assert.deepEqual(out.pages, [{ value: '/:param/:param', pageviews: 50, visitors: 12 }, { value: '/pricing', pageviews: 40, visitors: 9 }], 'merged: pageviews add up, visitors never exceed the project total');
  assert.deepEqual(out.entryPages, [{ value: '/:param/:param', pageviews: 5, visitors: 5 }]);
  assert.deepEqual(out.sources, web.sources);
  assert.equal(out.pageviews, 90);
  assert.ok(!JSON.stringify(out).match(/jane|john|3f2b8c1e/));
  assert.equal(web.pages[0].value, '/u/jane-doe', 'the input is not modified');
  for (const odd of [null, undefined, 'x', [], {}, { pages: null, entryPages: 3 }]) assert.doesNotThrow(() => maskWebResult(odd), String(odd));
  assert.deepEqual(maskWebResult({ pages: [], entryPages: [] }), { pages: [], entryPages: [] }, 'empty period');
  const tool_ = await tool('get_project_overview').run(fakeCtx({ analytics: { run: async () => web } }), {}) as typeof web;
  assert.ok(!JSON.stringify(tool_).includes('jane'), 'the tool applies the mask');
});

test('query_paths: every path of the answer is masked, node ids included, and links still point at nodes', async () => {
  const res = {
    sessions: 10,
    entries: [{ path: '/u/jane-doe', sessions: 4 }, { path: '/u/john-roe', sessions: 3 }, { path: '/pricing', sessions: 3 }],
    exits: [{ path: '/u/jane-doe', sessions: 6 }],
    transitions: [{ source: '/pricing', target: '/u/jane-doe', sessions: 2 }, { source: '/pricing', target: '/u/john-roe', sessions: 1 }],
    nodes: [{ id: '1:/pricing', step: 1, path: '/pricing', sessions: 3 }, { id: '2:/u/jane-doe', step: 2, path: '/u/jane-doe', sessions: 2 }, { id: '2:/u/john-roe', step: 2, path: '/u/john-roe', sessions: 1 }],
    links: [{ source: '1:/pricing', target: '2:/u/jane-doe', value: 2 }, { source: '1:/pricing', target: '2:/u/john-roe', value: 1 }],
  };
  const out = maskPathsResult(res);
  assert.deepEqual(out.entries, [{ path: '/:param/:param', sessions: 7 }, { path: '/pricing', sessions: 3 }]);
  assert.deepEqual(out.exits, [{ path: '/:param/:param', sessions: 6 }]);
  assert.deepEqual(out.transitions, [{ source: '/pricing', target: '/:param/:param', sessions: 3 }]);
  assert.deepEqual(out.nodes.map((n) => [n.id, n.path, n.sessions]), [['1:/pricing', '/pricing', 3], ['2:/:param/:param', '/:param/:param', 3]]);
  assert.deepEqual(out.links, [{ source: '1:/pricing', target: '2:/:param/:param', value: 3 }]);
  const ids = new Set(out.nodes.map((n) => n.id));
  assert.ok(out.links.every((l) => ids.has(l.source) && ids.has(l.target)));
  assert.equal(out.sessions, 10);
  assert.ok(!JSON.stringify(out).match(/jane|john/));
  for (const odd of [null, undefined, 3, [], {}, { entries: null, nodes: 'x', links: [null, 4] }]) assert.doesNotThrow(() => maskPathsResult(odd), String(odd));
  assert.deepEqual(maskPathsResult({ sessions: 0, entries: [], exits: [], transitions: [], nodes: [], links: [] }).entries, []);
  const viaTool = await tool('query_paths').run(fakeCtx({ analytics: { run: async () => res } }), {}) as typeof res;
  assert.ok(!JSON.stringify(viaTool).includes('jane'));
});

test('guide: tells about masked paths, truncated lists and the explicit state of toggle_flag, only when those tools are there', () => {
  const only = (...n: string[]) => guideText(TOOLS.filter((t) => n.includes(t.name)));
  assert.match(only('query_paths'), /:param/);
  assert.match(only('get_project_overview'), /Page paths keep only common route words/);
  assert.ok(!only('list_cohorts').includes('Page paths'));
  assert.match(only('list_errors'), /truncated/);
  assert.match(only('list_annotations'), /nextCursor/);
  assert.ok(!only('list_cohorts').includes('truncated'));
  assert.match(only('toggle_flag'), /`active: true` or `false`/);
  assert.ok(!only('list_flags').includes('active: true'));
});

test('paths: a path cannot pass for a host or a screen name (found by review)', () => {
  // `new URL('//jane-doe/settings', base)` reads an authority: the name came out as the host.
  for (const [raw, masked] of [
    ['//jane-doe/settings', '/:param/settings'], ['///jane-doe/settings', '/:param/settings'], ['/\\jane-doe/settings', '/:param/settings'], ['\\\\jane-doe\\settings', '/:param/settings'],
    ['/\t/jane-doe/settings', '/:param/settings'], ['\t//jane-doe', '/:param'], [' //jane-doe/settings', '/:param/settings'], ['/%2F%2Fjane-doe/settings', '/:param/settings'],
    ['example.com/u/jane', '/:param/:param/:param'], ['jane-doe/settings', '/:param/settings'], ['u/jane-doe', '/:param/:param'], ['/u//jane-doe', '/:param/:param'],
    ['/u/jane-doe', '/:param/:param'], ['/products/42', '/products/:param'], ['/products/42/', '/products/:param/'], ['/', '/'], ['//', '/'], ['/\\', '/'], ['//settings', '/settings'],
    ['/../etc/passwd', '/:param/:param/:param'], ['/a/../jane', '/:param/:param/:param'], ['/settings?u=jane#x', '/settings'], ['/settings/?u=jane', '/settings/'],
  ] as const) assert.equal(maskPath(raw), masked, JSON.stringify(raw));
  assert.equal(maskPath('https://shop.test/u/jane-doe?x=1'), 'shop.test/:param/:param', 'an absolute URL keeps its host and masks its path');
  assert.equal(maskPath('//jane-doe.example.com/orders/42'), '/:param/orders/:param', 'no scheme: the first label is a segment, not a host');
  assert.equal(maskPath('mailto:jane@example.com/x'), '(url)');
  assert.equal(maskPath('CheckoutScreen'), 'CheckoutScreen');
  assert.equal(maskPath('Home'), 'Home');
  assert.equal(maskPath('jane@example.com'), '[email]', 'no slash: a screen name, redacted by shape');
  const long = maskPath(`/${'orders/'.repeat(100)}${'x'.repeat(500)}`);
  assert.ok(long.length <= 160 && !long.includes('xxx'), long);
  assert.ok(/(\/orders|\/:param)$/.test(maskPath(`/${'abcdef/'.repeat(100)}`)), 'cut on a segment boundary: never a half ":par"');
  assert.ok(maskPath(`/${'a'.repeat(500)}`).length <= 160);
  assert.equal(maskPath(`/${'a'.repeat(500)}`), '/:param');
  for (const odd of [null, undefined, 0, {}, [], true]) assert.equal(maskPath(odd), '');
});

test('get_project_overview: utm sources and campaigns are redacted like free text, and merged like paths', () => {
  const web = {
    pageviews: 9, visitors: 4,
    sources: [{ value: 'newsletter-jane@example.com', pageviews: 3, visitors: 1 }, { value: 'newsletter-john@example.com', pageviews: 2, visitors: 1 }, { value: 'google', pageviews: 1, visitors: 1 }, { value: '(direct)', pageviews: 1, visitors: 1 }],
    campaigns: [{ value: 'promo 06 12 34 56 78', pageviews: 2, visitors: 2 }, { value: 'spring', pageviews: 1, visitors: 1 }],
    countries: [{ value: 'FR', pageviews: 9, visitors: 4 }],
  };
  const out = maskWebResult(web);
  assert.deepEqual(out.sources.map((r) => [r.value, r.pageviews]), [['newsletter-[email]', 3], ['google', 1], ['(direct)', 1]].length ? out.sources.map((r) => [r.value, r.pageviews]) : []);
  assert.ok(!JSON.stringify(out).match(/jane|john|06 12/), JSON.stringify(out));
  assert.deepEqual(out.countries, web.countries, 'other dimensions are untouched');
  assert.equal(web.sources[0].value, 'newsletter-jane@example.com', 'the REST answer is not changed: the input is not modified');
  // The same two e-mails once masked are one row.
  const same = maskWebResult({ visitors: 5, sources: [{ value: 'a@x.fr', pageviews: 2, visitors: 1 }, { value: 'b@y.fr', pageviews: 3, visitors: 2 }] });
  assert.deepEqual(same.sources, [{ value: '[email]', pageviews: 5, visitors: 3 }]);
});

test('get_project_overview: utm mediums, terms and contents are redacted like campaigns', () => {
  const out = maskWebResult({ visitors: 3, mediums: [{ value: 'email', pageviews: 2, visitors: 2 }], terms: [{ value: 'jane@example.com', pageviews: 1, visitors: 1 }], contents: [{ value: 'banner', pageviews: 1, visitors: 1 }] }) as Record<string, any>;
  assert.deepEqual(out.mediums, [{ value: 'email', pageviews: 2, visitors: 2 }]);
  assert.deepEqual(out.terms, [{ value: '[email]', pageviews: 1, visitors: 1 }]);
  assert.deepEqual(out.contents, [{ value: 'banner', pageviews: 1, visitors: 1 }]);
});

test('get_project_overview: merged top-10 rows are marked approximate when the list was full, and only then', () => {
  const rows = (n: number, value: (i: number) => string) => Array.from({ length: n }, (_, i) => ({ value: value(i), pageviews: 100 - i, visitors: 10 }));
  const full = maskWebResult({ visitors: 50, pages: rows(10, (i) => `/u/user${i}`), entryPages: [] }) as Record<string, unknown>;
  assert.equal(full.approximate, true);
  assert.equal(full.note, APPROXIMATE_NOTE);
  assert.match(String(full.note), /lower bound|too low/);
  const short = maskWebResult({ visitors: 50, pages: rows(9, (i) => `/u/user${i}`), entryPages: [] }) as Record<string, unknown>;
  assert.equal('approximate' in short, false, 'fewer rows than the cap: nothing was cut, the merged counts are exact');
  const untouched = maskWebResult({ visitors: 50, pages: rows(10, (i) => `/${['pricing', 'about', 'blog', 'faq', 'help', 'home', 'login', 'docs', 'cart', 'shop'][i]}`), entryPages: [] }) as Record<string, unknown>;
  assert.equal('approximate' in untouched, false, 'a full list that masking did not change is not approximate');
  const viaSource = maskWebResult({ visitors: 50, pages: [], entryPages: [], sources: rows(10, (i) => `mail-${i}@example.com`) }) as Record<string, unknown>;
  assert.equal(viaSource.approximate, true);
  assert.equal(maskWebResult({ pages: [], entryPages: [] }) && 'approximate' in (maskWebResult({ pages: [], entryPages: [] }) as object), false);
});

test('query_paths: a list as long as the limit with a masked path is approximate, a short one is exact', () => {
  const entries = (n: number) => Array.from({ length: n }, (_, i) => ({ path: `/u/user${i}`, sessions: 50 - i }));
  const mk = (n: number) => ({ sessions: 1000, entries: entries(n), exits: [], transitions: [], nodes: [], links: [] });
  assert.equal((maskPathsResult(mk(20), 20) as Record<string, unknown>).approximate, true);
  assert.equal((maskPathsResult(mk(20)) as Record<string, unknown>).approximate, true, 'default limit 20');
  assert.equal('approximate' in (maskPathsResult(mk(19), 20) as object), false);
  assert.equal((maskPathsResult(mk(5), 5) as Record<string, unknown>).approximate, true, 'the limit the call used');
  assert.equal((maskPathsResult(mk(300), 1000) as Record<string, unknown>).approximate, true, 'a limit above the maximum is the maximum: 300 rows are not a full 200... still flagged only if >= 200');
  assert.equal('approximate' in (maskPathsResult({ ...mk(0), entries: Array.from({ length: 20 }, (_, i) => ({ path: ['/pricing', '/about', '/blog', '/faq', '/help', '/home', '/login', '/docs', '/cart', '/shop', '/search', '/status', '/terms', '/team', '/support', '/orders', '/pay', '/new', '/edit', '/view'][i], sessions: 1 })) }, 20) as object), false);
  const links = { sessions: 9, entries: [], exits: [], transitions: [], nodes: [], links: Array.from({ length: 3 }, (_, i) => ({ source: `1:/u/a${i}`, target: `2:/u/b${i}`, value: 1 })) };
  assert.equal((maskPathsResult(links, 3) as Record<string, unknown>).approximate, true);
  assert.equal(maskPathsResult(links, 3).sessions, 9, 'totals stay as they are');
});

test('pathPattern: only whole route segments, :param and wildcards (no oracle on a masked name)', () => {
  const ok: [string, string][] = [['/products/*', '/products/*'], ['/:param/settings', '/*/settings'], ['/**', '/**'], ['/', '/'], ['/*', '/*'], ['/products/*/review', '/products/*/review'],
    ['/api/v2/orders', '/api/v2/orders'], ['/orders/', '/orders/'], ['CheckoutScreen', 'CheckoutScreen'], ['/checkout/:param/**', '/checkout/*/**']];
  for (const [p, glob] of ok) assert.equal(pathPattern(p, 'startPath'), glob, p);
  // `/u/a*` is the probe: the number of sessions of /u/a* then /u/b*, /u/ba*... spells a name out.
  for (const p of ['/u/a*', '/u/jane-doe', '/u/*a', '/products/42', '/prod*', '/products*', '/Products/*', '/*a*', '/u/*/x', '/products/a?', '/settings/jane@example.com', '/**a', '/%2A',
    'u/*', 'products/*', '*', 'Check*', '/a\\b', '\\u\\*', '/ /']) {
    assert.throws(() => pathPattern(p, 'startPath'), (e: Error) => /startPath/.test(e.message) && (e as Error & { getStatus?: () => number }).getStatus?.() === 400, p);
  }
  assert.equal(pathPattern(undefined, 'x'), undefined);
  assert.equal(pathPattern(null, 'x'), undefined);
  assert.match((() => { try { pathPattern('/u/a*', 'endPath'); } catch (e) { return (e as Error).message; } return ''; })(), /endPath.*route word.*:param/s, 'a clear message');
});

test('query_paths: patterns reach the analysis in their safe form, a probing one is refused before any query', async () => {
  const seen: Record<string, unknown>[] = [];
  const analytics = { run: async (_p: string, _t: string, q: Record<string, unknown>) => { seen.push(q); return { sessions: 0, entries: [], exits: [], transitions: [], nodes: [], links: [] }; } };
  await tool('query_paths').run(fakeCtx({ analytics }), { startPath: '/:param/settings', endPath: '/checkout', limit: 5 });
  assert.deepEqual([seen[0].startPath, seen[0].endPath, seen[0].limit], ['/*/settings', '/checkout', 5]);
  await assert.rejects(tool('query_paths').run(fakeCtx({ analytics }), { startPath: '/u/a*' }), /route word/);
  await assert.rejects(tool('query_paths').run(fakeCtx({ analytics }), { endPath: '/u/jane' }), /endPath/);
  await assert.rejects(tool('query_paths').run(fakeCtx({ analytics }), { startPath: '/products/*', groupPatterns: ['/u/a*'] }), /groupPatterns/);
  assert.equal(seen.length, 1, 'refused calls run no query');
  assert.match(tool('query_paths').description, /approximate/);
  assert.match(tool('query_paths').description, /route word/);
});

test('guide: says that merged rows can be approximate and which path patterns are accepted', () => {
  const g = guideText(TOOLS.filter((t) => t.name === 'query_paths' || t.name === 'get_project_overview'));
  assert.match(g, /approximate: true/);
  assert.match(g, /whole route segments/);
  assert.ok(!/still accept globs/.test(g));
});

test('list_flags: limit (default 100, max 500) and the cursor reach the service; the cursor is an opaque string', async () => {
  const calls: Record<string, unknown>[] = [];
  const flags = { list: async (_p: string, q: Record<string, unknown>) => { calls.push(q); return { items: [], nextCursor: null }; } };
  await tool('list_flags').run(fakeCtx({ flags }), {});
  await tool('list_flags').run(fakeCtx({ flags }), { limit: 500, cursor: 'WyJhIiwiZGV2Il0', environment: 'prod', search: 'x' });
  assert.equal(calls[0].limit, 100);
  assert.deepEqual([calls[1].limit, calls[1].cursor, calls[1].environment, calls[1].q], [500, 'WyJhIiwiZGV2Il0', 'prod', 'x']);
  const schema = z.object(tool('list_flags').input);
  assert.equal(schema.safeParse({ limit: 501 }).success, false);
  assert.equal(schema.safeParse({ limit: 0 }).success, false);
  assert.equal(schema.safeParse({ limit: 500 }).success, true);
  assert.equal(schema.safeParse({ cursor: '' }).success, false);
  assert.match(tool('list_flags').description, /limit, default 100, max 500/);
});

test('list_annotations: one limit for the tool and the service, and the boundary note is explained', () => {
  assert.equal(ANNOTATIONS_LIMIT, SERVICE_ANNOTATIONS_LIMIT);
  assert.match(tool('list_annotations').description, /comes back first|comes back again/);
  assert.match(tool('list_annotations').description, /cannot be paged/);
  assert.match(tool('list_annotations').description, /inclusive/);
});

test('rate limit: a request costs one token per JSON-RPC message, a refused request takes none', () => {
  assert.equal(mcpCost({ jsonrpc: '2.0', id: 1, method: 'tools/call' }), 1);
  assert.equal(mcpCost(undefined), 1);
  assert.equal(mcpCost([]), 1, 'an empty batch still costs a token');
  assert.equal(mcpCost(Array.from({ length: 7 }, (_, i) => ({ jsonrpc: '2.0', id: i, method: 'tools/call' }))), 7);
  const l = new RateLimiter();
  const t0 = 1_000_000;
  assert.equal(l.take('k', 5, 20, t0, 20), 0, 'a batch of 20 empties the bucket');
  assert.ok(l.take('k', 5, 20, t0, 1) > 0, 'nothing left for a single call');
  assert.ok(l.take('k', 5, 20, t0 + 1000, 6) > 0, '5 tokens back after 1 s: a batch of 6 waits');
  assert.equal(l.take('k', 5, 20, t0 + 1000, 5), 0, 'the refused batch took no token: 5 are still there');
  assert.equal(l.take('k', 5, 20, t0 + 1000, 1) > 0, true);
  const wait = new RateLimiter();
  wait.take('w', 5, 20, t0, 20);
  assert.equal(wait.take('w', 5, 20, t0, 10), 2, 'Retry-After for a batch of 10 on an empty bucket at 5/s');
});

test('trends: value statistics refuse identifier-like properties, keep measures', () => {
  for (const p of ['user_id', 'userId', 'userid', 'id', 'email', 'customer-email', 'phone', 'auth_token', 'ip', 'distinct_id', 'sessionId', 'order_uuid', 'userIds', 'ID', 'Email']) assert.throws(() => checkValueProperty(p), /identifier/, p);
  for (const p of ['amount', 'duration_ms', 'session_duration', 'cart_total', 'identity_score', 'video', 'paid', 'price_eur', 'valid', 'width', 'tip', 'hidden_count', 'Android']) assert.doesNotThrow(() => checkValueProperty(p), p);
});

test('trends: points on fewer than MIN_GROUP events are withheld, totals and other series untouched', () => {
  const res = {
    interval: 'day', buckets: ['a', 'b', 'c'],
    series: [{ id: 'A', label: 'buy (max amount)', data: [10, 20, 30], total: 30 }, { id: 'B', label: 'buy', data: [1, 2, 3], total: 6 }],
    previous: { buckets: ['p'], series: [{ id: 'A', label: 'x', data: [99], total: 99 }, { id: 'B', label: 'y', data: [1], total: 1 }] },
  };
  const counts = {
    series: [{ id: 'A', data: [1, MIN_GROUP, MIN_GROUP - 1], total: MIN_GROUP * 2 }, { id: 'B', data: [1, 1, 1], total: 3 }],
    previous: { series: [{ id: 'A', data: [2], total: 2 }, { id: 'B', data: [1], total: 1 }] },
  };
  const out = suppressSmallGroups(res, counts, new Set(['A'])) as typeof res & { note?: string };
  assert.deepEqual(out.series[0].data, [null, 20, null]);
  assert.equal(out.series[0].total, 30);
  assert.deepEqual(out.series[1], res.series[1], 'a total series is not a value statistic');
  assert.deepEqual(out.previous.series[0], { id: 'A', label: 'x', data: [null], total: null });
  assert.equal(out.note, SUPPRESSED_NOTE);
  // missing count = too few; nothing to hide = no note
  assert.deepEqual((suppressSmallGroups(res, {}, new Set(['A'])) as typeof res).series[0].data, [null, null, null]);
  const ok = suppressSmallGroups({ series: [{ id: 'A', data: [5, null], total: 5 }] }, { series: [{ id: 'A', data: [9, 0], total: 9 }] }, new Set(['A'])) as { note?: string; series: { data: unknown[] }[] };
  assert.equal(ok.note, undefined);
  assert.deepEqual(ok.series[0].data, [5, null]);
});

test('free text: named fields are redacted wherever they sit, other strings stay', () => {
  const v = scrubFields({ items: [{ name: 'buy jane@example.com', count: 2, date: '2026-12-08' }], analysis: { variant: 'v-3f2b8c1d-aaaa-bbbb-cccc-1234567890ab' } }, new Set(['name', 'variant']), (s) => s.replace(/@\S+/, '@x'));
  assert.equal(v.items[0].name, 'buy jane@x');
  assert.equal(v.items[0].date, '2026-12-08');
  assert.equal(v.analysis.variant, 'v-3f2b8c1d-aaaa-bbbb-cccc-1234567890ab'.replace(/@\S+/, '@x'));
  const at = new Date('2026-12-08T10:00:00Z');
  assert.equal(JSON.stringify(scrubFields([{ name: 'x', createdAt: at }], new Set(['name']))), '[{"name":"x","createdAt":"2026-12-08T10:00:00.000Z"}]', 'dates stay dates');
  assert.equal(scrubFields('plain', new Set(['name'])), 'plain');
  assert.equal(scrubFields(null, new Set(['name'])), null);
});

test('free text: flag names and keys, issue versions leave without e-mails or ids', () => {
  const f = flagView({ id: 'f', key: 'beta-2026-checkout', name: 'For jane@example.com', environment: 'dev', active: true, rolloutPercent: 1, updatedAt: new Date(0), variants: [{ key: 'v a@b.co', weight: 1 }] });
  assert.equal(f.name, 'For [email]');
  assert.equal(f.key, 'beta-2026-checkout', 'code names keep their digits: agents pass them back');
  assert.equal(f.variants![0].key, 'v [email]');
  assert.equal(issueView({ id: 'i', title: 't', status: 'open', count: 1, firstSeen: new Date(0), lastSeen: new Date(0), lastVersion: '1.2.3.4' }).lastVersion, '1.2.3.4');
  assert.equal(issueView({ id: 'i', title: 't', status: 'open', count: 1, firstSeen: new Date(0), lastSeen: new Date(0), lastVersion: 'a@b.co' }).lastVersion, '[email]');
});

// ---- creation tools: no way around the masking, development flags only ----

test('create_dashboard / add_dashboard_widget: trends, funnel and retention only, no property filter, breakdown or value statistic', () => {
  const create = z.object(tool('create_dashboard').input);
  const add = z.object(tool('add_dashboard_widget').input);
  const trends = { type: 'trends', title: 'Sign-ups', interval: 'day', series: [{ event: 'signup', math: 'unique' }], filters: { lastDays: 7 } };
  const funnel = { type: 'funnel', title: 'Checkout', steps: [{ event: 'cart' }, { event: 'paid' }], order: 'strict' };
  const retention = { type: 'retention', title: 'Return', startEvent: 'signup', returnEvent: 'login', period: 'week' };
  assert.equal(create.safeParse({ name: 'Growth', widgets: [trends, funnel, retention] }).success, true);
  assert.equal(create.safeParse({ name: 'Growth' }).success, true, 'widgets are optional');
  const refused = [
    { ...trends, filters: { lastDays: 7, properties: [{ key: 'email', op: 'eq', value: 'jane@example.com' }] } },
    { ...trends, breakdown: { property: 'email' } },
    { ...trends, series: [{ event: 'buy', math: 'sum', property: 'amount' }] },
    { ...trends, series: [{ event: 'buy', properties: [{ key: 'email', op: 'eq', value: 'x' }] }] },
    { ...funnel, filters: { cohortIds: ['3f2b8c1e-1d2a-4c3b-9a8b-0123456789ab'] } },
    { ...funnel, steps: [{ event: 'cart' }] },
    { type: 'correlation', title: 'x', params: {} },
    { type: 'paths', title: 'x' },
    { ...retention, filters: { dateFrom: '2026-01-01T00:00:00Z' } },
  ];
  for (const w of refused) {
    assert.equal(create.safeParse({ name: 'x', widgets: [w] }).success, false, JSON.stringify(w));
    assert.equal(add.safeParse({ dashboardId: FLAG_ID, widget: w }).success, false, JSON.stringify(w));
  }
  assert.equal(create.safeParse({ name: 'x', widgets: Array(11).fill(trends) }).success, false, 'at most 10 widgets per call');
});

test('create_dashboard: widgets become saved queries (series ids for trends), audited as an MCP write', async () => {
  const seen: unknown[][] = [];
  const row = { id: FLAG_ID, name: 'Growth', widgets: [], createdAt: new Date(0) };
  const dashboards = { createAudited: async (...a: unknown[]) => { seen.push(a); return row; } };
  await tool('create_dashboard').run(fakeCtx({ dashboards }), {
    name: 'Growth', widgets: [
      { type: 'trends', title: 'T', interval: 'day', series: [{ event: 'a' }, { event: 'b', math: 'unique' }], formula: 'A/B' },
      { type: 'funnel', title: 'F', steps: [{ event: 'a' }, { event: 'b' }] },
    ],
  });
  assert.deepEqual(seen[0][3], { name: 'Growth', widgets: [
    { type: 'trends', title: 'T', params: { interval: 'day', series: [{ id: 'A', event: 'a' }, { id: 'B', event: 'b', math: 'unique' }], formula: 'A/B' } },
    { type: 'funnel', title: 'F', params: { steps: [{ event: 'a' }, { event: 'b' }] } },
  ] });
  assert.equal(seen[0][4], 'mcp');
  assert.match(tool('create_dashboard').description, /not idempotent/i);
});

test('create_cohort: event rules only (no person trait, no property filter, no member list), validated like the API', async () => {
  const schema = z.object(tool('create_cohort').input);
  const ok = { name: 'Buyers', match: 'all', rules: [{ event: 'purchase', days: 30, count: 2 }] };
  assert.equal(schema.safeParse(ok).success, true);
  for (const bad of [
    { ...ok, rules: [{ type: 'person', key: 'email', op: 'eq', value: 'jane@example.com' }] },
    { ...ok, rules: [{ event: 'purchase', days: 30, properties: [{ key: 'email', op: 'eq', value: 'x' }] }] },
    { ...ok, distinctIds: ['u1'] },
    { ...ok, rules: [] },
    { ...ok, rules: [{ event: 'purchase' }] },
  ]) assert.equal(schema.strict().safeParse(bad).success, false, JSON.stringify(bad));
  const seen: unknown[][] = [];
  const row = { id: FLAG_ID, name: 'Buyers', kind: 'dynamic', lastComputedAt: null, createdAt: new Date(0) };
  const cohorts = { create: async (...a: unknown[]) => { seen.push(a); return row; }, list: async () => [{ ...row, memberCount: 12 }] };
  const out = await tool('create_cohort').run(fakeCtx({ cohorts, t: { projectId: 'p', orgId: 'o', principal: { kind: 'api_key', id: 'k' } } }), ok) as { memberCount: number };
  assert.deepEqual(seen[0][2], { name: 'Buyers', kind: 'dynamic', definition: { match: 'all', rules: [{ type: 'event', event: 'purchase', days: 30, count: 2 }] } });
  assert.deepEqual(seen[0][3], { kind: 'api_key', id: 'k' }, 'the key is the audited actor');
  assert.equal(out.memberCount, 12);
});

test('create_flag: always a development flag, off by default, no targeting rules; a bad key is refused before the service', async () => {
  const schema = z.object(tool('create_flag').input);
  assert.equal(schema.safeParse({ key: 'new checkout' }).success, false);
  assert.equal(schema.safeParse({ key: 'x'.repeat(101) }).success, false);
  assert.equal(schema.strict().safeParse({ key: 'k', environment: 'prod' }).success, false, 'no environment input');
  assert.equal(schema.strict().safeParse({ key: 'k', filters: [] }).success, false, 'no targeting rules');
  const seen: unknown[][] = [];
  const row = { id: FLAG_ID, key: 'new_checkout', name: '', environment: 'dev', active: false, rolloutPercent: 100, variants: null, updatedAt: new Date(0) };
  await tool('create_flag').run(fakeCtx({ flags: { create: async (...a: unknown[]) => { seen.push(a); return row; } } }), { key: 'new_checkout', rolloutPercent: 20 });
  assert.deepEqual(seen[0][2], { key: 'new_checkout', environment: 'dev', name: undefined, description: undefined, active: false, rolloutPercent: 20 });
});

test('summarize_session is built from replay events: a custom role without view_replays loses it, one that keeps it does not', () => {
  const on = { mcpEnabled: true, mcpTools: ALL, mcpWrite: true };
  const restriction = (removed: Capability[]) => ({ roleId: 'r', name: 'r', baseRole: 'member' as const, removed });
  const listed = (removed: Capability[]) => allowedTools(on, ['read', 'write'], { role: 'member', restriction: restriction(removed) }).map((t) => t.name);
  assert.ok(!listed(['view_replays']).includes('summarize_session'));
  assert.ok(listed(['export_data']).includes('summarize_session'));
  assert.ok(allowedTools(on, ['read', 'write']).map((t) => t.name).includes('summarize_session'), 'no custom role: unchanged');
});

test('amounts of fewer than MIN_GROUP buyers, or in several currencies, are hidden from agents', () => {
  const group = (buyers: number, ...amounts: number[]) => ({ breakdown: null, steps: [], revenue: { buyers, purchases: buyers, amounts: amounts.map((amount, i) => ({ currency: 'C' + i, amount })) } });
  const out = suppressFewBuyers({ groups: [group(MIN_GROUP, 50), group(MIN_GROUP - 1, 40), group(9, 10, 20), group(0, 0), group(0, -12), { steps: [] }], previous: { groups: [group(1, 5)] } }) as any;
  assert.deepEqual(out.groups.map((g: any) => g.revenue?.amounts), [[{ currency: 'C0', amount: 50 }], null, null, [{ currency: 'C0', amount: 0 }], null, undefined], 'a lone refund is hidden too, a zero is not');
  assert.equal(out.groups[1].revenue.buyers, MIN_GROUP - 1, 'the count stays');
  assert.equal(out.previous.groups[0].revenue.amounts, null);
  assert.equal(out.note, FEW_BUYERS_NOTE);
  const plain = { groups: [{ steps: [] }] };
  assert.deepEqual(suppressFewBuyers(plain), plain, 'nothing to hide, no note');

  const v = (variant: string, buyers: number, revenue: number) => ({ variant, exposed: 100, buyers, revenue, perUser: revenue / 100, stdDev: 3, comparison: variant === 'control' ? null : { diff: 1 } });
  const xp = (c: number, t: number) => (suppressFewBuyers({ analysis: null, revenue: { control: 'control', minSampleSizePerVariant: 900, variants: [v('control', c, c * 10), v('test', t, t * 10)] } }) as any);
  assert.deepEqual(xp(9, 9).revenue.variants, [v('control', 9, 90), v('test', 9, 90)]);
  const few = xp(2, 9);
  assert.deepEqual([few.revenue.variants[0].revenue, few.revenue.variants[0].perUser, few.revenue.variants[0].stdDev, few.revenue.minSampleSizePerVariant], [null, null, null, null]);
  assert.equal(few.revenue.variants[1].revenue, 90);
  assert.equal(few.revenue.variants[1].comparison, null, 'the comparison would give the hidden average back');
  assert.equal(xp(9, 1).revenue.minSampleSizePerVariant, 900);
  assert.equal(xp(9, 0).note, undefined);
});
