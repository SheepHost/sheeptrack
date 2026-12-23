import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, input, resource, signal, untracked, viewChild } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { ObserveApi, Playlist, SessionComment, SessionDetail, ShareLink } from '../../core/api-observe';
import { Auth } from '../../core/auth';
import { GlobalFilters } from '../../core/filters';
import { Workspace } from '../../core/workspace';
import { I18n } from '../../core/i18n';
import { BackLink, Button, ConfirmSheet, Icon, Input, Select, Sheet, Toasts, Toggle } from '../../ui';
import { Ellipsis } from 'lucide-angular';
import { valueOf } from '../observe/format';
import { backQuery, listReturn } from './list-return';
import { PLAYLIST_NAME_MAX } from './sessions.logic';
import { QUEUE_NAV_STATE, ReplayQueue, isQueueNavigation } from './replay-queue';
import { SessionComments } from './session-comments';
import { ReplaySource, SessionReplay } from './session-replay';
import { ProjectGate } from '../observe/project-gate';
import { PremiumGate } from '../organization/premium-gate';
import { Entitlements } from '../organization/entitlements';
import { SessionAiSummary } from './session-ai-summary';
import { clock, shareUrl, ticketText } from './story.text';

/** Same bounds as the server (share-links/dto.ts). */
export const SHARE_PASSWORD_MIN = 8;
export const SHARE_PASSWORD_MAX = 128;

