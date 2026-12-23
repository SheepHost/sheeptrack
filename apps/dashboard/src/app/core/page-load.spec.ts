import { TestBed } from '@angular/core/testing';
import { NavigationError } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PageLoad } from './page-load';
import { store } from './storage';

const chunk = (url = '/p/1/funnels') => new NavigationError(1, url, new TypeError('Failed to fetch dynamically imported module: http://x/chunk-A.js'));

describe('PageLoad', () => {
  let page: PageLoad;
  let open: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    sessionStorage.clear();
    page = TestBed.inject(PageLoad);
    open = vi.fn();
    (page as unknown as { open: unknown }).open = open;
  });
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

  it('loads the page again once, at the address asked for', () => {
    page.handle(chunk());
    expect(open).toHaveBeenCalledExactlyOnceWith('/p/1/funnels');
    expect(page.failed()).toBe(false);
  });

  it('shows the message when the file is still missing after the reload, and the button tries again', () => {
    page.handle(chunk());
    page.handle(chunk('/p/1/flags'));
    expect(open).toHaveBeenCalledTimes(1);
    expect(page.failed()).toBe(true);
    page.retry();
    expect(open).toHaveBeenLastCalledWith('/p/1/flags');
  });

  it('reloads again for another update later on', () => {
    vi.useFakeTimers({ now: 1_000_000 });
    page.handle(chunk());
    vi.setSystemTime(1_000_000 + 30_000);
    page.handle(chunk());
    expect(open).toHaveBeenCalledTimes(1);
    vi.setSystemTime(1_000_000 + 60_001);
    page.handle(chunk());
    expect(open).toHaveBeenCalledTimes(2);
  });

  it.each([
    'error loading dynamically imported module: http://x/chunk-A.js',
    'Importing a module script failed.',
    "'text/html' is not a valid JavaScript MIME type.",
  ])('knows the wording of the other browsers: %s', (message) => {
    page.handle(new NavigationError(1, '/', new TypeError(message)));
    expect(open).toHaveBeenCalledTimes(1);
  });

  it.each([new Error('Cannot match any routes'), undefined, 'boom'])('leaves other errors alone: %s', (error) => {
    page.handle(new NavigationError(1, '/', error));
    expect(open).not.toHaveBeenCalled();
    expect(page.failed()).toBe(false);
  });

  it('does not reload when session storage is blocked or the browser is offline', () => {
    vi.spyOn(store, 'session').mockReturnValue(null);
    page.handle(chunk());
    vi.restoreAllMocks();
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    sessionStorage.clear();
    page.handle(chunk());
    expect(open).not.toHaveBeenCalled();
    expect(page.failed()).toBe(true);
  });
});
