import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { ProjectsApi } from '../../core/api';
import { I18n } from '../../core/i18n';
import { warnOnUnsaved } from '../../core/unsaved';
import { Project, ProjectPatch } from '../../core/models';
import { Workspace } from '../../core/workspace';
import { Button, Input, Toasts } from '../../ui';
import { diffPatch, parseNumber } from './settings.logic';

/** "Data retention" section of Settings > Project: retention (days) and monthly replay quota (FR-PRJ-09). Saved on its own. */
@Component({
  selector: 'st-settings-retention',
  imports: [Button, Input],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <form class="card stack" (submit)="save($event)" novalidate aria-labelledby="ret-title">
      <h2 id="ret-title">{{ t('settings.dataRetention') }}</h2>
      <div class="grid2">
        <st-input [label]="t('settings.retEvents')" inputmode="numeric" [(value)]="events" [error]="daysError(events())" />
        <st-input [label]="t('settings.retReplay')" inputmode="numeric" [(value)]="replay" [error]="daysError(replay())" />
      </div>
      <p class="muted small">{{ t('settings.retHint') }}</p>
      <st-input [label]="t('settings.quotaLabel')" inputmode="numeric" [placeholder]="t('settings.unlimited')" [(value)]="quota" [error]="quotaError()" />
      <p class="muted small">{{ t('settings.quotaHint') }}</p>
      <div class="row bar">
        <button st-button variant="primary" type="submit" [loading]="busy()" [disabled]="!dirty() || !canEdit()">{{ t('settings.saveRetention') }}</button>
      </div>
    </form>
  `,
  styles: `
    :host { display: block; margin-top: var(--sp-5); } /* sibling of the settings form, outside the page grid gap */
    .grid2 { display: grid; gap: var(--sp-4); grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr)); align-items: start; }
    .bar { justify-content: flex-end; }
  `,
})
export class SettingsRetention {
  protected readonly ws = inject(Workspace);
  private readonly api = inject(ProjectsApi);
  private readonly toasts = inject(Toasts);
  protected readonly t = inject(I18n).t;
  protected readonly project = this.ws.project;
  protected readonly canEdit = this.ws.isAdmin;
  protected readonly events = signal('');
  protected readonly replay = signal('');
  protected readonly quota = signal('');
  protected readonly busy = signal(false);

  protected daysError(v: string): string { return parseNumber(v, 1, 3650, true) === null ? this.t('settings.daysInvalid') : ''; }
  protected readonly quotaError = computed(() => (!this.quota().trim() || parseNumber(this.quota(), 0, 1e9, true) !== null ? '' : this.t('settings.quotaInvalid')));

  private readonly patch = computed<ProjectPatch | null>(() => {
    const p = this.project(), e = parseNumber(this.events(), 1, 3650, true), r = parseNumber(this.replay(), 1, 3650, true);
    if (!p || e === null || r === null || this.quotaError()) return null;
    return diffPatch(p, { retentionEventsDays: e, retentionReplayDays: r, replayQuotaMonth: this.quota().trim() ? Number(this.quota()) : null });
  });
  protected readonly dirty = computed(() => !!this.patch() && Object.keys(this.patch()!).length > 0);

  constructor() {
    warnOnUnsaved(() => this.dirty());
    // Both sections of the page refresh the project on save: keep the other section's unsaved edits.
    let shown = '';
    effect(() => { const p = this.project(); if (p) untracked(() => { if (p.id !== shown || !this.dirty()) this.load(p); shown = p.id; }); }); }

  private load(p: Project): void {
    this.events.set(String(p.retentionEventsDays)); this.replay.set(String(p.retentionReplayDays)); this.quota.set(p.replayQuotaMonth === null ? '' : String(p.replayQuotaMonth));
  }

  protected async save(e: Event): Promise<void> {
    e.preventDefault();
    const p = this.project(), patch = this.patch();
    if (!p || !patch || !this.dirty() || this.busy()) return;
    this.busy.set(true);
    try { await firstValueFrom(this.api.update(p.id, patch)); await this.ws.refresh({ silent: true }); this.toasts.show(this.t('settings.saved'), 'success'); }
    catch { this.toasts.show(this.t('settings.saveFailed'), 'error'); } finally { this.busy.set(false); }
  }
}
