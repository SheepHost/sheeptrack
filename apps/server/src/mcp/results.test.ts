import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BREAKDOWN_ALLOW, HEATMAP_BINS_MAX, maskHeatmapPages, RESULT_TOOLS, safeBreakdownValue, shapeWidgetResult } from './results.js';
import { TOOLS, type ToolCtx } from './tools.js';

const MAIL = 'jane.doe@example.com';
const tool = (n: string) => RESULT_TOOLS.find((t) => t.name === n)!;
const fakeCtx = (parts: Record<string, unknown>) => ({ t: { projectId: 'p', orgId: 'o' }, ...parts }) as unknown as ToolCtx;

test('the new tools are registered, read-only and opt-in (off in the column default)', () => {
  for (const t of RESULT_TOOLS) { assert.ok(TOOLS.includes(t)); assert.equal(t.write, false); assert.equal(t.optIn, true); }
  assert.deepEqual(RESULT_TOOLS.map((t) => t.name), ['get_dashboard_results', 'list_heatmap_pages', 'get_heatmap']);
});

test('breakdown values: only plain shapes leave, on the edge of the length and of the character set', () => {
  for (const ok of ['Chrome', 'Mac OS X', 'FR', 'iOS 17.2', '(none)', 'a b '.repeat(10)]) assert.ok(safeBreakdownValue(ok), ok);
  for (const bad of [MAIL, 'a b '.repeat(10) + 'c', 'a'.repeat(25), '', '1234567890123', 'user_id=42', '<script>', 'élodie', 3, null, undefined, '0f8fad5b-d9cb-469f-a165-57a2a41d3b4e', 'ab12cd34ef56ab78cd90']) assert.ok(!safeBreakdownValue(bad), String(bad));
  assert.deepEqual([...BREAKDOWN_ALLOW].sort(), ['browser', 'country', 'os', 'platform']);
});

const series = (bd: string | undefined, total: number) => ({ id: 'A', label: 'signup', ...(bd === undefined ? {} : { breakdown: bd }), data: [total], total });

test('trends with a breakdown: allowed property keeps plain values, drops the others and says so', () => {
  const res = { interval: 'day', buckets: ['d1'], series: [series('Chrome', 5), series(MAIL, 2), series('Safari', 1)], previous: { buckets: ['d0'], series: [series('Chrome', 4), series('x'.repeat(60), 9)] } };
  const out = shapeWidgetResult('trends', { breakdown: { property: 'browser' } }, res) as any;
  assert.deepEqual(out.series.map((s: any) => s.breakdown), ['Chrome', 'Safari']);
  assert.deepEqual(out.previous.series.map((s: any) => s.breakdown), ['Chrome']);
  assert.equal(out.omittedGroups, 2);
  assert.ok(!JSON.stringify(out).includes(MAIL));
});

test('a breakdown by any other property is withheld whole, whatever the values look like', () => {
  const res = { series: [series('Chrome', 5)] };
  for (const property of ['email', 'plan', '$distinct_id', 'Browser', 'browser ']) {
    const out = shapeWidgetResult('trends', { breakdown: { property } }, res) as any;
    assert.equal(out.withheld, true, property);
    assert.ok(!('series' in out));
  }
  assert.equal((shapeWidgetResult('funnel', { breakdown: { property: 'email' } }, { groups: [] }) as any).withheld, true);
  assert.equal((shapeWidgetResult('trends', { breakdown: {} }, res) as any).withheld, true, 'a breakdown without a property is not on the list');
});

test('trends without a breakdown: labels are redacted, the series stay', () => {
  const out = shapeWidgetResult('trends', {}, { series: [{ ...series(undefined, 3), label: `signup of ${MAIL}` }], formula: { id: 'F', label: `A/B ${MAIL}`, data: [1], total: 1 } }) as any;
  assert.equal(out.series.length, 1);
  assert.ok(!JSON.stringify(out).includes(MAIL));
});

test('funnel groups: same rule, steps untouched', () => {
  const g = (breakdown?: string) => ({ ...(breakdown === undefined ? {} : { breakdown }), steps: [{ index: 0, event: 'a', count: 2 }], conversionRate: 1 });
  const out = shapeWidgetResult('funnel', { breakdown: { property: 'country' } }, { groups: [g('FR'), g(MAIL)], previous: { groups: [g('US'), g('1234 5678 9012 3456')] } }) as any;
  assert.deepEqual(out.groups.map((x: any) => x.breakdown), ['FR']);
  assert.deepEqual(out.previous.groups.map((x: any) => x.breakdown), ['US']);
  assert.equal(out.omittedGroups, 2);
  const plain = shapeWidgetResult('funnel', {}, { groups: [g()] }) as any;
  assert.equal(plain.groups.length, 1);
  assert.ok(!('omittedGroups' in plain));
});

