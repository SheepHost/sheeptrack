import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { ProjectsApi } from '../../core/api';
import { I18n } from '../../core/i18n';
import { Project, ProjectPatch } from '../../core/models';
import { Workspace } from '../../core/workspace';
import { Button, EmptyState, Input, Skeleton, Toasts } from '../../ui';
import { diffPatch, parseNumber } from './settings.logic';

/** Retention (days) and monthly replay quota of the project (FR-PRJ-09). */
@Component({
  selector: 'st-settings-retention-page',
  imports: [Button, EmptyState, Input, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page">
      @if (!project() && !ws.loading()) {
        <st-empty-state [title]="t('settings.noProject')" [description]="t('settings.noProjectHint')" />
      } @else {
        <st-skeleton [loading]="ws.loading() && !project()" [lines]="5">
          <form class="stack" (submit)="save($event)" novalidate>
            <section class="card stack">
              <h2>{{ t('settings.retention') }}</h2>
              <div class="grid2">
                <st-input [label]="t('settings.retEvents')" inputmode="numeric" [(value)]="events" [error]="daysError(events())" />
                <st-input [label]="t('settings.retReplay')" inputmode="numeric" [(value)]="replay" [error]="daysError(replay())" />
              </div>
              <p class="muted small">{{ t('settings.retHint') }}</p>
            </section>
            <section class="card stack">
              <h2>{{ t('settings.quota') }}</h2>
              <st-input [label]="t('settings.quotaLabel')" inputmode="numeric" [placeholder]="t('settings.unlimited')" [(value)]="quota" [error]="quotaError()" />
              <p class="muted small">{{ t('settings.quotaHint') }}</p>
            </section>
            <div class="row bar">
              @if (!canEdit()) { <p class="muted small">{{ t('settings.readOnly') }}</p> }
              <button st-button variant="primary" type="submit" [loading]="busy()" [disabled]="!dirty() || !canEdit()">{{ t('settings.save') }}</button>
            </div>
          </form>
        </st-skeleton>
      }
    </div>
  `,
  styles: `
    .grid2 { display: grid; gap: var(--sp-3); grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr)); align-items: start; }
    .bar { justify-content: flex-end; }
  `,
})
export class SettingsRetentionPage {
  protected readonly ws = inject(Workspace);
  private readonly api = inject(ProjectsApi);
  private readonly toasts = inject(Toasts);
  protected readonly t = inject(I18n).t;
  protected readonly project = this.ws.project;
  protected readonly canEdit = computed(() => ['owner', 'admin'].includes(this.ws.org()?.role ?? ''));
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

  constructor() { effect(() => { const p = this.project(); if (p) untracked(() => this.load(p)); }); }

  private load(p: Project): void {
    this.events.set(String(p.retentionEventsDays)); this.replay.set(String(p.retentionReplayDays)); this.quota.set(p.replayQuotaMonth === null ? '' : String(p.replayQuotaMonth));
  }

  protected async save(e: Event): Promise<void> {
    e.preventDefault();
    const p = this.project(), patch = this.patch();
    if (!p || !patch || !this.dirty() || this.busy()) return;
    this.busy.set(true);
    try { await firstValueFrom(this.api.update(p.id, patch)); await this.ws.refresh(); this.toasts.show(this.t('settings.saved'), 'success'); }
    catch { this.toasts.show(this.t('settings.saveFailed'), 'error'); } finally { this.busy.set(false); }
  }
}
