import { WritableSignal, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { ProjectsApi } from '../../core/api';
import { AnalyticsApi } from '../../core/api-analytics';
import { Auth } from '../../core/auth';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { Toasts } from '../../ui/toast';
import { SettingsApi } from '../settings/settings.api';
import { ProjectsPage } from './projects.page';

async function setup(listedAfterRefresh: boolean) {
  const projects = signal<{ id: string; organizationId: string }[]>([{ id: 'old', organizationId: 'o1' }]);
  const ws = {
    org: signal({ id: 'o1', role: 'owner' }), projects, loading: signal(false),
    refresh: vi.fn(async () => { if (listedAfterRefresh) projects.update((l) => [...l, { id: 'new', organizationId: 'o1' }]); }),
  };
  const router = { navigate: vi.fn(async () => true) };
  const toasts = { show: vi.fn() };
  TestBed.configureTestingModule({
    providers: [
      { provide: Workspace, useValue: ws },
      { provide: Auth, useValue: { sessionOrg: () => 'o1' } },
      { provide: ProjectsApi, useValue: { create: vi.fn(() => of({ id: 'new', organizationId: 'o1', name: 'Site', allowedOrigins: [] })) } },
      { provide: AnalyticsApi, useValue: { createDashboard: vi.fn(() => of({})) } },
      { provide: SettingsApi, useValue: { events: () => of([]) } },
      { provide: GlobalFilters, useValue: { value: signal({ org: 'o1', project: 'old' }), params: () => ({}) } },
      { provide: Router, useValue: router },
      { provide: ActivatedRoute, useValue: { queryParamMap: of(convertToParamMap({})) } },
      { provide: Toasts, useValue: toasts },
    ],
  });
  TestBed.overrideComponent(ProjectsPage, { set: { template: '', imports: [] } });
  const i18n = TestBed.inject(I18n);
  await i18n.ready;
  const f = TestBed.createComponent(ProjectsPage);
  f.detectChanges();
  const page = f.componentInstance as unknown as { name: WritableSignal<string>; creating: WritableSignal<boolean>; create(e: Event): Promise<void> };
  page.name.set('Site');
  return { page, ws, router, toasts, i18n };
}

describe('ProjectsPage.create', () => {
  it('opens the install page of the new project once the reloaded list contains it', async () => {
    const { page, ws, router, toasts, i18n } = await setup(true);
    await page.create(new Event('submit'));
    expect(ws.refresh).toHaveBeenCalledTimes(1);
    expect(router.navigate).toHaveBeenCalledWith(['/settings/install'], { queryParams: { org: 'o1', project: 'new' }, queryParamsHandling: 'merge' });
    expect(toasts.show).toHaveBeenCalledWith(i18n.t('projects.created.toast'), 'success');
  });

  it('does not navigate (it would land on ANOTHER project) when the reload failed silently: it says so instead', async () => {
    const { page, ws, router, toasts, i18n } = await setup(false);
    await page.create(new Event('submit'));
    expect(ws.refresh).toHaveBeenCalledTimes(1);
    expect(router.navigate).not.toHaveBeenCalled();
    expect(toasts.show).toHaveBeenCalledTimes(1);
    expect(toasts.show).toHaveBeenCalledWith(i18n.t('projects.created.stale'), 'error');
    expect(i18n.t('projects.created.stale')).not.toBe('projects.created.stale'); // the key exists in the current language
    expect(page.name()).toBe(''); // created: the form is cleared, a second submit would create a duplicate
    expect(page.creating()).toBe(false);
  });
});
