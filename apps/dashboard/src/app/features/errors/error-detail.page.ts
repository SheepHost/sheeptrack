import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, resource, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Issue, ObserveApi } from '../../core/api-observe';
import { GlobalFilters } from '../../core/filters';
import { Workspace } from '../../core/workspace';
import { I18n } from '../../core/i18n';
import { Badge, Button, Skeleton, Toasts } from '../../ui';
import { fmtDuration, valueOf } from '../observe/format';
import { LoadError } from '../observe/load-error';
import { statusTone } from './errors.page';
import { canTransition, withStatus } from './errors.logic';
import { ProjectGate } from '../observe/project-gate';

/** Issue detail: de-obfuscated stack, occurrences, linked sessions (jump to the replay), resolve / ignore / reopen. */
@Component({
  selector: 'st-error-detail-page',
  imports: [ProjectGate, Badge, Button, LoadError, RouterLink, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <st-project-gate><div class="page">
      <a class="back small" routerLink="/errors" [queryParams]="global.params()">&larr; {{ t('nav.errors') }}</a>
      @if (detail.error()) {
        <st-load-error (retry)="detail.reload()" />
      } @else {
        <st-skeleton [loading]="!issue()" [lines]="8">
          @if (issue(); as i) {
          <div class="body">
            <div class="page-head">
              <div class="stack">
                <h1 class="title">{{ i.title }}</h1>
                <p class="meta small muted">
                  <st-badge [tone]="tone(i.status)">{{ t('errors.s.' + i.status) }}</st-badge>
                  <span class="num">{{ t('errors.occurrences', { n: num(i.count) }) }}</span>
                  <span>{{ t('errors.col.first') }} {{ i18n.date(i.firstSeen) }}</span>
                  <span>{{ t('errors.col.last') }} {{ i18n.date(i.lastSeen) }}</span>
                  @for (v of i.versions; track v) { <st-badge>{{ v }}</st-badge> }
                </p>
              </div>
              <div class="row actions" [class.pending]="busy()">
                @if (can('resolved')) { <button st-button variant="primary" type="button" (click)="change('resolved')">{{ t('errors.resolve') }}</button> }
                @if (can('ignored')) { <button st-button type="button" (click)="change('ignored')">{{ t('errors.ignore') }}</button> }
                @if (can('open')) { <button st-button type="button" (click)="change('open')">{{ t('errors.reopen') }}</button> }
              </div>
            </div>

            <section class="stack">
              <h2>{{ t('errors.recent') }}</h2>
              @for (o of (valueOf(detail)?.occurrences ?? []); track o.id) {
                <article class="card stack">
                  <header class="row between">
                    <span class="small muted">{{ i18n.date(o.ts) }} @if (o.release) { <st-badge>{{ o.release }}</st-badge> } @if (o.url) { <code class="url">{{ o.url }}</code> }</span>
                    @if (replayable(o.sessionId)) {
                      <a st-button size="sm" routerLink="/sessions/{{ o.sessionId }}" [queryParams]="replayParams(o.ts)">{{ t('errors.watch') }}</a>
                    }
                  </header>
                  @if (o.message) { <strong>{{ o.message }}</strong> }
                  @if (o.stack) {
                    <pre class="stack-trace" tabindex="0">{{ showRaw() || !o.stackResolved ? o.stack : o.stackResolved }}</pre>
                    @if (o.stackResolved) {
                      <button st-button size="sm" variant="ghost" type="button" (click)="showRaw.set(!showRaw())">{{ showRaw() ? t('errors.showResolved') : t('errors.showRaw') }}</button>
                    } @else {
                      <p class="small muted">{{ t('errors.noSourcemap') }}</p>
                    }
                  }
                </article>
              }
            </section>

            <section class="stack">
              <h2>{{ t('errors.sessions') }}</h2>
              <p class="muted small">{{ t('errors.sessionsHint') }}</p>
              @for (s of (valueOf(detail)?.sessions ?? []); track s.id) {
                <a class="card sess" routerLink="/sessions/{{ s.id }}" [queryParams]="s.hasReplay && s.errorAt ? replayParams(s.errorAt) : global.params()">
                  <code>{{ s.distinctId }}</code><span class="small muted">{{ i18n.date(s.startedAt) }}</span><span class="num small">{{ dur(s.durationMs) }}</span>
                  @if (s.occurrences) { <span class="small muted">{{ t('errors.occurrences', { n: num(s.occurrences) }) }}</span> }
                  @if (s.hasReplay) { <st-badge tone="primary">{{ t(s.errorAt ? 'errors.watchAtError' : 'sessions.replay') }}</st-badge> }
                </a>
              } @empty { <p class="muted small">{{ t('errors.noSessions') }}</p> }
            </section>
          </div>
          }
        </st-skeleton>
      }
    </div></st-project-gate>
  `,
  styles: `
    .page { grid-template-columns: minmax(0, 1fr); }
    .body { display: grid; gap: var(--sp-5); }
    .back { text-decoration: none; justify-self: start; } .title { overflow-wrap: anywhere; }
    .meta { display: flex; gap: var(--sp-3); align-items: center; flex-wrap: wrap; } .between { justify-content: space-between; }
    .actions { transition: opacity var(--dur-fast) var(--ease); } .actions.pending { opacity: 0.7; }
    .stack-trace { margin: 0; padding: var(--sp-3); background: var(--surface-2); border-radius: var(--r-control); overflow: auto; white-space: pre; max-height: 24rem; }
    .url { overflow-wrap: anywhere; word-break: break-all; }
    .sess { display: flex; gap: var(--sp-4); align-items: center; flex-wrap: wrap; text-decoration: none; color: inherit; } .sess:hover { background: var(--surface-2); }
  `,
})
export class ErrorDetailPage {
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly valueOf = valueOf;
  protected readonly global = inject(GlobalFilters);
  private readonly api = inject(ObserveApi);
  private readonly ws = inject(Workspace);
  private readonly toasts = inject(Toasts);
  protected readonly tone = statusTone;
  readonly id = input.required<string>();

  protected readonly detail = resource({
    params: () => { const p = this.global.value().project; return p ? { p, id: this.id() } : undefined; },
    loader: ({ params }) => this.api.issue(params.p, params.id),
  });
  /** Local copy so a status change shows at once (optimistic) and rolls back on failure. */
  protected readonly issue = signal<Issue | null>(null);
  protected readonly busy = signal(false);
  protected readonly showRaw = signal(false);
  private readonly replay = computed(() => new Set((valueOf(this.detail)?.sessions ?? []).filter((s) => s.hasReplay).map((s) => s.id)));

  // Also cleared while another issue (or project) loads: the old one must not stay on screen, nor be written over by a late status change.
  constructor() { effect(() => { const d = valueOf(this.detail); untracked(() => this.issue.set(d ? d.issue : null)); }); }

  protected can = (to: 'open' | 'resolved' | 'ignored') => { const i = this.issue(); return !!i && this.ws.canWrite() && canTransition(i.status, to); };
  protected replayable = (id: string | null) => !!id && this.replay().has(id);
  protected replayParams = (ts: string) => ({ ...this.global.params(), at: ts });
  protected dur = fmtDuration;
  protected num = (n: unknown) => this.i18n.number(Number(n));

  protected async change(to: 'open' | 'resolved' | 'ignored'): Promise<void> {
    const prev = this.issue(), p = this.global.value().project;
    if (!prev || !p) return;
    this.issue.set(withStatus(prev, to)); this.busy.set(true);
    try { const next = await this.api.setIssueStatus(p, prev.id, to); if (this.issue()?.id === prev.id) this.issue.set(next); } catch (e) {
      if (this.issue()?.id === prev.id) this.issue.set(prev);
      this.toasts.show(this.t(e instanceof HttpErrorResponse && e.status === 403 ? 'observe.forbidden' : 'observe.error'), 'error');
    } finally { this.busy.set(false); }
  }
}
