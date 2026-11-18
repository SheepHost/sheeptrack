import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { ObserveApi, SessionDetail, ShareLink } from '../../core/api-observe';
import { GlobalFilters } from '../../core/filters';
import { Workspace } from '../../core/workspace';
import { I18n } from '../../core/i18n';
import { Badge, Button, ConfirmSheet, Input, Select, Sheet, Toasts } from '../../ui';
import { countryName, fmtDuration } from '../observe/format';
import { ReplaySource, SessionReplay } from './session-replay';
import { SessionAiSummary } from './session-ai-summary';
import { Segment } from './player-protocol';
import { ProjectGate } from '../observe/project-gate';

/** Session page: header, sandboxed player with timeline, share link and deletion. */
@Component({
  selector: 'st-session-player-page',
  imports: [ProjectGate, Badge, Button, ConfirmSheet, Input, RouterLink, Select, SessionAiSummary, SessionReplay, Sheet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <st-project-gate><div class="page">
      <a class="back small" routerLink="/sessions" [queryParams]="filters.params()">&larr; {{ t('nav.sessions') }}</a>
      <div class="page-head">
        <div class="stack">
          <h1>{{ t('sessions.player') }}</h1>
          @if (detail(); as d) {
            <p class="meta muted small">
              <code>{{ d.session.distinctId }}</code>
              <span>{{ i18n.date(d.session.startedAt) }}</span>
              <span class="num">{{ duration(d) }}</span>
              @if (d.session.country) { <span>{{ country(d) }}</span> }
              @if (d.session.platform) { <st-badge>{{ d.session.platform }}{{ d.session.os ? ' / ' + d.session.os : '' }}</st-badge> }
              @if (d.session.appVersion) { <st-badge>{{ d.session.appVersion }}</st-badge> }
              @if (d.session.errorCount) { <st-badge tone="danger">{{ t('sessions.nErrors', { n: d.session.errorCount }) }}</st-badge> }
            </p>
          }
        </div>
        <div class="row">
          @if (ws.canWrite()) { <button st-button type="button" (click)="shareOpen.set(true)" [disabled]="!detail()">{{ t('sessions.share') }}</button> }
          @if (ws.isAdmin()) { <button st-button variant="danger" type="button" (click)="deleteOpen.set(true)" [disabled]="!detail()">{{ t('sessions.delete') }}</button> }
        </div>
      </div>
      <st-session-replay #replay [source]="source()" [at]="at() ?? null" [segments]="segments()" (loaded)="detail.set($event)" />
      <st-session-ai-summary [project]="filters.value().project" [sessionId]="id()" [canGenerate]="ws.canWrite()" (seek)="replay.seekTo($event)" (segments)="segments.set($event)" />
    </div></st-project-gate>

    <st-sheet [(open)]="shareOpen" [title]="t('sessions.share')">
      <div class="stack">
        <p class="small muted">{{ t('sessions.shareHint') }}</p>
        <st-select [options]="expiryOptions" [(value)]="expiry" [label]="t('sessions.shareExpiry')" />
        @if (link(); as l) {
          <st-input [label]="t('sessions.shareLink')" [value]="l.url" />
          <p class="small muted">{{ t('sessions.shareCreated') }}</p>
        }
      </div>
      <ng-container sheet-actions>
        @if (link(); as l) {
          <button st-button variant="primary" type="button" (click)="toasts.copy(l.url, 'sessions.copied')">{{ t('sessions.copy') }}</button>
        } @else {
          <button st-button variant="primary" type="button" [loading]="busy()" (click)="createLink()">{{ t('sessions.shareCreate') }}</button>
        }
      </ng-container>
    </st-sheet>

    <st-confirm-sheet [(open)]="deleteOpen" [title]="t('sessions.delete')" [message]="t('sessions.deleteConfirm')" [confirmLabel]="t('sessions.delete')" [danger]="true" (confirmed)="remove()" />
  `,
  styles: `
    .page { grid-template-columns: minmax(0, 1fr); }
    .back { text-decoration: none; justify-self: start; } .meta { display: flex; gap: var(--sp-3); align-items: center; flex-wrap: wrap; }
  `,
})
export class SessionPlayerPage {
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly filters = inject(GlobalFilters);
  private readonly api = inject(ObserveApi);
  protected readonly ws = inject(Workspace);
  private readonly router = inject(Router);
  protected readonly toasts = inject(Toasts);

  /** Route param `:id` and optional `?at=` (event timestamp or ms offset), bound by withComponentInputBinding. */
  readonly id = input.required<string>();
  readonly at = input<string>();

  protected readonly detail = signal<SessionDetail | null>(null);
  /** Phases of the AI summary, drawn on the player track. */
  protected readonly segments = signal<Segment[]>([]);
  protected readonly source = computed<ReplaySource | null>(() => {
    const p = this.filters.value().project, id = this.id();
    return p ? { detail: () => this.api.session(p, id), chunks: () => this.api.chunks(p, id), chunk: (seq) => this.api.chunk(p, id, seq) } : null;
  });

  protected duration = (d: SessionDetail) => fmtDuration(d.session.durationMs);
  protected country = (d: SessionDetail) => countryName(d.session.country, this.i18n.lang());

  protected readonly shareOpen = signal(false);
  protected readonly deleteOpen = signal(false);
  protected readonly expiry = signal('7');
  protected readonly busy = signal(false);
  protected readonly link = signal<ShareLink | null>(null);
  protected readonly expiryOptions = ['1', '7', '30'].map((d) => ({ value: d, label: this.t('sessions.days', { n: d }) }));

  protected async createLink(): Promise<void> {
    const p = this.filters.value().project;
    if (!p) return;
    this.busy.set(true);
    try { this.link.set(await this.api.createShare(p, this.id(), Number(this.expiry()))); } catch (e) { this.fail(e); } finally { this.busy.set(false); }
  }

  protected async remove(): Promise<void> {
    const p = this.filters.value().project;
    if (!p) return;
    try {
      await this.api.deleteSession(p, this.id());
      this.toasts.show(this.t('sessions.deleted'), 'success');
      void this.router.navigate(['/sessions'], { queryParams: this.filters.params() });
    } catch (e) { this.fail(e); }
  }

  private fail(e: unknown): void { this.toasts.show(this.t(e instanceof HttpErrorResponse && e.status === 403 ? 'observe.forbidden' : 'observe.error'), 'error'); }
}
