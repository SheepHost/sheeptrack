import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { changePct, classifyDeliveryError, funnelWindowSeconds, hostHint, signature, thresholdError, verdict, windowBounds } from './alerts.logic.js';
import { formatValue, renderEmail, renderSlack, type NoticeCtx } from './alerts.messages.js';

test('above and below compare the value with the threshold, strictly', () => {
  assert.equal(verdict('above', 100, { value: 101, previous: null }).breached, true);
  assert.equal(verdict('above', 100, { value: 100, previous: null }).breached, false);
  assert.equal(verdict('below', 5, { value: 4, previous: null }).breached, true);
  assert.equal(verdict('below', 5, { value: 5, previous: null }).breached, false);
  assert.equal(verdict('below', 5, { value: 0, previous: null }).breached, true, 'no traffic at all is below');
});

test('no value gives no verdict, whatever the condition', () => {
  for (const c of ['above', 'below', 'drop_pct', 'rise_pct'] as const) assert.equal(verdict(c, 10, { value: null, previous: 5 }).breached, null, c);
});

test('drop and rise compare with the previous window, at the threshold included', () => {
  assert.equal(verdict('drop_pct', 30, { value: 70, previous: 100 }).breached, true, 'exactly -30 %');
  assert.equal(verdict('drop_pct', 30, { value: 71, previous: 100 }).breached, false);
  assert.equal(verdict('drop_pct', 30, { value: 200, previous: 100 }).breached, false, 'a rise is not a drop');
  assert.equal(verdict('rise_pct', 50, { value: 150, previous: 100 }).breached, true, 'exactly +50 %');
  assert.equal(verdict('rise_pct', 50, { value: 149, previous: 100 }).breached, false);
  assert.equal(verdict('rise_pct', 50, { value: 10, previous: 100 }).breached, false);
  assert.equal(verdict('drop_pct', 100, { value: 0, previous: 100 }).breached, true, 'everything gone');
});

test('a previous value of zero gives no percentage and no verdict', () => {
  assert.equal(changePct(5, 0), null);
  assert.equal(changePct(0, 0), null);
  assert.equal(changePct(5, null), null);
  assert.equal(verdict('drop_pct', 10, { value: 0, previous: 0 }).breached, null);
  assert.equal(verdict('rise_pct', 10, { value: 50, previous: 0 }).breached, null, 'from nothing to something is not a percentage');
  assert.equal(verdict('above', 10, { value: 50, previous: 0 }).breached, true, 'fixed thresholds do not need a baseline');
});

test('identical windows give a change of exactly 0 %', () => {
  assert.equal(changePct(42, 42), 0);
  assert.equal(verdict('drop_pct', 1, { value: 42, previous: 42 }).breached, false);
  assert.equal(verdict('rise_pct', 1, { value: 42, previous: 42 }).breached, false);
});

test('windows end now, except a funnel, which is read on the people who entered one window ago', () => {
  const now = new Date('2026-12-17T12:00:00Z');
  assert.deepEqual(windowBounds('event_count', 'hour', now), { from: new Date('2026-12-17T11:00:00Z'), to: now });
  assert.deepEqual(windowBounds('js_errors', 'day', now), { from: new Date('2026-12-16T12:00:00Z'), to: now });
  assert.deepEqual(windowBounds('funnel_conversion', 'hour', now), { from: new Date('2026-12-17T10:00:00Z'), to: new Date('2026-12-17T11:00:00Z') });
  assert.deepEqual(windowBounds('funnel_conversion', 'day', now), { from: new Date('2026-12-15T12:00:00Z'), to: new Date('2026-12-16T12:00:00Z') });
});

test('the conversion window of an alert funnel never outlasts the alert window', () => {
  assert.equal(funnelWindowSeconds(undefined, 'hour'), 3600);
  assert.equal(funnelWindowSeconds(14 * 86400, 'day'), 86400);
  assert.equal(funnelWindowSeconds(600, 'hour'), 600, 'a shorter funnel window is kept');
  assert.equal(funnelWindowSeconds(0, 'hour'), 1);
});

test('thresholds are checked for the metric and the condition', () => {
  const t = (metric: string, condition: string, threshold: number) => thresholdError({ metric, condition, threshold } as never);
  assert.equal(t('event_count', 'above', 0), null);
  assert.equal(t('event_count', 'above', -1) !== null, true);
  assert.equal(t('event_count', 'above', Number.NaN) !== null, true);
  assert.equal(t('event_count', 'above', 1e12 + 1) !== null, true);
  assert.equal(t('funnel_conversion', 'below', 100), null);
  assert.equal(t('funnel_conversion', 'below', 100.1) !== null, true);
  assert.equal(t('event_count', 'drop_pct', 0) !== null, true, 'a drop of 0 % would always fire');
  assert.equal(t('event_count', 'drop_pct', 100), null);
  assert.equal(t('event_count', 'drop_pct', 101) !== null, true, 'a drop cannot exceed 100 %');
  assert.equal(t('event_count', 'rise_pct', 500), null);
  assert.equal(t('funnel_conversion', 'rise_pct', 500), null);
});

