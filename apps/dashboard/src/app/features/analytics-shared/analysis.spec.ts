import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { HttpErrorResponse } from '@angular/common/http';
import { Observable, Subject, of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AnalyticsApi } from '../../core/api-analytics';
import { Filters, GlobalFilters, parseFilters } from '../../core/filters';
import { Workspace } from '../../core/workspace';
import { analysis, dayLabel, failureText, mergeDraft, persisted, runAnalysis } from './analysis';

const flush = () => TestBed.tick();

@Component({ template: '' })
class Host {
  readonly req = signal<{ p: string } | null>({ p: 'a' });
  readonly calls: Subject<string>[] = [];
  readonly a = analysis(() => this.req(), (r) => { const s = new Subject<string>(); this.calls.push(s); void r; return s as Observable<string>; }, 0);
}

describe('analysis()', () => {
  beforeEach(() => TestBed.configureTestingModule({}));

  it('tells an item that does not exist from a failure to retry, and forgets it with the next request', () => {
    const f = TestBed.createComponent(Host), h = f.componentInstance;
    flush();
    h.calls[0].error(new HttpErrorResponse({ status: 404 }));
    expect(h.a.missing()).toBe(true);
    h.req.set({ p: 'b' }); flush();
    expect(h.a.missing()).toBe(false);
    h.calls[1].error(new HttpErrorResponse({ status: 500 }));
    expect(h.a.missing()).toBe(false);
  });

  it('keeps the result when the same request fails (Retry does not flash empty), drops it when another request fails', () => {
    const f = TestBed.createComponent(Host), h = f.componentInstance;
    flush();
    h.calls[0].next('data A'); flush();
    expect(h.a.data()).toBe('data A');
    h.a.reload();
    h.calls[1].error(new HttpErrorResponse({ status: 500 }));
    expect(h.a.error()).not.toBeNull();
    expect(h.a.data()).toBe('data A');

    // another project: its failure must not leave the first project's numbers on screen
    h.req.set({ p: 'b' }); flush();
    h.calls[2].error(new HttpErrorResponse({ status: 500 }));
    expect(h.a.error()).not.toBeNull();
    expect(h.a.data()).toBeNull();
    expect(h.a.loading()).toBe(false);
  });

  it('a request that becomes null clears data, error and loading', () => {
    const f = TestBed.createComponent(Host), h = f.componentInstance;
    flush();
    h.calls[0].next('data A'); flush();
    h.req.set({ p: 'b' }); flush();           // new request in flight
    h.calls[1].error(new HttpErrorResponse({ status: 500 }));
    h.req.set(null); flush();
    expect(h.a.data()).toBeNull();
    expect(h.a.error()).toBeNull();
    expect(h.a.loading()).toBe(false);
  });

  it('unsubscribes from the call when the page is destroyed', () => {
    const f = TestBed.createComponent(Host), h = f.componentInstance;
    flush();
    expect(h.calls[0].observed).toBe(true);
    f.destroy();
    expect(h.calls[0].observed).toBe(false);
  });

  describe('debounce timer', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());
    it('does not fire after the page is destroyed', () => {
      @Component({ template: '' })
      class Debounced { readonly req = signal<number>(1); readonly seen: number[] = []; readonly a = analysis(() => this.req(), (r) => { this.seen.push(r); return of(r); }, 250); }
      const f = TestBed.createComponent(Debounced);
      flush();                                  // first run is immediate
      f.componentInstance.req.set(2); flush();  // debounced
      f.destroy();
      vi.advanceTimersByTime(1000);
      expect(f.componentInstance.seen).toEqual([1]);
    });
  });
});

describe('runAnalysis()', () => {
  const filters = signal<Filters>({ ...parseFilters({ range: '1h' }), project: 'p1' });
  const run = vi.fn((_p: string, _k: string, _b: object) => of('ok' as unknown));
  @Component({ template: '' })
  class Runner { readonly a = runAnalysis<unknown>('trends', (f) => ({ filters: f })); }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-25T12:00:00Z'));
    run.mockClear();
    TestBed.configureTestingModule({ providers: [
      { provide: Workspace, useValue: { project: () => ({ id: 'p1' }) } },
      { provide: GlobalFilters, useValue: { value: filters } },
      { provide: AnalyticsApi, useValue: { run } },
    ] });
  });
  afterEach(() => vi.useRealTimers());

  it('reload on the last hour asks for a relative window, so the server counts from its own clock at that time', () => {
    const f = TestBed.createComponent(Runner);
    flush();
    expect((run.mock.calls[0][2] as { filters: object }).filters).toEqual({ lastHours: 1 });
    vi.setSystemTime(new Date('2026-10-25T12:05:00Z'));
    f.componentInstance.a.reload();
    expect((run.mock.calls[1][2] as { filters: object }).filters).toEqual({ lastHours: 1 }); // no frozen dateFrom to go stale
  });
});

