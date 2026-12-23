import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mailLang, translator } from './i18n.js';
import { esc, formatChange, formatPeriod, formatValue, oneLine, renderReport, type ReportModel } from './render.js';
import { strictFallback, type Restriction } from '@sheeptrack/server/auth/capabilities.js';
import { PERSONAL_DATA_DETAIL, personalDataRefusal } from '@sheeptrack/server/auth/personal-data.js';
import { Restrictions } from '@sheeptrack/server/auth/restrictions.service.js';
import { paramsFor, reportTenant, restrictionKey, ScheduledReportsService } from './scheduled-reports.service.js';
import { change, denied, summarize, unavailable } from './summary.js';
import { signUnsubscribe, verifyUnsubscribe } from './token.js';

const en = translator('en'), fr = translator('fr');
const ID = '11111111-1111-4111-8111-111111111111', SID = '22222222-2222-4222-8222-222222222222', UID = '33333333-3333-4333-8333-333333333333';

test('change: counts are relative, rates are in points, a zero base reads "new", missing data reads nothing', () => {
  assert.deepEqual(change({ label: 'a', value: 150, previous: 100, fmt: 'number' }), { kind: 'relative', amount: 50 });
  assert.deepEqual(change({ label: 'a', value: 50, previous: 100, fmt: 'number' }), { kind: 'relative', amount: -50 });
  assert.deepEqual(change({ label: 'a', value: 5, previous: 0, fmt: 'number' }), { kind: 'new', amount: 0 });
  assert.deepEqual(change({ label: 'a', value: 0, previous: 0, fmt: 'number' }), { kind: 'flat', amount: 0 });
  assert.deepEqual(change({ label: 'a', value: 100, previous: 100, fmt: 'number' }), { kind: 'flat', amount: 0 });
  const pts = change({ label: 'r', value: 0.35, previous: 0.3, fmt: 'percent' });
  assert.equal(pts?.kind, 'points');
  assert.ok(Math.abs((pts?.amount ?? 0) - 5) < 1e-9);
  assert.equal(change({ label: 'a', value: 5, fmt: 'number' }), null, 'no comparison asked');
  assert.equal(change({ label: 'a', value: 5, previous: null, fmt: 'number' }), null, 'no previous figure');
  assert.equal(change({ label: 'a', value: null, previous: 5, fmt: 'number' }), null);
});

test('the mail is in the language saved on the account (users.language), English when none is saved or it is unknown', () => {
  assert.equal(mailLang('fr'), 'fr');
  assert.equal(mailLang('en'), 'en');
  for (const v of [null, undefined, '', 'de', 'FR', 'fr-FR', 1]) assert.equal(mailLang(v), 'en', String(v));
});

test('formatting follows the language: separators, the percent sign, explicit signs', () => {
  assert.equal(formatValue(1234.5, 'number', 'en'), '1,234.5');
  assert.match(formatValue(1234.5, 'number', 'fr'), /^1\u202f234,5$/);
  assert.equal(formatValue(0.1234, 'percent', 'en'), '12.3%');
  assert.equal(formatValue(0.1234, 'percent', 'fr'), '12,3 %');
  assert.equal(formatValue(null, 'number', 'en'), '–');
  assert.equal(formatValue(45, 'duration', 'en'), '45 s');
  assert.equal(formatValue(90, 'duration', 'en'), '1.5 min');
  assert.equal(formatValue(7200, 'duration', 'en'), '2 h');
  assert.equal(formatChange({ label: 'a', value: 112.5, previous: 100, fmt: 'number' }, 'en', en)?.text, '+12.5%');
  assert.equal(formatChange({ label: 'a', value: 90, previous: 100, fmt: 'number' }, 'en', en)?.text, '−10.0%');
  assert.equal(formatChange({ label: 'r', value: 0.5, previous: 0.4, fmt: 'percent' }, 'fr', fr)?.text, '+10,0 pts');
  assert.equal(formatChange({ label: 'a', value: 3, previous: 0, fmt: 'number' }, 'fr', fr)?.text, 'nouveau');
  assert.equal(formatPeriod({ from: { y: 2026, m: 12, d: 14 }, to: { y: 2026, m: 12, d: 20 } }, 'en'), 'Dec 14, 2026 – Dec 20, 2026');
  assert.equal(formatPeriod({ from: { y: 2026, m: 12, d: 14 }, to: { y: 2026, m: 12, d: 14 } }, 'en'), 'Dec 14, 2026');
});