test('web and paths widgets go through the path masks', () => {
  const web = shapeWidgetResult('web', {}, { visitors: 5, pages: [{ value: '/u/jane-doe', pageviews: 3, visitors: 2 }, { value: '/u/john', pageviews: 2, visitors: 2 }], entryPages: [] }) as any;
  assert.deepEqual(web.pages.map((p: any) => [p.value, p.pageviews]), [['/:param/:param', 5]]);
  const paths = shapeWidgetResult('paths', {}, { entries: [{ path: '/u/jane-doe', sessions: 2 }], exits: [], transitions: [], nodes: [], links: [] }) as any;
  assert.ok(!JSON.stringify(paths).includes('jane-doe'));
});

test('correlation and attribution are withheld; unknown types too; retention keeps its counts', () => {
  for (const type of ['correlation', 'attribution', 'nope']) assert.equal((shapeWidgetResult(type, {}, { items: [{ value: MAIL }], rows: [{ label: MAIL }] }) as any).withheld, true, type);
  const r = { period: 'day', periods: 2, cohorts: [{ date: '2026-12-01', size: 3, retained: [3, 1], rates: [1, 0.33] }], averageRates: [1, 0.33] };
  assert.deepEqual(shapeWidgetResult('retention', {}, r), r);
  assert.equal((shapeWidgetResult('trends', {}, null) as any).withheld, true, 'no result');
  assert.equal((shapeWidgetResult('trends', undefined, { series: [] }) as any).series.length, 0, 'params missing');
});

test('heatmap pages: paths masked, rows that merge are added up, busiest first', () => {
  const out = maskHeatmapPages([
    { urlPattern: '/pricing', clicks: 4, pageViewsWithScroll: 1 }, { urlPattern: '/u/jane-doe', clicks: 3, pageViewsWithScroll: 2 }, { urlPattern: '/u/john', clicks: 5, pageViewsWithScroll: 1 },
  ]);
  assert.deepEqual(out, [{ urlPattern: '/:param/:param', clicks: 8, pageViewsWithScroll: 3 }, { urlPattern: '/pricing', clicks: 4, pageViewsWithScroll: 1 }]);
  assert.deepEqual(maskHeatmapPages([]), []);
});

test('get_heatmap: the page pattern is checked before any query, bins are capped', async () => {
  let calls = 0;
  const points = Array.from({ length: 300 }, (_, i) => ({ x: i, y: 0, count: 300 - i }));
  const heatmaps = {
    clicks: async (_o: string, _p: string, page: string) => { calls++; return { urlPattern: page, device: null, grid: 500, total: 1, devices: { desktop: 1, mobile: 0 }, points }; },
    scroll: async () => ({ total: 7, depth: [{ pct: 0, reached: 7, share: 1 }] }),
  };
  const run = (a: object) => tool('get_heatmap').run(fakeCtx({ heatmaps }), a) as Promise<any>;
  for (const page of ['/u/jane-doe', '/u/a*', '/u/jane-doe/settings', 'https://x.test/u/jane']) await assert.rejects(run({ page }), /route word|must start/, page);
  assert.equal(calls, 0, 'refused before any query');
  const ok = await run({ page: '/products/:param' });
  assert.equal(ok.page, '/products/*');
  assert.equal(ok.bins.length, 50);
  assert.equal(ok.binsTruncated, true);
  assert.equal((await run({ page: '/pricing', maxBins: HEATMAP_BINS_MAX })).bins.length, 200);
  assert.equal((await run({ page: '/pricing', maxBins: 300 })).bins.length, 200, 'above the schema max the handler still caps');
  assert.equal(ok.scroll.pageViews, 7);
});

test('get_dashboard_results: titles redacted, a failing widget reports its error, the others run', async () => {
  const dashboards = {
    get: async () => ({ id: 'd1', name: `Board ${MAIL}`, widgets: [
      { id: 'w1', title: `Visits ${MAIL}`, type: 'trends', params: { breakdown: { property: 'email' } } },
      { id: 'w2', title: 'Fails', type: 'funnel', params: {} },
      { id: 'w3', title: 'Plain', type: 'stickiness', params: {} },
    ] }),
    results: async () => [
      { id: 'w1', type: 'trends', result: { series: [series(MAIL, 1)] } },
      { id: 'w2', type: 'funnel', error: `bad step for ${MAIL}` },
      { id: 'w3', type: 'stickiness', result: { totalUsers: 4 } },
    ],
  };
  const out = await tool('get_dashboard_results').run(fakeCtx({ dashboards }), { dashboardId: 'x' }) as any;
  assert.equal(out.widgets.length, 3);
  assert.equal(out.widgets[0].result.withheld, true);
  assert.match(out.widgets[1].error, /bad step/);
  assert.equal(out.widgets[2].result.totalUsers, 4);
  assert.ok(!JSON.stringify(out).includes(MAIL));
  const empty = await tool('get_dashboard_results').run(fakeCtx({ dashboards: { get: async () => ({ id: 'd', name: 'E', widgets: null }), results: async () => [] } }), { dashboardId: 'x' }) as any;
  assert.deepEqual(empty.widgets, []);
});
