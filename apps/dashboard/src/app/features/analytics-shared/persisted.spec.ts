import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { persisted } from './analysis';

@Component({ template: '' })
class Host { readonly q = persisted('q', { a: 1 }); }

@Component({ template: '' })
class Stored { readonly q = persisted('q', { a: 1 }, 'test'); }

@Component({ template: '' })
class Checked { readonly q = persisted('q', { a: 1 }, 'test', (v) => { if (v.a > 100) throw new Error('bad'); return { a: Math.min(v.a, 10) }; }); }

describe('persisted()', () => {
  let router: Router, nav: ReturnType<typeof vi.spyOn>;
  beforeEach(async () => {
    TestBed.configureTestingModule({ providers: [provideRouter([{ path: 'x', component: Host }, { path: 'y', component: Stored }])] });
    router = TestBed.inject(Router);
    await router.navigateByUrl(`/x?q=${encodeURIComponent('{"a":2}')}`);
    vi.useFakeTimers();
    nav = vi.spyOn(router, 'navigate').mockResolvedValue(true);
  });
  afterEach(() => vi.useRealTimers());

  it('does not rewrite the URL on first render when it already holds the value', () => {
    const f = TestBed.createComponent(Host);
    expect(f.componentInstance.q()).toEqual({ a: 2 });
    TestBed.tick(); vi.advanceTimersByTime(1000);
    expect(nav).not.toHaveBeenCalled();
  });

  it('writes a change after the debounce, but not once the page is gone', () => {
    const f = TestBed.createComponent(Host);
    f.componentInstance.q.set({ a: 3 }); TestBed.tick(); vi.advanceTimersByTime(400);
    expect(nav).toHaveBeenCalledTimes(1);
    expect(nav.mock.calls[0][1]).toMatchObject({ queryParams: { q: '{"a":3}' } });
    f.componentInstance.q.set({ a: 4 }); TestBed.tick(); f.destroy(); vi.advanceTimersByTime(1000);
    expect(nav).toHaveBeenCalledTimes(1);
  });

  it('waits for an in-flight navigation instead of cancelling it', () => {
    const current = signal<object | null>({});
    vi.spyOn(router, 'currentNavigation').mockImplementation(() => current() as never);
    const f = TestBed.createComponent(Host);
    f.componentInstance.q.set({ a: 3 }); TestBed.tick(); vi.advanceTimersByTime(1000);
    expect(nav).not.toHaveBeenCalled();
    current.set(null); vi.advanceTimersByTime(100);
    expect(nav).toHaveBeenCalledTimes(1);
  });

  it('uses the defaults for a malformed link, and normalizes or rejects what it reads', async () => {
    for (const [raw, want] of [['{oops', { a: 1 }], ['[]', { a: 1 }], ['{"a":"x"}', { a: 1 }], ['{"a":50}', { a: 10 }], ['{"a":500}', { a: 1 }]] as const) {
      await router.navigateByUrl(`/y?q=${encodeURIComponent(raw)}`);
      expect(TestBed.createComponent(Checked).componentInstance.q()).toEqual(want);
    }
  });

  it('keeps the draft per project in localStorage and restores it when the URL has none', async () => {
    localStorage.removeItem('st.draft.test.p1');
    nav.mockRestore(); vi.useRealTimers();
    await router.navigateByUrl('/y?project=p1');
    const f = TestBed.createComponent(Stored);
    f.componentInstance.q.set({ a: 5 }); TestBed.tick();
    expect(localStorage.getItem('st.draft.test.p1')).toBe('{"a":5}');
    f.destroy();
    expect(TestBed.createComponent(Stored).componentInstance.q()).toEqual({ a: 5 });
    localStorage.removeItem('st.draft.test.p1');
  });
});