const TRENDS = { interval: 'day', buckets: ['a', 'b'], series: [{ id: 'A', label: 'Signups', data: [1, 2], total: 120 }, { id: 'B', label: 'Visits', data: [3, 4], total: 900 }] };

test('summaries: trends give a headline with its change, funnels a rate and step bars, a failing comparison leaves the figures', () => {
  const prev = { ...TRENDS, series: [{ id: 'A', label: 'Signups', data: [], total: 100 }, { id: 'B', label: 'Visits', data: [], total: 1000 }] };
  const t = summarize('trends', 'Growth', TRENDS, prev, en);
  assert.deepEqual([t.headline?.label, t.headline?.value, t.headline?.previous], ['Signups', 120, 100]);
  assert.deepEqual(t.rows.map((r) => [r.label, r.value, r.previous]), [['Visits', 900, 1000]]);
  const noPrev = summarize('trends', 'Growth', TRENDS, undefined, en);
  assert.equal(noPrev.headline?.previous, undefined, 'comparison absent: nothing to show');
  const split = summarize('trends', 'By country', { series: [{ id: 'A', label: 'x', breakdown: 'FR', data: [], total: 5 }, { id: 'A', label: 'x', breakdown: 'DE', data: [], total: 3 }] }, undefined, en);
  assert.equal(split.headline, undefined);
  assert.deepEqual(split.rows.map((r) => r.label), ['FR', 'DE']);
  assert.equal(split.bars, true);
  assert.equal(summarize('trends', 't', { series: [] }, undefined, en).state, 'empty');

  const funnel = { order: 'strict', windowSeconds: 1, groups: [{ conversionRate: 0.25, steps: [{ index: 1, event: 'view', count: 100 }, { index: 2, event: 'buy', count: 25 }] }] };
  const f = summarize('funnel', 'Checkout', funnel, { groups: [{ conversionRate: 0.2, steps: [{ count: 80 }, { count: 16 }] }] }, en);
  assert.deepEqual([f.headline?.value, f.headline?.previous, f.headline?.fmt], [0.25, 0.2, 'percent']);
  assert.deepEqual(f.rows.map((r) => [r.label, r.value, r.previous]), [['1. view', 100, 80], ['2. buy', 25, 16]]);
});

test('summaries: a funnel with a breakdown gives one line per group, each compared with the same group whatever its rank was', () => {
  const g = (breakdown: string, first: number, last: number) => ({ breakdown, conversionRate: last / first, steps: [{ index: 1, event: '$pageview', count: first }, { index: 2, event: 'buy', count: last }] });
  const f = summarize('funnel', 'Checkout', { groups: [g('Safari', 50, 10), g('(none)', 40, 20), g('Edge', 10, 1)] }, { groups: [g('(none)', 80, 20), g('Safari', 20, 10)] }, fr);
  assert.equal(f.headline, undefined, 'no figure of one group shown as the total');
  assert.deepEqual(f.rows.map((r) => [r.label, r.value, r.previous, r.tag]), [['Safari', 0.2, 0.5, '10 sur 50'], ['(aucune)', 0.5, 0.25, '20 sur 40'], ['Edge', 0.1, null, '1 sur 10']]);
});

test('summaries: page views are named as in the dashboard, lifecycle totals say they add up days', () => {
  const total = (label: string) => summarize('trends', 't', { series: [{ id: 'A', label, data: [], total: 1 }] }, undefined, fr).headline?.label;
  assert.deepEqual([total('$pageview'), total('$pageview (unique)'), total('$pageviews'), total('signup')], ['Pages vues', 'Pages vues (unique)', '$pageviews', 'signup']);
  assert.equal(summarize('funnel', 'f', { groups: [{ conversionRate: 1, steps: [{ index: 1, event: '$pageview', count: 1 }] }] }, undefined, fr).rows[0].label, '1. Page vue');
  const l = summarize('lifecycle', 'l', { interval: 'day', new: [1], returning: [3, 3], resurrecting: [0], dormant: [1] }, undefined, en);
  assert.equal(l.headline?.tag, undefined);
  assert.deepEqual(l.rows.map((r) => [r.value, r.tag]), [6, 0, 1].map((v) => [v, 'sum of the days: a person counts once a day']));
});

