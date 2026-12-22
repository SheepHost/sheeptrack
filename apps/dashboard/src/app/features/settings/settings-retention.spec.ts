import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { ProjectsApi } from '../../core/api';
import { I18n } from '../../core/i18n';
import { UnsavedChanges } from '../../core/unsaved';
import { Workspace } from '../../core/workspace';
import { OrganizationApi } from '../organization/organization.api';
import { SettingsRetention } from './settings-retention';

describe('SettingsRetention', () => {
  async function setup(project: object = {}, extended = false) {
    const update = vi.fn(() => of({})), setExtendedReplay = vi.fn(() => of({}));
    TestBed.configureTestingModule({ providers: [
      provideRouter([]),
      { provide: Workspace, useValue: { project: signal({ id: 'p', retentionEventsDays: 365, retentionReplayDays: 30, retentionReplayExtendedDays: null, replayQuotaMonth: null, ...project }), org: signal({ id: 'o' }), isAdmin: () => true, can: () => true, refresh: async () => undefined } },
      { provide: ProjectsApi, useValue: { update, setExtendedReplay } },
      { provide: OrganizationApi, useValue: { modules: () => of({ modules: { extended_replay: extended } }) } },
    ] });
    await TestBed.inject(I18n).ready;
    const f = TestBed.createComponent(SettingsRetention);
    f.detectChanges(); await f.whenStable(); f.detectChanges();
    const c = f.componentInstance as unknown as Record<'events' | 'replay' | 'quota' | 'ext', { set(v: string): void }> & { save(e: Event): void; apply(): Promise<void>; confirming(): boolean; lowered(): string[] };
    return { c, update, setExtendedReplay };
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
});