/** Session page: header, sandboxed player with timeline, share link and deletion. */
@Component({
  selector: 'st-session-player-page',
  imports: [RouterLink, PremiumGate, ProjectGate, SessionAiSummary, BackLink, Button, ConfirmSheet, Icon, Input, Select, SessionComments, SessionReplay, Sheet, Toggle],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <st-project-gate capability="view_replays">@if (ws.can('view_replays')) {<div class="page">
      <st-back-link link="/sessions" [query]="backParams()" [label]="t('nav.sessions')" />
      <st-session-replay #replay [source]="source()" [live]="live()" [at]="at() ?? null" [comments]="comments()" [autoplay]="chained()" [aiTab]="true" (loaded)="onLoaded($event)" (ended)="onEnded()">
        <ng-container replay-actions>
          @if (hasNext()) { <button st-button type="button" (click)="playNext(false)">{{ t('sessions.nextSession') }} &rarr;</button> }
          @if (ws.canWrite() && ws.can('view_personal_data')) { <button st-button type="button" (click)="openShare()" [disabled]="!detail()">{{ t('sessions.share') }}</button> }
          <button st-button size="icon" type="button" class="more-btn" popovertarget="st-replay-more" [attr.aria-label]="t('sessions.moreActions')" [title]="t('sessions.moreActions')">
            <st-icon [icon]="moreIcon" [size]="18" />
          </button>
          <div id="st-replay-more" class="menu-pop" popover role="group" [attr.aria-label]="t('sessions.moreActions')">
            @if (ws.canWrite()) { <button type="button" class="mi" (click)="closeMenu(); openCollections()" [disabled]="!detail()">{{ t('playlists.addTo') }}</button> }
            <div class="mi toggle"><span aria-hidden="true">{{ t('sessions.autoplay') }}</span><st-toggle [checked]="queue.autoplay()" (checkedChange)="queue.setAutoplay($event)" [label]="t('sessions.autoplay')" /></div>
            @if (ws.isAdmin()) { <button type="button" class="mi danger" (click)="closeMenu(); deleteOpen.set(true)" [disabled]="!detail()">{{ t('sessions.deleteSession') }}</button> }
          </div>
        </ng-container>
        @if (liveLocked()) {
          <p replay-live class="live-locked small">{{ t('sessions.live.locked') }} @if (ent.hosted()) { {{ t('sessions.live.lockedPlan') }} <a [routerLink]="['/organization']" [queryParams]="{ tab: 'plan' }">{{ t('premium.cta') }}</a> } @else { {{ t(ent.license()?.status === 'expired' ? 'premium.licenceExpired' : 'premium.licence') }} }</p>
        }
        <st-session-comments replay-notes [comments]="comments()" [time]="replay.time()" [canWrite]="ws.canWrite()" [isAdmin]="ws.isAdmin()" [userId]="auth.user()?.id ?? null"
          [busy]="commentBusy()" (seek)="replay.seek($event)" (add)="addComment($event)" (remove)="removeComment($event)" />
        <st-premium-gate replay-ai module="ai_replay">
          <!-- Projected content is created by this page even when the gate hides it: only build (and fetch) the summary once the module is known to be on. -->
          @if (aiOn()) { <st-session-ai-summary [project]="filters.value().project" [sessionId]="id()" [canGenerate]="ws.canWrite()" (seek)="replay.seekTo($event)" /> }
        </st-premium-gate>
      </st-session-replay>
    </div>}</st-project-gate>

    <st-sheet [(open)]="shareOpen" [title]="t('sessions.share')">
      <div class="stack">
        <p class="small muted">{{ t('sessions.shareHint') }}</p>
        @if (link(); as l) {
          <st-input [label]="t('sessions.shareLink')" [value]="linkUrl()" />
          <p class="small muted">{{ t('sessions.shareCreated') }}</p>
          @if (l.hasPassword) { <p class="small muted" data-testid="share-password-note">{{ t('sessions.sharePasswordNote') }}</p> }
          <button st-button type="button" (click)="copyTicket()" data-testid="share-ticket">{{ t('sessions.shareTicket') }}</button>
          <p class="small muted">{{ t('sessions.shareTicketHint') }}</p>
        } @else {
          <st-select [options]="expiryOptions" [(value)]="expiry" [label]="t('sessions.shareExpiry')" />
          @if (shareAt() >= 1000) {
            <label class="row opt"><st-toggle [(checked)]="startHere" [label]="t('sessions.shareStartAt', { time: shareAtText() })" /> <span>{{ t('sessions.shareStartAt', { time: shareAtText() }) }}</span></label>
          }
          <label class="row opt"><st-toggle [(checked)]="protect" [label]="t('sessions.sharePassword')" /> <span>{{ t('sessions.sharePassword') }}</span></label>
          @if (protect()) {
            <st-input [label]="t('sessions.sharePasswordLabel')" type="password" autocomplete="new-password" [required]="true" [(value)]="sharePassword" [maxlength]="passwordMax" [error]="passwordError()" />
            <p class="small muted">{{ t('sessions.sharePasswordHint', { n: passwordMin }) }}</p>
          }
        }
      </div>
      <ng-container sheet-actions>
        @if (link(); as l) {
          <button st-button type="button" (click)="link.set(null)">{{ t('sessions.shareAnother') }}</button>
          <button st-button variant="primary" type="button" (click)="toasts.copy(linkUrl(), 'sessions.copied')">{{ t('sessions.copy') }}</button>
        } @else {
          <button st-button variant="primary" type="button" [loading]="busy()" (click)="createLink()">{{ t('sessions.shareCreate') }}</button>
        }
      </ng-container>
    </st-sheet>

    <st-sheet [(open)]="collectionsOpen" [title]="t('playlists.addTo')">
      <div class="stack">
        @if (collections.hasValue()) {
          @for (c of collectionList(); track c.id) {
            <label class="row coll"><st-toggle [checked]="!!c.contains" (checkedChange)="toggleCollection(c, $event)" [label]="c.name" [busy]="pending().has(c.id)" [disabled]="pending().has(c.id)" /> <span>{{ c.name }}</span></label>
          } @empty {
            <p class="small muted">{{ t('playlists.noCollection') }}</p>
          }
        }
        <form class="row new" (submit)="createCollection($event)">
          <st-input [label]="t('playlists.newCollection')" [(value)]="newName" [maxlength]="nameMax" />
          <button st-button type="submit" [disabled]="!newName().trim()" [loading]="busy()">{{ t('playlists.create') }}</button>
        </form>
      </div>
    </st-sheet>

    <st-confirm-sheet [(open)]="deleteOpen" [title]="t('sessions.delete')" [message]="t('sessions.deleteConfirm')" [confirmLabel]="t('sessions.delete')" [danger]="true" (confirmed)="remove()" />
  `,
  styles: `
    .page { grid-template-columns: minmax(0, 1fr); }
    .live-locked { margin: 0; color: var(--text-2); }
    .new { align-items: end; } .new st-input { flex: 1; }
    .opt { flex-wrap: nowrap; min-height: var(--hit); } .opt span { min-width: 0; overflow-wrap: anywhere; }
    .coll { flex-wrap: nowrap; min-height: var(--hit); } .coll span { min-width: 0; overflow-wrap: anywhere; }
    .more-btn { anchor-name: --st-replay-more; }
    /* Top layer (native popover: Escape and a click outside close it), under the button where anchor positioning exists. */
    .menu-pop:not(:popover-open) { display: none; }
    .menu-pop { position-anchor: --st-replay-more; top: calc(anchor(bottom) + var(--sp-1)); right: anchor(right); left: auto; position-try-fallbacks: flip-inline;
      margin: 0; width: 240px; display: grid; gap: 2px; padding: var(--sp-1); border: 1px solid var(--border); border-radius: var(--r-card); background: var(--surface); color: var(--text); box-shadow: var(--elev-2); }
    .mi { display: flex; align-items: center; min-height: var(--hit); padding: var(--sp-1) var(--sp-3); border: 0; border-radius: var(--r-control); background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; }
    button.mi:hover, button.mi:focus-visible { background: var(--surface-2); } button.mi:disabled { opacity: .5; cursor: default; }
    .mi.danger { color: var(--danger-text); }
    .mi.toggle { justify-content: space-between; gap: var(--sp-3); cursor: default; }
  `,
})
export class SessionPlayerPage {
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly filters = inject(GlobalFilters);
  /** Back to the list as it was left (filters, sort, collection), when it was opened from the same project; the global filters (period...) are today's. */
  protected readonly backParams = computed(() => {
    const r = listReturn(), project = this.filters.value().project;
    return r && r.project === project ? backQuery(this.router.parseUrl(r.url).queryParams, this.filters.value()) : this.filters.params();
  });
  private readonly api = inject(ObserveApi);
  protected readonly ws = inject(Workspace);
  protected readonly ent = inject(Entitlements);
  /** Module ai_replay usable (or its check failed: the server then decides). Off while the check runs, so a locked module is never fetched. */
  // Before the organization is known, Entitlements is "ready" with nothing locked: waiting for it avoids one call answered 402.
  protected readonly aiOn = computed(() => !!this.ws.org() && this.ent.state() !== 'loading' && !this.ent.locked('ai_replay'));
  /** Module live_replay, by the same rule. */
  private readonly liveOn = computed(() => !!this.ws.org() && this.ent.state() !== 'loading' && !this.ent.locked('live_replay'));
  protected readonly live = computed(() => {
    const p = this.filters.value().project, id = this.id();
    return p && this.liveOn() ? (since?: string) => this.api.liveUpdates(p, id, since) : null;
  });
  /** A visit happening now that this plan (or licence) cannot follow: said on that visit only. */
  protected readonly liveLocked = computed(() => !!this.detail()?.session.live && this.ent.locked('live_replay'));
  private readonly router = inject(Router);
  protected readonly toasts = inject(Toasts);
  protected readonly auth = inject(Auth);
  protected readonly queue = inject(ReplayQueue);

  /** Route param `:id` and optional `?at=` (event timestamp or ms offset), bound by withComponentInputBinding. */
  readonly id = input.required<string>();
  readonly at = input<string>();

  protected readonly detail = signal<SessionDetail | null>(null);
  /** Replay the autoplay chain is navigating to: it starts playing once loaded, and only that one. */
  private readonly chainTarget = signal<{ project: string; id: string } | null>(null);
  protected readonly chained = computed(() => { const c = this.chainTarget(); return !!c && c.project === this.filters.value().project && c.id === this.id(); });
  /** Bumped when the replay or the project changes (or the page goes away): a pending "next" lookup is then dropped. */
  private advance = 0;
  protected readonly source = computed<ReplaySource | null>(() => {
    const p = this.filters.value().project, id = this.id();
    return p ? { detail: () => this.api.session(p, id), chunks: () => this.api.chunks(p, id), chunk: (seq) => this.api.chunk(p, id, seq) } : null;
  });

  protected readonly moreIcon = Ellipsis;
  /** Closes the "more" menu before opening a sheet from it. */
  protected closeMenu(): void { document.getElementById('st-replay-more')?.hidePopover?.(); }

  protected readonly shareOpen = signal(false);
  protected readonly deleteOpen = signal(false);
  protected readonly expiry = signal('7');
  protected readonly busy = signal(false);
  protected readonly link = signal<ShareLink | null>(null);
  protected readonly expiryOptions = ['1', '7', '30'].map((d) => ({ value: d, label: d === '1' ? this.t('sessions.oneDay') : this.t('sessions.days', { n: d }) }));
  private readonly replayRef = viewChild(SessionReplay);
  /** Position of the replay when the sheet opened (ms): the link can open there. */
  protected readonly shareAt = signal(0);
  protected readonly shareAtText = computed(() => clock(this.shareAt()));
  protected readonly startHere = signal(true);
  protected readonly protect = signal(false);
  protected readonly sharePassword = signal('');
  protected readonly passwordTried = signal(false);
  protected readonly passwordMin = SHARE_PASSWORD_MIN;
  protected readonly passwordMax = SHARE_PASSWORD_MAX;
  protected readonly passwordError = computed(() => (this.passwordTried() && this.sharePassword().length < SHARE_PASSWORD_MIN ? this.t('sessions.sharePasswordShort', { n: SHARE_PASSWORD_MIN }) : ''));
  /** The start position the created link carries (null: from the beginning). */
  private readonly linkAt = signal<number | null>(null);
  protected readonly linkUrl = computed(() => { const l = this.link(); return l ? shareUrl(l.url, this.linkAt()) : ''; });

  /** Opens the share sheet. "Start at the current time" is on by default when the replay is past 0:00. */
  protected openShare(): void {
    this.shareAt.set(Math.max(0, Math.floor(this.replayRef()?.time() ?? 0)));
    this.startHere.set(true);
    this.shareOpen.set(true);
  }

  protected async createLink(): Promise<void> {
    const p = this.filters.value().project, id = this.id();
    if (!p || this.busy()) return;
    const password = this.protect() ? this.sharePassword() : '';
    if (this.protect() && password.length < SHARE_PASSWORD_MIN) { this.passwordTried.set(true); return; }
    const at = this.startHere() && this.shareAt() >= 1000 ? this.shareAt() : null;
    this.busy.set(true);
    try {
      const l = await this.api.createShare(p, id, Number(this.expiry()), password || undefined);
      if (!this.isCurrent(p, id)) return; // an answer for a replay left meanwhile is dropped: otherwise the link of another session would be shown here
      this.linkAt.set(at); this.link.set(l);
      // The password is not kept once the link exists: it goes to the reader by another channel, never through this page again.
      this.sharePassword.set(''); this.protect.set(false); this.passwordTried.set(false);
    } catch (e) { if (this.isCurrent(p, id)) this.fail(e); } finally { this.busy.set(false); }
  }

  /** Copies a short text for a support ticket: page, date, first problem, link. Never the password. */
  protected copyTicket(): void {
    const l = this.link(), d = this.detail();
    if (!l || !d) return;
    const facts = this.replayRef()?.firstProblem() ?? { page: d.session.entryUrl ?? null, problem: null };
    void this.toasts.copy(ticketText(this.t, { url: this.linkUrl(), date: this.i18n.date(d.session.startedAt), page: facts.page, problem: facts.problem, hasPassword: !!l.hasPassword }), 'sessions.ticketCopied');
  }

  private deleting = false;
  protected async remove(): Promise<void> {
    const p = this.filters.value().project, id = this.id();
    if (!p || this.deleting) return; // a second click while the request is out would delete again
    this.deleting = true;
    try {
      await this.api.deleteSession(p, id);
      this.toasts.show(this.t('sessions.deleted'), 'success');
      if (this.isCurrent(p, id)) void this.router.navigate(['/sessions'], { queryParams: this.filters.params() });
    } catch (e) { this.fail(e); } finally { this.deleting = false; }
  }

  constructor() {
    // A new session (the route reuses this component when chaining): reset the per-session state.
    effect(() => {
      const id = this.id();
      untracked(() => {
        this.detail.set(null); this.link.set(null); this.sharePassword.set(''); this.protect.set(false); this.passwordTried.set(false);
        const c = this.chainTarget();
        if (c && c.id !== id) this.chainTarget.set(null);
        // Only the list and the chain itself open a replay with its queue; any other entry (error link, direct URL) drops it.
        const nav = this.router.currentNavigation() ?? this.router.lastSuccessfulNavigation();
        if (!isQueueNavigation(nav?.extras.state)) this.queue.clear();
      });
    });
    effect(() => { this.id(); void this.filters.value().project; untracked(() => this.advance++); });
    inject(DestroyRef).onDestroy(() => this.advance++);
  }

  private isCurrent(project: string, id: string): boolean { return this.filters.value().project === project && this.id() === id; }

  /** Seen state: recorded once the replay data loaded (the server ignores API keys and support sessions). */
  protected onLoaded(d: SessionDetail): void {
    this.detail.set(d);
    const p = this.filters.value().project;
    if (p) this.api.markViewed(p, d.session.id).catch(() => { /* best effort: the list just keeps the "unseen" dot */ });
  }

  // ---- autoplay / next ----
  protected readonly hasNext = computed(() => { this.queue.state(); const p = this.filters.value().project; return !!p && this.queue.hasNext(p, this.id()); });
  protected onEnded(): void { if (this.queue.autoplay()) void this.playNext(true); }
  protected async playNext(auto: boolean): Promise<void> {
    const p = this.filters.value().project;
    if (!p) return;
    const token = ++this.advance;
    try {
      const next = await this.queue.next(p, this.id());
      if (token !== this.advance) return; // the user left this replay meanwhile
      if (!next) { if (auto) this.toasts.show(this.t('sessions.queueEnd'), 'info'); return; }
      this.chainTarget.set({ project: p, id: next });
      const ok = await this.router.navigate(['/sessions', next], { queryParams: this.filters.params(), state: QUEUE_NAV_STATE }).catch(() => false);
      if (!ok && this.chainTarget()?.id === next) this.chainTarget.set(null);
    } catch (e) { if (token === this.advance) this.fail(e, 'observe.error'); }
  }

  // ---- comments ----
  protected readonly commentsRes = resource({
    params: () => { const p = this.filters.value().project; return p && this.ws.can('view_replays') ? { p, id: this.id() } : undefined; },
    loader: ({ params }) => this.api.comments(params.p, params.id),
  });
  protected readonly comments = computed<SessionComment[]>(() => valueOf(this.commentsRes) ?? []);
  protected readonly commentBusy = signal(false);

  protected async addComment(c: { offsetMs: number; text: string }): Promise<void> {
    const p = this.filters.value().project, id = this.id();
    if (!p) return;
    this.commentBusy.set(true);
    try {
      const created = await this.api.addComment(p, id, c.offsetMs, c.text);
      if (this.isCurrent(p, id)) this.commentsRes.update((xs) => [...(xs ?? []), created].sort((a, b) => a.offsetMs - b.offsetMs));
    } catch (e) { this.fail(e); } finally { this.commentBusy.set(false); }
  }

  protected async removeComment(c: SessionComment): Promise<void> {
    const p = this.filters.value().project, id = this.id();
    if (!p) return;
    try {
      await this.api.deleteComment(p, id, c.id);
      if (this.isCurrent(p, id)) this.commentsRes.update((xs) => (xs ?? []).filter((x) => x.id !== c.id));
    } catch (e) { this.fail(e); }
  }

  // ---- collections ----
  protected readonly collectionsOpen = signal(false);
  protected readonly collections = resource({
    params: () => { const p = this.filters.value().project; return p && this.collectionsOpen() && this.ws.can('view_replays') ? { p, id: this.id() } : undefined; },
    loader: ({ params }) => this.api.playlists(params.p, params.id),
  });
  protected readonly collectionList = computed(() => (valueOf(this.collections) ?? []).filter((c) => c.kind === 'collection'));
  /** Collections whose membership change is still being saved. */
  protected readonly pending = signal<ReadonlySet<string>>(new Set());
  protected readonly newName = signal('');
  protected readonly nameMax = PLAYLIST_NAME_MAX;

  protected openCollections(): void { this.collectionsOpen.set(true); this.collections.reload(); }

  protected async toggleCollection(c: Playlist, on: boolean): Promise<void> {
    const p = this.filters.value().project, id = this.id();
    if (!p || this.pending().has(c.id)) return;
    this.pending.update((s) => new Set(s).add(c.id));
    try {
      if (on) await this.api.addToPlaylist(p, c.id, id); else await this.api.removeFromPlaylist(p, c.id, id);
      // The sheet may show another replay by now: the change only concerns the one it was made for.
      if (this.isCurrent(p, id)) this.collections.update((xs) => (xs ?? []).map((x) => (x.id === c.id ? { ...x, contains: on } : x)));
    } catch (e) { this.fail(e); if (this.isCurrent(p, id)) this.collections.reload(); } finally {
      this.pending.update((s) => { const n = new Set(s); n.delete(c.id); return n; });
    }
  }

  protected async createCollection(e: Event): Promise<void> {
    e.preventDefault();
    const p = this.filters.value().project, id = this.id(), name = this.newName().trim();
    if (!p || !name || this.busy()) return;
    this.busy.set(true);
    let created = false;
    try {
      const c = await this.api.createPlaylist(p, { name, kind: 'collection' });
      created = true;
      await this.api.addToPlaylist(p, c.id, id);
      this.toasts.show(this.t('playlists.added', { name }), 'success');
    } catch (err) { this.fail(err); } finally {
      this.busy.set(false);
      // Once the collection exists, a failed add is retried with its toggle, not by creating it again.
      if (created) { this.newName.set(''); if (this.isCurrent(p, id)) this.collections.reload(); }
    }
  }

  private fail(e: unknown, key = 'observe.saveFailed'): void { this.toasts.show(this.t(e instanceof HttpErrorResponse && e.status === 403 ? 'observe.forbidden' : key), 'error'); }
}