test('summaries: every analysis type gives something readable, odd or empty results never throw', () => {
  const web = { pageviews: 10, visitors: 4, sessions: 5, avgSessionSeconds: 62, bounceRate: 0.5, series: [], pages: [{ value: '/a', pageviews: 7, visitors: 3 }], sources: [{ value: '(direct)', pageviews: 3, visitors: 2 }] };
  const w = summarize('web', 'Site', web, { ...web, pageviews: 5 }, en);
  assert.deepEqual([w.headline?.value, w.headline?.previous, w.rows.length, w.lists.map((l) => l.title)], [10, 5, 4, ['Top pages', 'Top sources']]);
  assert.equal(summarize('retention', 'r', { period: 'day', periods: 4, averageRates: [1, 0.4, 0.3, null, 0.1] }, undefined, fr).headline?.label, 'Rétention moyenne · Jour 1');
  assert.equal(summarize('lifecycle', 'l', { new: [1, 2], returning: [3], resurrecting: [], dormant: [4] }, undefined, en).headline?.value, 3);
  assert.equal(summarize('stickiness', 's', { interval: 'day', totalUsers: 9, buckets: [{ active: 1, users: 6 }, { active: 2, users: 0 }, { active: 3, users: 3 }] }, undefined, en).rows.length, 2);
  assert.equal(summarize('paths', 'p', { sessions: 3, transitions: [{ source: '/a', target: '/b', sessions: 2 }] }, undefined, en).rows[0].label, '/a → /b');
  assert.equal(summarize('correlation', 'c', { items: [{ kind: 'property', key: 'plan', value: 'pro', oddsRatio: 3.456, correlation: 'success' }] }, undefined, en).rows[0].tag, 'Linked to conversion (odds ratio)', 'the figure is the value of the row, written once');
  assert.equal(summarize('attribution', 'a', { conversions: 4, rows: [{ label: 'google', firstTouch: 1, lastTouch: 3 }] }, undefined, en).rows[0].value, 3);
  for (const type of ['trends', 'funnel', 'web', 'retention', 'paths', 'lifecycle', 'stickiness', 'correlation', 'attribution']) {
    for (const bad of [null, undefined, {}, [], 'x', 42, { series: 'no', groups: 3 }]) assert.doesNotThrow(() => summarize(type, 't', bad, undefined, en), `${type} ${JSON.stringify(bad)}`);
  }
  assert.equal(summarize('something-new', 't', {}, undefined, en).state, 'unavailable', 'a widget type from a newer version');
});

const MODEL: ReportModel = {
  lang: 'en', frequency: 'weekly', dashboardName: 'Growth <b>"Q4"</b> & co', projectName: 'Shop', orgName: 'Acme', period: { from: { y: 2026, m: 12, d: 14 }, to: { y: 2026, m: 12, d: 20 } },
  // nosemgrep: javascript.lang.security.audit.unknown-value-with-script-tag.unknown-value-with-script-tag -- test payload: the test below checks that this title comes out escaped
  widgets: [summarize('trends', 'Signups <script>alert(1)</script>', TRENDS, undefined, en), unavailable('Broken one', 'funnel'), summarize('trends', 'None', { series: [] }, undefined, en)],
  emptyDashboard: false, openUrl: 'https://sheeptrack.example/dashboards/d?org=o&project=p', unsubscribeUrl: 'https://sheeptrack.example/api/v1/report-unsubscribe?token=abc', isTest: false,
};

