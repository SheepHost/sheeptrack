import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { ConsentApi } from '../../core/api-product';
import { ProjectsApi } from '../../core/api';
import { I18n } from '../../core/i18n';
import { UnsavedChanges } from '../../core/unsaved';
import { Workspace } from '../../core/workspace';
import { OrganizationApi } from '../organization/organization.api';
import { SettingsRetention } from './settings-retention';

describe('SettingsRetention', () => {
  async function setup(project: object = {}, extended = false, exempt: boolean | 'error' = false) {
    const update = vi.fn(() => of({})), setExtendedReplay = vi.fn(() => of({}));
    TestBed.configureTestingModule({ providers: [
      provideRouter([]),
      { provide: Workspace, useValue: { project: signal({ id: 'p', retentionEventsDays: 365, retentionReplayDays: 30, retentionReplayExtendedDays: null, replayQuotaMonth: null, ...project }), org: signal({ id: 'o' }), isAdmin: () => true, can: () => true, refresh: async () => undefined } },
      { provide: ProjectsApi, useValue: { update, setExtendedReplay } },
      { provide: OrganizationApi, useValue: { modules: () => of({ modules: { extended_replay: extended } }) } },
      { provide: ConsentApi, useValue: { get: () => (exempt === 'error' ? throwError(() => new Error('x')) : of({ published: { version: 1, settings: { exempt_analytics: exempt } } })) } },
    ] });
    await TestBed.inject(I18n).ready;
    const f = TestBed.createComponent(SettingsRetention);
    f.detectChanges(); await f.whenStable(); f.detectChanges();
    const c = f.componentInstance as unknown as Record<'events' | 'replay' | 'quota' | 'ext', { set(v: string): void }> & { save(e: Event): void; apply(): Promise<void>; confirming(): boolean; lowered(): string[]; eventsError(): string };
    return { c, f, update, setExtendedReplay };
  }
  const submit = new Event('submit');

  it('a longer duration or another quota is saved at once', async () => {
    const { c, update } = await setup();
    c.events.set('400'); c.quota.set('10'); c.save(submit);
    expect(c.confirming()).toBe(false);
    expect(update).toHaveBeenCalledWith('p', { retentionEventsDays: 400, replayQuotaMonth: 10 });
  });

  it('a shorter duration asks first and saves only once confirmed', async () => {
    const { c, update } = await setup();
    c.events.set('30'); c.replay.set('60'); c.save(submit);
    expect(c.confirming()).toBe(true);
    expect(c.lowered()).toHaveLength(1);
    expect(c.lowered()[0]).toContain('365 → 30');
    expect(update).not.toHaveBeenCalled();
    await c.apply();
    expect(update).toHaveBeenCalledWith('p', { retentionEventsDays: 30, retentionReplayDays: 60 });
  });

  it('removing the extended replay duration goes down to the base one: it asks too', async () => {
    const { c, setExtendedReplay } = await setup({ retentionReplayExtendedDays: 200 }, true);
    c.ext.set(''); c.save(submit);
    expect(c.lowered()[0]).toContain('200 → 30');
    expect(setExtendedReplay).not.toHaveBeenCalled();
    await c.apply();
    expect(setExtendedReplay).toHaveBeenCalledWith('p', null);
  });

  it('an edit that is not valid yet still counts as unsaved', async () => {
    const { c } = await setup(), unsaved = TestBed.inject(UnsavedChanges);
    expect(unsaved.any()).toBe(false);
    c.events.set('0');
    expect(unsaved.any()).toBe(true);
    c.events.set('365');
    expect(unsaved.any()).toBe(false);
  });

  it('exempt measurement: above 760 days a longer duration is refused, the saved one is kept and explained', async () => {
    const { c, f, update } = await setup({ retentionEventsDays: 1000 }, false, true);
    const warn = () => (f.nativeElement as HTMLElement).querySelector('[data-testid="ret-exempt"]');
    expect(warn()?.textContent).toContain('1000');
    expect(warn()?.querySelector('a')).not.toBeNull();
    c.events.set('1001'); f.detectChanges();
    expect(c.eventsError()).toContain('760');
    c.save(submit);
    expect(update).not.toHaveBeenCalled();
    c.events.set('1000');
    expect(c.eventsError()).toBe('');
    c.events.set('760'); c.save(submit); await c.apply();
    expect(update).toHaveBeenCalledWith('p', { retentionEventsDays: 760 });
  });

  it('exempt measurement with 760 days or less: no warning, and up to 760 is fine', async () => {
    const { c, f } = await setup({ retentionEventsDays: 400 }, false, true);
    expect((f.nativeElement as HTMLElement).querySelector('[data-testid="ret-exempt"]')).toBeNull();
    c.events.set('760'); expect(c.eventsError()).toBe('');
    c.events.set('761'); expect(c.eventsError()).toContain('760');
  });

  it('exempt measurement off, or unknown (the call failed): no limit in the form, the server still checks', async () => {
    for (const exempt of [false, 'error'] as const) {
      const { c, f } = await setup({ retentionEventsDays: 1000 }, false, exempt);
      expect((f.nativeElement as HTMLElement).querySelector('[data-testid="ret-exempt"]')).toBeNull();
      c.events.set('3650'); expect(c.eventsError()).toBe('');
      TestBed.resetTestingModule();
    }
  });
});
