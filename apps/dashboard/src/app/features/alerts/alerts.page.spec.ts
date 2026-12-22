import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { AnalyticsApi } from '../../core/api-analytics';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { Toasts } from '../../ui';
import { Entitlements } from '../organization/entitlements';
import { AlertsPage } from './alerts.page';
import { AlertsApi } from './alerts.api';

async function setup(status: number) {
  const list = vi.fn(() => throwError(() => new HttpErrorResponse({ status })));
  TestBed.configureTestingModule({
    providers: [
      { provide: Workspace, useValue: { project: signal({ id: 'p1' }), canWrite: () => false } },
      { provide: AlertsApi, useValue: { list, recipients: () => of([]) } },
      { provide: AnalyticsApi, useValue: {} },
      { provide: Entitlements, useValue: { locked: () => false } },
      { provide: Toasts, useValue: { show: vi.fn() } },
    ],
  });
  TestBed.overrideComponent(AlertsPage, { set: { template: '', imports: [] } });
  await TestBed.inject(I18n).ready;
  const f = TestBed.createComponent(AlertsPage);
  f.detectChanges(); await f.whenStable();
  return { page: f.componentInstance as any, list };
}

describe('AlertsPage', () => {
  it('a role that may not read alerts gets an explanation, not a failure to retry, and the page stops asking', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const { page, list } = await setup(403);
      expect(page.forbidden()).toBe(true); expect(page.failed()).toBe(false);
      vi.advanceTimersByTime(600_000);
      expect(list).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });
  it('a server failure can be retried', async () => {
    const { page } = await setup(500);
    expect(page.failed()).toBe(true); expect(page.forbidden()).toBe(false);
  });
});