test('the webhook signature is the HMAC-SHA256 of "<t>.<body>" and changes with each part', () => {
  const body = '{"type":"alert.fired"}';
  const key = `whsec_${randomBytes(16).toString('hex')}`, other = `whsec_${randomBytes(16).toString('hex')}`; // random: no secret in the source
  const expected = createHmac('sha256', key).update(`1700000000.${body}`).digest('hex');
  assert.equal(signature(key, 1700000000, body), `t=1700000000,v1=${expected}`);
  assert.notEqual(signature(other, 1700000000, body), signature(key, 1700000000, body));
  assert.notEqual(signature(key, 1700000001, body), signature(key, 1700000000, body));
  assert.notEqual(signature(key, 1700000000, `${body} `), signature(key, 1700000000, body));
});

test('only the host of an address is ever shown', () => {
  assert.equal(hostHint('https://hooks.slack.com/services/T000/B000/SECRET'), 'hooks.slack.com');
  assert.equal(hostHint('https://example.com:8443/a?token=SECRET'), 'example.com:8443');
  assert.equal(hostHint('not a url'), '');
});

test('delivery errors become short codes', () => {
  assert.equal(classifyDeliveryError(new Error('Address of x.test is not public')), 'blocked_address');
  assert.equal(classifyDeliveryError(new Error('Cannot resolve x.test')), 'unresolved');
  assert.equal(classifyDeliveryError(new Error('Redirects are not allowed')), 'redirect');
  assert.equal(classifyDeliveryError(new Error('Request timed out after 10000 ms')), 'timeout');
  assert.equal(classifyDeliveryError(new Error('connect ECONNREFUSED 1.2.3.4:443')), 'network');
});

const ctx = (over: Partial<NoticeCtx> = {}): NoticeCtx => ({
  kind: 'fired', project: 'Shop', value: 1234.5, previous: 2000, changePct: -38.275, link: 'https://app.test/alerts?org=o&project=p',
  rule: { name: 'Checkout errors', metric: 'js_errors', condition: 'drop_pct', threshold: 30, window: 'hour' }, ...over,
});

test('the e-mail is written in the language of the recipient and carries the link', () => {
  const en = renderEmail('en', ctx());
  assert.equal(en.subject, '[SheepTrack] Alert: Checkout errors (Shop)');
  assert.match(en.text, /JavaScript errors over the last hour/);
  assert.match(en.text, /Current value: 1,234\.5/);
  assert.match(en.text, /Previous period: 2,000 \(-38\.3%\)/);
  assert.match(en.text, /a drop of at least 30% compared with the previous period/);
  assert.ok(en.text.includes('https://app.test/alerts?org=o&project=p'));
  const fr = renderEmail('fr', ctx());
  assert.equal(fr.subject, '[SheepTrack] Alerte : Checkout errors (Shop)');
  assert.match(fr.text, /Erreurs JavaScript sur la dernière heure/);
  assert.match(fr.text, /une baisse d’au moins 30 % par rapport à la période précédente/);
  assert.match(fr.text, /Ouvrir le projet/);
});

test('recovery and test messages say what they are', () => {
  assert.match(renderEmail('en', ctx({ kind: 'resolved' })).subject, /Back to normal/);
  assert.match(renderEmail('fr', ctx({ kind: 'resolved' })).subject, /Retour à la normale/);
  assert.match(renderEmail('en', ctx({ kind: 'test' })).text, /test message/);
  assert.match(renderEmail('fr', ctx({ kind: 'test' })).text, /message de test/);
});

test('a funnel rate carries its percent sign, and a missing value says so', () => {
  assert.equal(formatValue('en', 'funnel_conversion', 12.34), '12.3%');
  assert.equal(formatValue('fr', 'funnel_conversion', 12.34), '12,3 %');
  assert.equal(formatValue('en', 'event_count', null), 'no data');
  assert.equal(formatValue('fr', 'event_count', null), 'pas de données');
});

test('names typed by members cannot turn a Slack message into a mention or a link', () => {
  const s = renderSlack('en', ctx({ project: '<!channel> & co', rule: { name: '<!here> <https://evil.test|click>', metric: 'event_count', eventName: '<!everyone>', condition: 'above', threshold: 1, window: 'day' } }));
  assert.ok(!s.includes('<!here>') && !s.includes('<!channel>') && !s.includes('<!everyone>') && !s.includes('<https://evil.test'));
  assert.ok(s.includes('&lt;!here&gt;'));
  assert.ok(s.includes('<https://app.test/alerts?org=o&project=p|Open the project>'), 'the link of the message itself stays a link');
});