describe('mergeDraft() / persisted(): a draft read from a link or localStorage is untrusted', () => {
  const fallback = { steps: [{ event: 'a' }], order: 'strict', periods: 8, breakdown: '' };
  it('keeps well-formed fields and the defaults for the others', () => {
    expect(mergeDraft(fallback, { order: 'loose', periods: 12 })).toEqual({ ...fallback, order: 'loose', periods: 12 });
    expect(mergeDraft(fallback, { steps: [{ event: 'x' }, { event: 'y' }] }).steps).toHaveLength(2);
  });
  it('ignores something that is not an object (array, null, number, string)', () => {
    for (const bad of [[], [1, 2], null, 3, 'x', true]) expect(mergeDraft(fallback, bad)).toEqual(fallback);
  });
  it('replaces a field of the wrong kind by its default', () => {
    expect(mergeDraft(fallback, { steps: 'oops' }).steps).toEqual(fallback.steps);
    expect(mergeDraft(fallback, { steps: {} }).steps).toEqual(fallback.steps);
    expect(mergeDraft(fallback, { steps: [null] }).steps).toEqual(fallback.steps);
    expect(mergeDraft(fallback, { steps: [1] }).steps).toEqual(fallback.steps);
    expect(mergeDraft(fallback, { periods: '8', order: 3, breakdown: null })).toEqual(fallback);
  });
  it('does not let __proto__ through', () => {
    const merged = mergeDraft(fallback, JSON.parse('{"__proto__":{"polluted":true},"order":"loose"}')) as Record<string, unknown>;
    expect(merged['order']).toBe('loose');
    expect(Object.getPrototypeOf(merged)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
    expect(merged['polluted']).toBeUndefined();
  });

  @Component({ template: '' })
  class Host { readonly q = persisted('q', fallback); }
  for (const raw of ['[]', '{"steps":"x"}', '{"steps":[null]}', 'null', '12', '{broken']) {
    it(`a link with q=${raw} gives the defaults, not a draft that crashes the page`, async () => {
      TestBed.configureTestingModule({ providers: [provideRouter([{ path: 'x', component: Host }])] });
      await TestBed.inject(Router).navigateByUrl(`/x?q=${encodeURIComponent(raw)}`);
      expect(TestBed.createComponent(Host).componentInstance.q().steps).toEqual(fallback.steps);
    });
  }
});


describe('analysis() with a call that throws before returning', () => {
  @Component({ template: '' })
  class Throwing { readonly a = analysis(() => 1, () => { throw new Error('Invalid API path'); }, 0); }
  it('shows the error instead of breaking the effect', () => {
    const f = TestBed.createComponent(Throwing);
    expect(() => flush()).not.toThrow();
    expect(f.componentInstance.a.error()).toBe('Error: Invalid API path');
    expect(f.componentInstance.a.loading()).toBe(false);
  });
});

describe('failureText()', () => {
  const t = (k: string) => `<${k}>`;
  const text = (status: number, error?: object) => failureText(t, new HttpErrorResponse({ status, error, statusText: 'English' }));
  it('says why in the language of the page, and keeps the words of the server for a refused value only', () => {
    expect(text(403, { message: 'Insufficient role' })).toBe('<ana.err.forbidden>');
    expect([text(404, { message: 'Not Found' }), text(413), text(429), text(503), text(500, { message: 'Internal server error' }), text(502), text(0)])
      .toEqual(['missing', 'tooLarge', 'busy', 'busy', 'server', 'server', 'network'].map((k) => `<ana.err.${k}>`));
    expect(text(400, { message: ['a', 'b'] })).toBe('a, b');
    expect(text(409, { error: 'dashboard_changed', message: 'This dashboard was changed' })).toBe('<dashboards.conflict>');
    expect(text(409, { message: 'Other conflict' })).toBe('Other conflict');
    expect(failureText(t, new Error('boom'))).toBe('Error: boom');
  });
});

it('dayLabel writes a calendar day as it is, in any time zone', () => {
  expect(dayLabel('2026-12-07', 'fr')).toBe('7 déc. 2026');
  expect(dayLabel('2026-12-07T00:00:00', 'en')).toBe('Dec 7, 2026');
});
