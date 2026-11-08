import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { persisted } from './analysis';

@Component({ template: '' })
class Host { readonly q = persisted('q', { a: 1 }); }

describe('persisted()', () => {
  let router: Router, nav: ReturnType<typeof vi.spyOn>;
  beforeEach(async () => {
    TestBed.configureTestingModule({ providers: [provideRouter([{ path: 'x', component: Host }])] });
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
});
