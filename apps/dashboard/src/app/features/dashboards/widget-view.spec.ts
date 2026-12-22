import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { WidgetView } from './widget-view';

type Inner = { labels(): string[]; series(): { values: (number | null)[] }[]; kind(): string };
async function view(type: string, result: object, params: object | null = null) {
  TestBed.configureTestingModule({ providers: [{ provide: Workspace, useValue: { project: signal({ id: 'p1', timezone: 'UTC' }) } }] });
  const i18n = TestBed.inject(I18n);
  await i18n.ready;
  const f = TestBed.createComponent(WidgetView);
  f.componentRef.setInput('type', type); f.componentRef.setInput('result', result); f.componentRef.setInput('params', params);
  f.detectChanges();
  return { el: f.nativeElement as HTMLElement, i18n, in: f.componentInstance as unknown as Inner };
}
const step = (index: number, event: string, count: number, first: number) => ({ index, event, optional: false, count, reached: count, conversionFromPrevious: null, conversionFromFirst: count / first, dropOff: 0, medianSecondsFromFirst: null });
const group = (first: number, last: number, breakdown?: string) => ({ ...(breakdown === undefined ? {} : { breakdown }), conversionRate: last / first, medianConversionSeconds: null, steps: [step(1, '$pageview', first, first), step(2, 'buy', last, first)] });
/** On one line, with plain spaces: French numbers and percentages carry non-breaking ones. */
const plain = (s: string) => s.replace(/\s+/g, ' ').trim();
const rows = (el: HTMLElement) => [...el.querySelectorAll('.bars li')].map((li) => plain(li.textContent!));

describe('WidgetView', () => {
  it('a funnel with a breakdown shows one named row per group, never the first group as if it were the whole', async () => {
    const { el, i18n } = await view('funnel', { groups: [group(50, 10, 'Safari'), group(40, 20, '(none)')] });
    const of = (n: number, total: number) => i18n.t('dashboards.converted', { n, total });
    expect(rows(el)).toEqual([`Safari${of(10, 50)} ${i18n.pct(0.2, 0)}`, `${i18n.t('insights.none')}${of(20, 40)} ${i18n.pct(0.5, 0)}`].map(plain));
  });
  it('a funnel without one shows its steps, page views named as in the editor', async () => {
    const { el, i18n } = await view('funnel', { groups: [group(50, 10)] });
    expect(rows(el)).toEqual([`1. ${i18n.t('ana.pageview')}50 ${i18n.pct(1, 0)}`, `2. buy10 ${i18n.pct(0.2, 0)}`].map(plain));
  });
  it('the retention curve stops at the last period a cohort has reached', async () => {
    const v = await view('retention', { period: 'day', periods: 4, cohorts: [{ date: '2026-12-01', size: 10, retained: [10, 4, null, null, null], rates: [] }] });
    expect(v.in.labels()).toEqual([0, 1].map((n) => v.i18n.t('retention.day', { n })));
    expect(v.in.series()[0].values).toEqual([100, 40]);
  });
  it('a trend is drawn the way it was saved, a line when the widget does not say', async () => {
    const r = { interval: 'day', buckets: [], series: [] };
    expect((await view('trends', r, { chart: 'bar' })).in.kind()).toBe('bar'); TestBed.resetTestingModule();
    expect((await view('trends', r, {})).in.kind()).toBe('line'); TestBed.resetTestingModule();
    expect((await view('trends', r, { chart: 'pie' })).in.kind()).toBe('line');
  });
});