test('the e-mail: everything user-written is escaped, no script or remote image, a failed widget says so, links are there', () => {
  const r = renderReport(MODEL);
  assert.equal(r.subject, 'Growth <b>"Q4"</b> & co: report for Dec 14, 2026 – Dec 20, 2026');
  assert.ok(!/<script/i.test(r.html) && !/onerror|javascript:/i.test(r.html), 'no script');
  assert.ok(!/<img/i.test(r.html), 'no remote image');
  assert.ok(r.html.includes('Signups &lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(r.html.includes('Growth &lt;b&gt;&quot;Q4&quot;&lt;/b&gt; &amp; co'));
  assert.ok(r.html.includes('Unavailable: this widget could not be computed'));
  assert.ok(r.html.includes('No data for this period.'));
  assert.ok(r.html.includes('href="https://sheeptrack.example/dashboards/d?org=o&amp;project=p"'), 'open link, & escaped');
  assert.ok(r.html.includes('report-unsubscribe?token=abc'));
  assert.ok(r.text.includes('Open the dashboard: https://sheeptrack.example/dashboards/d?org=o&project=p'));
  assert.ok(r.text.includes('Unsubscribe from this report: https://sheeptrack.example/api/v1/report-unsubscribe?token=abc'));
  assert.ok(r.text.includes('120'), 'headline value in the text part');
  const fr = renderReport({ ...MODEL, lang: 'fr' });
  assert.ok(fr.text.includes('Ouvrir le tableau de bord : https://') && fr.text.includes('Signups : 120'), 'a space before the colon in French');
  assert.ok(fr.html.includes('lang="fr"') && fr.html.includes('Ouvrir le tableau de bord') && fr.html.includes('Se désabonner de ce rapport') && fr.subject.includes('rapport'));
});

test('a test mail is marked, has no unsubscribe link, and an empty dashboard has its own message', () => {
  const r = renderReport({ ...MODEL, isTest: true, unsubscribeUrl: null, widgets: [], emptyDashboard: true });
  assert.ok(r.subject.startsWith('[Test] '));
  assert.ok(r.html.includes('This is a test e-mail'));
  assert.ok(!r.html.includes('report-unsubscribe') && !r.text.includes('Unsubscribe'));
  assert.ok(r.html.includes('This dashboard has no widgets yet.'));
});

test('the report of someone outside the organization: no link to the dashboard, a line for what was left out, its own footer', () => {
  const r = renderReport({ ...MODEL, external: true, omitted: 2 });
  assert.ok(!r.html.includes('sheeptrack.example/dashboards') && !r.text.includes('Open the dashboard'), 'no way into the dashboard');
  assert.ok(r.html.includes(esc(en('omitted.external'))) && r.text.includes(en('omitted.external')));
  assert.ok(r.text.includes(en('footer.external', { org: 'Acme' })) && !r.text.includes(en('footer', { org: 'Acme' })));
  assert.ok(r.text.includes('report-unsubscribe?token=abc'), 'they can still unsubscribe');
  assert.ok(!renderReport({ ...MODEL, external: true, omitted: 0 }).text.includes(en('omitted.external')), 'nothing left out: no line');
  assert.ok(!renderReport({ ...MODEL, omitted: 2 }).text.includes(en('omitted.external')), 'members never get that line');
});

test('a subject cannot be split into two header lines', () => {
  const sep = String.fromCharCode(0x2028), para = String.fromCharCode(0x2029);
  const r = renderReport({ ...MODEL, dashboardName: `Line one\r\nBcc: attacker@example.com${sep}x${para}y` });
  assert.ok(!new RegExp(`[\\r\\n${sep}${para}]`).test(r.subject), JSON.stringify(r.subject));
  assert.equal(oneLine('a\nb\r\nc'), 'a b c');
  assert.equal(oneLine('x'.repeat(200), 10).length, 10);
  assert.equal(esc(`<>&"'`), '&lt;&gt;&amp;&quot;&#39;');
});

test('unsubscribe tokens: valid ones read back, anything edited, truncated or foreign is refused', () => {
  const c = { orgId: ID, scheduleId: SID, userId: UID };
  const token = signUnsubscribe(c);
  assert.deepEqual(verifyUnsubscribe(token), c);
  assert.equal(verifyUnsubscribe(`${token}x`), null, 'longer signature');
  assert.equal(verifyUnsubscribe(token.slice(0, -2)), null, 'truncated signature');
  assert.equal(verifyUnsubscribe(token.slice(1)), null, 'edited body');
  const [body, mac] = token.split('.');
  const other = Buffer.from(Buffer.from(body, 'base64url').toString().replace(UID, ID)).toString('base64url');
  assert.equal(verifyUnsubscribe(`${other}.${mac}`), null, 'another person with the old signature');
  for (const x of [undefined, null, '', '.', 'a.b.c', 42, {}, `${body}.`, `.${mac}`, 'x'.repeat(500)]) assert.equal(verifyUnsubscribe(x), null, String(x));
  assert.equal(verifyUnsubscribe(signUnsubscribe({ ...c, userId: 'not-a-uuid' })), null, 'signed but not a uuid');
});

test('paramsFor: the relative window is replaced by the period, the widget filters are kept, compare is dropped', () => {
  const p = paramsFor({ interval: 'day', compare: true, series: [{ id: 'A' }], filters: { lastDays: 30, dateFrom: 'x', environment: 'prod', properties: [{ key: 'a' }] } }, new Date('2026-12-14T00:00:00Z'), new Date('2026-12-21T00:00:00Z'));
  assert.deepEqual(p, { interval: 'day', series: [{ id: 'A' }], filters: { environment: 'prod', properties: [{ key: 'a' }], dateFrom: '2026-12-14T00:00:00.000Z', dateTo: '2026-12-21T00:00:00.000Z' } });
  assert.deepEqual(paramsFor(undefined, new Date('2026-12-14T00:00:00Z'), new Date('2026-12-21T00:00:00Z')), { filters: { dateFrom: '2026-12-14T00:00:00.000Z', dateTo: '2026-12-21T00:00:00.000Z' } });
});

test('a widget the role refuses is one line in the recipient language, in both parts, and shows no figure', () => {
  const widgets = [denied('By plan <i>', 'trends')];
  const r = renderReport({ ...MODEL, widgets });
  assert.ok(r.html.includes('By plan &lt;i&gt;'), 'the title stays, escaped');
  assert.ok(r.html.includes('Not available for your role: this widget shows personal data.'));
  assert.match(r.text, /By plan <i>\n {2}Not available for your role: this widget shows personal data\.\n/);
  const f = renderReport({ ...MODEL, lang: 'fr', widgets });
  assert.ok(f.html.includes('Non disponible pour votre rôle : ce widget montre des données personnelles.'));
  assert.ok(f.text.includes('Non disponible pour votre rôle'));
  assert.ok(!r.html.includes('Unavailable') && !r.html.includes('No data'), 'not mistaken for a failure or an empty period');
});

test('restrictionKey: one key per set of removed capabilities, whatever the role, its name or the order; none apart', () => {
  const r = (removed: Restriction['removed'], roleId = 'a', name = 'A'): Restriction => ({ roleId, name, baseRole: 'member', removed });
  assert.equal(restrictionKey(null), 'none');
  assert.equal(restrictionKey(r(['view_personal_data', 'manage_members'])), restrictionKey(r(['manage_members', 'view_personal_data'], 'b', 'B')));
  assert.notEqual(restrictionKey(r(['manage_members'])), restrictionKey(r(['manage_members', 'view_personal_data'])));
  assert.notEqual(restrictionKey(r(['manage_members'])), restrictionKey(null), 'a role that removes nothing a report reads still gets its own run');
  assert.equal(restrictionKey(strictFallback('x')), restrictionKey(strictFallback('y')), 'every unreadable role is the same strict report');
  assert.deepEqual(reportTenant('o', 'p', null), { orgId: 'o', projectId: 'p', restriction: null });
});

test('a role the server cannot read, or one that no longer exists, falls back to the strictest restriction: no personal data in the report', async () => {
  const prisma = {} as ConstructorParameters<typeof Restrictions>[0];
  const noEdition = await new Restrictions(prisma).of('o', 'role-1');
  assert.equal(noEdition?.inactive, true);
  assert.ok(noEdition?.removed.includes('view_personal_data'));
  const deleted = await new Restrictions(prisma, { resolve: async () => null }).of('o', 'role-1');
  assert.deepEqual(deleted, strictFallback('role-1'));
  assert.equal(await new Restrictions(prisma, { resolve: async () => null }).of('o', null), null, 'no custom role: unrestricted');
});

test('collect runs every widget with the recipient tenant, and a refusal of their role is "denied", not a failure', async () => {
  const seen: unknown[] = [];
  const analytics = {
    run: async (_p: string, _type: string, q: Record<string, unknown>, _o: string, opts: { tenant?: unknown }) => {
      seen.push(opts.tenant);
      if (q.breakdown) throw personalDataRefusal(PERSONAL_DATA_DETAIL.breakdown, { restriction: strictFallback('r') });
      if (q.broken) throw new Error('boom');
      return { series: [{ label: 'signup', total: 3 }] };
    },
  };
  const svc = new ScheduledReportsService(...([{}, {}, {}, analytics, {}, {}] as unknown as ConstructorParameters<typeof ScheduledReportsService>));
  const loaded = { name: 'D', projectName: 'P', orgName: 'O', widgets: [
    { id: 'a', title: 'Plain', type: 'retention', params: {} },
    { id: 'b', title: 'By plan', type: 'retention', params: { breakdown: { property: 'plan' } } },
    { id: 'c', title: 'Broken', type: 'retention', params: { broken: true } },
  ] };
  const period = { from: new Date(0), to: new Date(1), previousFrom: new Date(0), previousTo: new Date(0) };
  const restriction = strictFallback('r');
  const c = await (svc as unknown as { collect: (...a: unknown[]) => Promise<{ widgets: { id: string; failed: boolean; denied?: boolean }[] }> })
    .collect(loaded, 'o', 'p', 'd', period, restriction);
  assert.deepEqual(c.widgets.map((w) => [w.id, w.failed, !!w.denied]), [['a', false, false], ['b', false, true], ['c', true, false]]);
  assert.ok(seen.length === 3 && seen.every((t) => JSON.stringify(t) === JSON.stringify({ orgId: 'o', projectId: 'p', restriction })), 'never the server rights');
});
