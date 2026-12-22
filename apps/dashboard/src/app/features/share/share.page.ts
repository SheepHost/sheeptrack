import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, resource, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { ObserveApi, SessionDetail, SessionRow } from '../../core/api-observe';
import { I18n } from '../../core/i18n';
import { ShareGrants } from '../../core/share-grants';
import { BackLink, Badge, Button, Column, EmptyState, Input, Logo, Skeleton, Table } from '../../ui';
import { countryName, fmtDuration, shortUrl, httpStatus, valueOf } from '../observe/format';
import { LoadError } from '../observe/load-error';
import { ReplaySource, SessionReplay } from '../sessions/session-replay';

/** Public read-only view behind a share token (UC7): one session, or the sessions of a project. No shell, no admin actions. */
@Component({
  selector: 'st-share-page',
  imports: [BackLink, Badge, Button, EmptyState, Input, Logo, LoadError, SessionReplay, Skeleton, Table],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="bar">
      <a class="brand" href="/"><st-logo [size]="24" /> <strong>SheepTrack</strong></a>
      <st-badge>{{ t('share.readOnly') }}</st-badge>
      @if (valueOf(info)?.expiresAt; as exp) { <span class="muted small">{{ t('share.expiresOn', { date: i18n.date(exp) }) }}</span> }
    </header>
    <main class="page">
      @if (invalid()) {
        <st-empty-state [title]="t('share.invalid')" [description]="t('share.invalidHint')" />
      } @else if (locked()) {
        <form class="card stack lock" (submit)="unlock($event)" novalidate data-testid="share-lock">
          <h1>{{ t('share.lock.title') }}</h1>
          <p class="muted">{{ t('share.lock.hint') }}</p>
          <st-input [label]="t('share.lock.password')" type="password" autocomplete="current-password" [required]="true" [(value)]="password" [maxlength]="128" [error]="lockError()" />
          <div class="row"><button st-button variant="primary" type="submit" [loading]="unlocking()" [disabled]="unlocking() || !password()">{{ t('share.lock.open') }}</button></div>
        </form>
      } @else if (info.error()) {
        <st-load-error (retry)="info.reload()" />
      } @else {
        <st-skeleton [loading]="!info.hasValue()" [lines]="8">
          @if (valueOf(info); as i) {
          <div class="body">
            @if (i.kind === 'replay' || sessionId()) {
              @if (sessionId()) { <st-back-link [link]="['/share', token()]" [label]="t('nav.sessions')" /> }
              <st-session-replay [source]="source()" [shared]="true" [at]="sessionId() ? null : at() ?? null" />
            } @else {
              <h1>{{ t('nav.sessions') }}</h1>
              @if (listError()) { <st-load-error (retry)="loadMore(true)" /> }
              <st-table [columns]="columns()" [rows]="rows()" [loading]="loading()" [clickable]="true" [caption]="t('nav.sessions')" [emptyTitle]="t('sessions.empty')" [stack]="true" (rowClick)="open($event)">
                <ng-template #stCell let-row let-col="col">
                  @if (col.key === 'replay') { @if (row.hasReplay) { <st-badge tone="primary">{{ t('sessions.replay') }}</st-badge> } } @else if (col.key === 'startedAt') { <span class="nw">{{ row.startedAt }}</span> } @else { {{ row[col.key] }} }
                </ng-template>
              </st-table>
              @if (next()) { <div class="row"><button st-button type="button" (click)="loadMore()" [loading]="loading()">{{ t('share.more') }}</button></div> }
            }
          </div>
          }
        </st-skeleton>
      }
    </main>
  `,
  styles: `
    :host { display: block; min-height: 100dvh; background: var(--bg); }
    /* minmax(0, 1fr), like the global .page: the column never grows to the table's width, the table scrolls (or stacks) inside */
    .body { display: grid; gap: var(--sp-4); grid-template-columns: minmax(0, 1fr); } .body > * { min-width: 0; }
    .nw { white-space: nowrap; }
    .lock { max-width: 28rem; margin: var(--sp-6) auto 0; } .lock h1 { font-size: 1.25rem; margin: 0; } .lock .row { display: flex; }
    /* Glass chrome pinned to the top: the list and the replay scroll under it (opaque under reduced transparency, through the tokens). */
    .bar { position: sticky; top: 0; z-index: 10; display: flex; align-items: center; gap: var(--sp-3); padding: var(--sp-3) max(var(--sp-5), calc((100% - 1120px) / 2 + var(--sp-5)));
      background: var(--glass-bg); -webkit-backdrop-filter: var(--glass-blur); backdrop-filter: var(--glass-blur); box-shadow: inset 0 -1px 0 var(--border), inset 0 1px 0 var(--glass-edge); }
    .brand { display: inline-flex; align-items: center; gap: var(--sp-2); color: var(--text); text-decoration: none; margin-right: auto; }
    .brand strong { font-weight: 600; letter-spacing: -0.01em; } /* wordmark: Inter 600, docs/brand/BRAND.md */
    @media (max-width: 720px) { .bar { padding-inline: var(--sp-4); flex-wrap: wrap; } }
  `,
})
export class SharePage {
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly valueOf = valueOf;
  private readonly api = inject(ObserveApi);
  private readonly router = inject(Router);
  /** Route params (parent params are inherited by the lazy child routes). */
  readonly token = input.required<string>();
  readonly sessionId = input<string>();
  /** `?at=` (ms from the start) chosen by the person who shared a replay link: the replay opens there. */
  readonly at = input<string>();
  private readonly grants = inject(ShareGrants);

  protected readonly info = resource({ params: () => this.token(), loader: ({ params }) => this.api.shareInfo(params) });
  protected readonly invalid = computed(() => [400, 404].includes(httpStatus(this.info.error()) ?? 0));
  /** The link asks for its password (401 password_required): nothing of it was sent, only the form is shown. */
  protected readonly locked = computed(() => httpStatus(this.info.error()) === 401);
  protected readonly password = signal('');
  protected readonly unlocking = signal(false);
  protected readonly lockError = signal('');

  protected async unlock(e: Event): Promise<void> {
    e.preventDefault();
    const token = this.token(), password = this.password();
    if (!password || this.unlocking()) return; // a second press while the check runs would spend a try for nothing
    this.unlocking.set(true); this.lockError.set('');
    try {
      await this.api.unlockShare(token, password);
      if (token !== this.token()) return;
      this.password.set('');
      this.info.reload();
    } catch (err) {
      if (token !== this.token()) return;
      const status = err instanceof HttpErrorResponse ? err.status : 0;
      if (status === 404) { this.info.reload(); return; } // revoked or expired meanwhile: the reload shows "not valid"
      const wait = err instanceof HttpErrorResponse ? Number(err.headers.get('Retry-After')) : 0;
      this.lockError.set(status === 401 ? this.t('share.lock.wrong') : status === 429 ? this.t('share.lock.tooMany', { n: Math.max(1, Math.ceil(wait / 60) || 15) }) : this.t('share.lock.failed'));
    } finally { this.unlocking.set(false); }
  }

  protected readonly source = computed<ReplaySource | null>(() => {
    const i = valueOf(this.info), token = this.token(), id = this.sessionId() ?? i?.session?.id;
    if (!i || !id) return null;
    return {
      // a replay link already carries the whole session detail (events, cut of a long session, replay status): no second round trip
      detail: () => (i.kind === 'replay' && i.session && i.events ? Promise.resolve(i as unknown as SessionDetail) : this.api.shareSession(token, id)),
      chunks: () => this.api.shareChunks(token, id), chunk: (seq) => this.api.shareChunk(token, id, seq),
    };
  });

  // ---- project links: session list, appended page by page ----
  protected readonly rowsData = signal<SessionRow[]>([]);
  protected readonly next = signal<string | null>(null);
  protected readonly loading = signal(false);
  protected readonly listError = signal(false);

  constructor() {
    // A grant kept from an earlier visit that the server no longer accepts (it expired): forget it, the form asks again.
    effect(() => { if (this.locked()) untracked(() => this.grants.clear(this.token())); });
    // first page once we know the link targets a project
    effect(() => { const i = valueOf(this.info); if (i?.kind === 'project') untracked(() => void this.loadMore(true)); });
  }

  protected async loadMore(first = false): Promise<void> {
    this.loading.set(true); this.listError.set(false);
    try {
      const page = await this.api.shareSessions(this.token(), { limit: 25, cursor: first ? undefined : this.next() ?? undefined });
      this.rowsData.update((r) => (first ? page.items : [...r, ...page.items]));
      this.next.set(page.nextCursor);
    } catch { this.listError.set(true); } finally { this.loading.set(false); }
  }

  protected readonly columns = computed<Column[]>(() => [
    { key: 'startedAt', label: this.t('sessions.col.started') }, { key: 'duration', label: this.t('sessions.col.duration'), num: true },
    { key: 'country', label: this.t('sessions.col.country') }, { key: 'page', label: this.t('sessions.col.page') }, { key: 'replay', label: '' },
  ]);
  protected readonly rows = computed(() => this.rowsData().map((s) => ({
    ...s, startedAt: this.i18n.date(s.startedAt), duration: fmtDuration(s.durationMs), country: countryName(s.country, this.i18n.lang()), page: shortUrl(s.entryUrl),
  })));
  protected open(row: { id: string }): void { void this.router.navigate(['/share', this.token(), 's', row.id]); }
}
