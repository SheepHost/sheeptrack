import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { ProjectsApi } from '../../core/api';
import { ConsentApi } from '../../core/api-product';
import { I18n } from '../../core/i18n';
import { warnOnUnsaved } from '../../core/unsaved';
import { Project, ProjectPatch } from '../../core/models';
import { Workspace } from '../../core/workspace';
import { OrganizationApi } from '../organization/organization.api';
import { Button, ConfirmSheet, Input, Toasts } from '../../ui';
import { diffPatch, parseNumber } from './settings.logic';

/** Replay retention without the extended_replay module (apps/server/src/retention/replay-retention.ts) and the bounds of the module's duration. */
const BASE_REPLAY_MAX = 90, EXT_MIN = 91, EXT_MAX = 730;
/** Longest event retention with exempt measurement on (EXEMPT_MAX_EVENTS_DAYS in apps/server/src/consent/consent.lib.ts). */
const EXEMPT_MAX = 760;

/**
 * "Data retention" section of Settings > Project: retention (days), monthly replay quota (FR-PRJ-09) and, with the extended_replay module,
 * a longer replay duration. Saved on its own.
 */
@Component({
  selector: 'st-settings-retention',
  imports: [Button, ConfirmSheet, Input, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <form class="card stack" (submit)="save($event)" novalidate aria-labelledby="ret-title">
      <h2 id="ret-title">{{ t('settings.dataRetention') }}</h2>
      <div class="grid2">
        <st-input [label]="t('settings.retEvents')" inputmode="numeric" [(value)]="events" [error]="eventsError()" />
        <st-input [label]="t('settings.retReplay')" inputmode="numeric" [(value)]="replay" [error]="replayError()" />
      </div>
      <p class="muted small">{{ t('settings.retHint') }}</p>
      @if (exemptTooLong()) {
        <p class="notice small warn" role="status" data-testid="ret-exempt">{{ t('settings.retExemptWarn', { days: project()!.retentionEventsDays, max: exemptMax }) }}
          <a [routerLink]="['/settings/consent']">{{ t('settings.retExemptLink') }}</a></p>
      }
      @if (extOwned() === true) {
        <st-input [label]="t('settings.retExtended')" inputmode="numeric" [placeholder]="t('settings.retExtendedNone')" [(value)]="ext" [error]="extError()" />
        <p class="muted small">{{ t('settings.retExtendedHint') }}</p>
      } @else if (extOwned() === false) {
        <p class="muted small" data-testid="ext-locked">{{ t('settings.retExtendedLocked') }} <a [routerLink]="['/organization']" [queryParams]="{ tab: 'plan' }">{{ t('premium.cta') }}</a></p>
        @if (lapsed()) { <p class="muted small" data-testid="ext-lapsed">{{ t('settings.retExtendedLapsed', { days: lapsed()!, base: project()!.retentionReplayDays }) }}</p> }
      }
      <st-input [label]="t('settings.quotaLabel')" inputmode="numeric" [placeholder]="t('settings.unlimited')" [(value)]="quota" [error]="quotaError()" />
      <p class="muted small">{{ t('settings.quotaHint') }}</p>
      <div class="row bar">
        <button st-button variant="primary" type="submit" [loading]="busy()" [disabled]="!dirty() || !canEdit()">{{ t('settings.saveRetention') }}</button>
      </div>
    </form>
    <st-confirm-sheet [(open)]="confirming" [title]="t('settings.retLowerTitle')" [message]="t('settings.retLowerConfirm', { changes: lowered().join(', ') })"
      [danger]="true" [confirmLabel]="t('settings.saveRetention')" (confirmed)="apply()" />
  `,
  styles: `
    :host { display: block; }
    .grid2 { display: grid; gap: var(--sp-4); grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr)); align-items: start; }
    .bar { justify-content: flex-end; }
    .notice { padding: var(--sp-3); border-radius: var(--r-control); background: var(--surface-2); border: 1px solid var(--border); } .warn { color: var(--warning-text); }
  `,
})
export class SettingsRetention {
  protected readonly ws = inject(Workspace);
  private readonly api = inject(ProjectsApi);
  private readonly orgApi = inject(OrganizationApi);
  private readonly consentApi = inject(ConsentApi);
  private readonly toasts = inject(Toasts);
  protected readonly t = inject(I18n).t;
  protected readonly project = this.ws.project;
  /** Admin whose custom role (if any) kept manage_project. */
  protected readonly canEdit = computed(() => this.ws.isAdmin() && this.ws.can('manage_project'));
  protected readonly events = signal('');
  protected readonly replay = signal('');
  protected readonly quota = signal('');
  protected readonly ext = signal('');
  /** Whether the organization has the extended_replay module: null while unknown (loading, or the check failed: the server still enforces). */
  protected readonly extOwned = signal<boolean | null>(null);
  protected readonly busy = signal(false);

  protected readonly exemptMax = EXEMPT_MAX;
  /** Whether the published consent config turns exempt measurement on: null while unknown (the server still enforces the limit). */
  protected readonly exempt = signal<boolean | null>(null);
  /** Saved retention above the exempt limit: kept as it is (nothing is shortened behind the owner's back), but said. */
  protected readonly exemptTooLong = computed(() => this.exempt() === true && (this.project()?.retentionEventsDays ?? 0) > EXEMPT_MAX);
  /** 1..3650; with exempt measurement on, a longer value than the saved one is refused above 760 (the server does the same). */
  protected readonly eventsError = computed(() => {
    const v = parseNumber(this.events(), 1, 3650, true), p = this.project();
    if (v === null) return this.t('settings.daysInvalid');
    return this.exempt() === true && v > EXEMPT_MAX && v > (p?.retentionEventsDays ?? 0) ? this.t('settings.retExemptMax', { max: EXEMPT_MAX }) : '';
  });
  /** Replay days: 1..90, or the value already saved (a project from before the 90 days cap keeps its own, as the server keeps honouring it). */
  protected readonly replayError = computed(() => {
    const v = this.replay(), p = this.project();
    return parseNumber(v, 1, BASE_REPLAY_MAX, true) !== null || (!!p && v.trim() === String(p.retentionReplayDays)) ? '' : this.t('settings.replayDaysInvalid');
  });
  /** Extended duration: empty = none; otherwise a whole number of days in 91..730. */
  protected readonly extValue = computed<number | null | undefined>(() => (this.ext().trim() ? (parseNumber(this.ext(), EXT_MIN, EXT_MAX, true) ?? undefined) : null));
  protected readonly extError = computed(() => (this.extValue() === undefined ? this.t('settings.retExtendedInvalid') : ''));
  /** Days saved on the project while the module is not active: the base duration applies. */
  protected readonly lapsed = computed(() => { const p = this.project(); return p?.retentionReplayExtendedDays ? p.retentionReplayExtendedDays : null; });
  protected readonly quotaError = computed(() => (!this.quota().trim() || parseNumber(this.quota(), 0, 1e9, true) !== null ? '' : this.t('settings.quotaInvalid')));

  private readonly patch = computed<ProjectPatch | null>(() => {
    const p = this.project(), e = parseNumber(this.events(), 1, 3650, true), r = parseNumber(this.replay(), 1, 3650, true);
    if (!p || e === null || r === null || this.eventsError() || this.replayError() || this.quotaError()) return null;
    return diffPatch(p, { retentionEventsDays: e, retentionReplayDays: r, replayQuotaMonth: this.quota().trim() ? Number(this.quota()) : null });
  });
  private readonly patchDirty = computed(() => !!this.patch() && Object.keys(this.patch()!).length > 0);
  /** The extended duration is edited only when the module is there; it goes through its own route. */
  private readonly extDirty = computed(() => this.extOwned() === true && this.extValue() !== undefined && this.extValue() !== (this.project()?.retentionReplayExtendedDays ?? null));
  private readonly valid = computed(() => !!this.patch() && (this.extOwned() !== true || this.extValue() !== undefined));
  protected readonly dirty = computed(() => this.valid() && (this.patchDirty() || this.extDirty()));

  /** Durations that go down, as "label: before to after": what is older than the new one is deleted for good. */
  protected readonly lowered = computed<string[]>(() => {
    const p = this.project();
    if (!p || !this.dirty()) return [];
    const next = this.patch()!, before = p.retentionReplayExtendedDays ?? 0;
    const line = (key: string, from: number, to: number | string) => this.t('settings.retLowerLine', { label: this.t(key), from, to });
    return [
      ...(next.retentionEventsDays !== undefined && next.retentionEventsDays < p.retentionEventsDays ? [line('settings.retEvents', p.retentionEventsDays, next.retentionEventsDays)] : []),
      ...(next.retentionReplayDays !== undefined && next.retentionReplayDays < p.retentionReplayDays ? [line('settings.retReplay', p.retentionReplayDays, next.retentionReplayDays)] : []),
      ...(this.extDirty() && (this.extValue() ?? 0) < before ? [line('settings.retExtended', before, this.extValue() ?? next.retentionReplayDays ?? p.retentionReplayDays)] : []),
    ];
  });
  protected readonly confirming = signal(false);
  private readonly typed = computed(() => JSON.stringify([this.events(), this.replay(), this.quota(), this.ext()]));
  private readonly loaded = signal('');
  /** Something to lose: a valid change, or an edit that is not valid yet. */
  protected readonly changed = computed(() => !!this.project() && (this.valid() ? this.dirty() : this.typed() !== this.loaded()));

  constructor() {
    warnOnUnsaved(() => this.changed());
    // Both sections of the page refresh the project on save: keep the other section's unsaved edits.
    let shown = '';
    effect(() => { const p = this.project(); if (p) untracked(() => { if (p.id !== shown) void this.loadExempt(p.id); if (p.id !== shown || !this.changed()) this.load(p); shown = p.id; }); });
    let orgShown: string | null = null;
    effect(() => {
      const id = this.ws.org()?.id ?? null;
      untracked(() => { if (id && id !== orgShown) { orgShown = id; void this.loadModules(id); } });
    });
  }

  /** A failed check leaves the extended field out (null): the server answers 402 for a project that should not have it anyway. */
  private async loadModules(orgId: string): Promise<void> {
    this.extOwned.set(null);
    try {
      const m = await firstValueFrom(this.orgApi.modules(orgId));
      if (this.ws.org()?.id === orgId) this.extOwned.set(!!m.modules?.['extended_replay']);
    } catch { /* stays null */ }
  }

  /** Admins only can read the consent config, and only admins edit this section: a viewer or a failed call leaves it unknown. */
  private async loadExempt(projectId: string): Promise<void> {
    this.exempt.set(null);
    if (!this.canEdit()) return;
    try {
      const s = await firstValueFrom(this.consentApi.get(projectId));
      if (this.project()?.id === projectId) this.exempt.set((s.published as { settings?: { exempt_analytics?: boolean } } | null)?.settings?.exempt_analytics === true);
    } catch { /* stays null */ }
  }

  private load(p: Project): void {
    this.events.set(String(p.retentionEventsDays)); this.replay.set(String(p.retentionReplayDays)); this.quota.set(p.replayQuotaMonth === null ? '' : String(p.replayQuotaMonth));
    this.ext.set(p.retentionReplayExtendedDays ? String(p.retentionReplayExtendedDays) : '');
    this.loaded.set(this.typed());
  }

  /** Asks first when a duration goes down. */
  protected save(e: Event): void {
    e.preventDefault();
    if (!this.dirty() || this.busy()) return;
    if (this.lowered().length) this.confirming.set(true); else void this.apply();
  }

  protected async apply(): Promise<void> {
    const p = this.project(), patch = this.patch();
    if (!p || !patch || !this.dirty() || this.busy()) return;
    const ext = this.extDirty() ? this.extValue() : undefined; // undefined = leave it alone
    this.busy.set(true);
    try {
      if (Object.keys(patch).length) await firstValueFrom(this.api.update(p.id, patch));
      if (ext !== undefined) await firstValueFrom(this.api.setExtendedReplay(p.id, ext));
      await this.ws.refresh({ silent: true }); this.toasts.show(this.t('settings.saved'), 'success');
    } catch (err) {
      if (ext !== undefined) await this.ws.refresh({ silent: true }).catch(() => undefined); // the first call may have gone through
      const exemptRefused = err instanceof HttpErrorResponse && err.status === 400 && /exempt measurement/.test(String(err.error?.message ?? ''));
      this.toasts.show(exemptRefused ? this.t('settings.retExemptMax', { max: EXEMPT_MAX })
        : this.t(err instanceof HttpErrorResponse && err.status === 402 ? 'settings.retExtendedRefused' : 'settings.saveFailed'), 'error');
    } finally { this.busy.set(false); }
  }
}
