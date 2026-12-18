import { HttpErrorResponse } from '@angular/common/http';
import type { AlertRule } from './alerts.api';
import { bodyOf, definitionOf, draftOf, emptyDraft, funnelOptions, parseThreshold, reasonKey, saveError, statusOf, thresholdKey } from './alerts.logic';

const rule = (over: Partial<AlertRule> = {}): AlertRule => ({
  id: 'r1', projectId: 'p', name: 'Errors', enabled: true, metric: 'js_errors', eventName: null, urlContains: null, environment: 'prod', funnel: null,
  condition: 'above', threshold: 20, window: 'hour', emailUserIds: ['u1'], slack: null, webhook: null, state: 'ok', stateSince: null, lastValue: 3, lastPrevious: null,
  lastEvaluatedAt: null, lastEvalError: null, delivery: {}, pendingDelivery: false, createdAt: '', updatedAt: '', ...over,
});
const filled = (over: object = {}) => ({ ...emptyDraft(), name: 'Errors', threshold: '20', emailUserIds: ['u1'], ...over });

describe('alerts logic', () => {
  it('reads a threshold typed with a comma or a point, and refuses anything else (an empty field is not 0)', () => {
    expect(parseThreshold('12.5')).toBe(12.5);
    expect(parseThreshold(' 12,5 ')).toBe(12.5);
    expect(parseThreshold('0')).toBe(0);
    for (const bad of ['', '  ', 'abc', '1e3', '1,2,3', '--1', 'Infinity', '12%']) expect(parseThreshold(bad), bad).toBeNull();
  });

  it('checks the threshold with the bounds of the server', () => {
    expect(thresholdKey('js_errors', 'above', 0)).toBeNull();
    expect(thresholdKey('js_errors', 'above', -1)).toBe('alerts.invalid.threshold');
    expect(thresholdKey('js_errors', 'above', null)).toBe('alerts.invalid.threshold');
    expect(thresholdKey('funnel_conversion', 'below', 100)).toBeNull();
    expect(thresholdKey('funnel_conversion', 'below', 101)).toBe('alerts.invalid.rate');
    expect(thresholdKey('js_errors', 'drop_pct', 0)).toBe('alerts.invalid.drop');
    expect(thresholdKey('js_errors', 'drop_pct', 100)).toBeNull();
    expect(thresholdKey('js_errors', 'drop_pct', 101)).toBe('alerts.invalid.drop');
    expect(thresholdKey('js_errors', 'rise_pct', 100_000)).toBeNull();
    expect(thresholdKey('js_errors', 'rise_pct', 100_001)).toBe('alerts.invalid.rise');
  });

  it('builds the request, keeping only what the chosen measure uses', () => {
    const r = bodyOf(filled({ metric: 'event_count', eventName: ' purchase ', urlContains: '/x', environment: 'both' }));
    expect(r.body).toEqual({ name: 'Errors', enabled: true, metric: 'event_count', eventName: 'purchase', urlContains: null, environment: null, funnel: null, condition: 'above', threshold: 20, window: 'hour', emailUserIds: ['u1'] });
    expect(bodyOf(filled({ metric: 'pageviews', urlContains: ' /pricing ', eventName: 'x' })).body).toMatchObject({ eventName: null, urlContains: '/pricing' });
    expect(bodyOf(filled({ metric: 'pageviews', urlContains: '  ' })).body?.urlContains).toBeNull();
  });

  it('says which field is wrong, and needs at least one channel', () => {
    expect(bodyOf(filled({ name: '  ' })).errors).toEqual({ name: 'alerts.invalid.name' });
    expect(bodyOf(filled({ name: 'a\nb' })).errors?.name).toBe('alerts.invalid.name');
    expect(bodyOf(filled({ name: 'x'.repeat(101) })).errors?.name).toBe('alerts.invalid.name');
    expect(bodyOf(filled({ name: 'x'.repeat(100) })).body).toBeTruthy();
    expect(bodyOf(filled({ threshold: '' })).errors?.threshold).toBe('alerts.invalid.threshold');
    expect(bodyOf(filled({ metric: 'event_count', eventName: ' ' })).errors?.eventName).toBe('alerts.invalid.eventName');
    expect(bodyOf(filled({ metric: 'funnel_conversion' })).errors?.funnel).toBe('alerts.invalid.funnel');
    expect(bodyOf(filled({ emailUserIds: [] })).errors?.channels).toBe('alerts.invalid.channels');
    expect(bodyOf(filled({ emailUserIds: [], slackUrl: 'https://hooks.slack.com/x' })).body?.slackUrl).toBe('https://hooks.slack.com/x');
    expect(bodyOf(filled({ slackUrl: 'x'.repeat(501) })).errors?.slackUrl).toBe('alerts.invalid.url');
  });

  it('editing: a saved address counts as a channel and is kept unless taken off; taking it off is sent as an empty address', () => {
    const saved = rule({ emailUserIds: [], slack: { host: 'hooks.slack.com' } });
    const d = draftOf(saved);
    expect(bodyOf(d, saved).body).toBeTruthy();
    expect('slackUrl' in bodyOf(d, saved).body!).toBe(false);
    expect(bodyOf({ ...d, removeSlack: true }, saved).errors?.channels).toBe('alerts.invalid.channels');
    expect(bodyOf({ ...d, removeSlack: true, emailUserIds: ['u1'] }, saved).body?.slackUrl).toBe('');
    expect(bodyOf({ ...d, slackUrl: 'https://new.example/x', removeSlack: true }, saved).body?.slackUrl).toBe('https://new.example/x');
  });

  it('the draft of an existing alert gives back its fields, never a saved address', () => {
    const d = draftOf(rule({ metric: 'pageviews', urlContains: '/p', environment: null, threshold: 2.5, slack: { host: 'h' } }));
    expect(d).toMatchObject({ metric: 'pageviews', urlContains: '/p', environment: 'both', threshold: '2.5', slackUrl: '', webhookUrl: '' });
  });

  it('the live preview waits for a definition that can be measured', () => {
    expect(definitionOf(filled())).toMatchObject({ metric: 'js_errors', threshold: 20 });
    expect(definitionOf(filled({ threshold: 'x' }))).toBeNull();
    expect(definitionOf(filled({ metric: 'event_count' }))).toBeNull();
    expect(definitionOf(filled({ metric: 'funnel_conversion' }))).toBeNull();
    expect(definitionOf(filled({ metric: 'funnel_conversion', funnel: { steps: [{ event: 'a' }, { event: 'b' }] } }))?.funnel).toBeTruthy();
  });

  it('lists the funnels of the dashboards, with at least two steps', () => {
    const w = (id: string, type: string, steps: unknown) => ({ id, title: `W${id}`, type, params: { steps, windowSeconds: 600 } }) as never;
    const opts = funnelOptions([{ id: 'd1', name: 'Shop', updatedAt: '', widgets: [w('a', 'funnel', [{ event: 'cart' }, { event: 'paid' }]), w('b', 'funnel', [{ event: 'cart' }]), w('c', 'trends', [{}, {}]), w('d', 'funnel', undefined), { title: 'no id', type: 'funnel', params: { steps: [{ event: 'a' }, { event: 'b' }] } } as never] }]);
    expect(opts).toEqual([{ key: 'd1/a', label: 'Shop · Wa', funnel: { steps: [{ event: 'cart' }, { event: 'paid' }], windowSeconds: 600 } }]);
    expect(funnelOptions([])).toEqual([]);
  });

  it('a paused alert shows as paused whatever its last state', () => {
    expect(statusOf(rule({ enabled: false, state: 'firing' }))).toBe('paused');
    expect(statusOf(rule({ state: 'firing' }))).toBe('firing');
    expect(statusOf(rule({ state: 'unknown' }))).toBe('unknown');
  });

  it('maps the codes of the server to messages', () => {
    expect(reasonKey('http_503')).toEqual({ key: 'alerts.err.http', params: { code: '503' } });
    expect(reasonKey('blocked_address').key).toBe('alerts.err.blocked_address');
    expect(reasonKey('something-new').key).toBe('alerts.err.failed');
    expect(reasonKey(null).key).toBe('alerts.err.failed');
  });

  it('maps a refused save to a message and the field it belongs to', () => {
    const http = (status: number, error?: object) => new HttpErrorResponse({ status, error });
    expect(saveError(http(402)).key).toBe('alerts.err.module_required');
    expect(saveError(http(400, { reason: 'limit' })).key).toBe('alerts.err.limit');
    expect(saveError(http(400, { field: 'slackUrl', reason: 'blocked_address' }))).toEqual({ key: 'alerts.err.blocked_address', field: 'slackUrl' });
    expect(saveError(http(400, { field: 'webhookUrl', reason: 'https_required' }))).toEqual({ key: 'alerts.err.https_required', field: 'webhookUrl' });
    expect(saveError(http(400, { field: 'eventName' })).field).toBe('eventName');
    expect(saveError(http(400, { field: 'emailUserIds' })).field).toBe('channels');
    expect(saveError(http(500)).key).toBe('alerts.saveFailed');
    expect(saveError(new Error('x')).key).toBe('alerts.saveFailed');
  });
});
