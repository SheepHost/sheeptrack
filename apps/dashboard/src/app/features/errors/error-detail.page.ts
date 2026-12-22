import { HttpErrorResponse } from '@angular/common/http';
import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, resource, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Issue, IssueSeen, ObserveApi, Occurrence, rangeBounds } from '../../core/api-observe';
import { githubOf } from '../../core/models';
import { GlobalFilters } from '../../core/filters';
import { Workspace } from '../../core/workspace';
import { I18n } from '../../core/i18n';
import { Github } from 'lucide-angular';
import { BackLink, Badge, Button, DetailHead, Icon, Skeleton, Toasts } from '../../ui';
import { fmtDuration, valueOf } from '../observe/format';
import { LoadError } from '../observe/load-error';
import { statusTone } from './errors.page';
import { StackSegment, canTransition, githubFrameLinks, groupOccurrences, seenSentence, withStatus } from './errors.logic';
import { ProjectGate } from '../observe/project-gate';

/** Age past which a pending GitHub claim is stale and the server accepts a new attempt (STALE_CLAIM on the server). */
const CLAIM_MS = 5 * 60_000;

/** Issue detail: de-obfuscated stack, occurrences, linked sessions (jump to the replay), resolve / ignore / reopen. */
@Component({
  selector: 'st-error-detail-page',
  imports: [NgTemplateOutlet, ProjectGate, BackLink, Badge, Button, DetailHead, Icon, LoadError, RouterLink, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <st-project-gate><div class="page">
      <st-back-link link="/errors" [query]="global.params()" [label]="t('nav.errors')" />
      @if (detail.error()) {
        <st-load-error [error]="detail.error()" (retry)="detail.reload()" />
      } @else {
        <st-skeleton [loading]="!issue()" [lines]="8">
          @if (issue(); as i) {
          <div class="body">
            <st-detail-head>
              <h1 class="title">{{ i.title }}</h1>
              <p dh-meta>
                <st-badge [tone]="tone(i.status)">{{ t('errors.s.' + i.status) }}</st-badge>
                <span class="num">{{ i.count === 1 ? t('errors.occurrences.one') : t('errors.occurrences', { n: num(i.count) }) }}</span>
                <span>{{ t('errors.col.first') }} {{ i18n.date(i.firstSeen) }}</span>
                <span>{{ t('errors.col.last') }} {{ i18n.date(i.lastSeen) }}</span>
                @if (i.versions.length) { <span class="vers">@for (v of i.versions; track v) { <st-badge>{{ v }}</st-badge> }</span> }
              </p>
              <div dh-actions class="actions" [class.pending]="busy()">
                @if (can('resolved')) { <button st-button variant="primary" type="button" (click)="change('resolved')">{{ t('errors.resolve') }}</button> }
                @if (can('ignored')) { <button st-button type="button" (click)="change('ignored')">{{ t('errors.ignore') }}</button> }
                @if (can('open')) { <button st-button type="button" (click)="change('open')">{{ t('errors.reopen') }}</button> }
                @if (gh()) {
                  @if ((i.githubState === 'open' || i.githubState === 'closed') && i.githubIssueUrl) {
                    <a st-button href="{{ i.githubIssueUrl }}" target="_blank" rel="noopener noreferrer" [attr.aria-label]="t('github.openIssue', { n: i.githubIssueNumber ?? '' })">
                      <st-icon [icon]="ghIcon" [size]="16" /> #{{ i.githubIssueNumber }}<span class="small muted">{{ t('github.state.' + i.githubState) }}</span>
                    </a>
                  } @else if (ghPending(i)) {
                    <button st-button type="button" [disabled]="true"><st-icon [icon]="ghIcon" [size]="16" /> {{ t('github.creating') }}</button>
                  } @else if (ws.can('manage_issues')) {
                    <button st-button type="button" [loading]="ghBusy()" (click)="createGithub()"><st-icon [icon]="ghIcon" [size]="16" /> {{ t('github.createIssue') }}</button>
                  }
                }
              </div>
            </st-detail-head>

            @if (valueOf(detail); as d) {
              @if (d.impact; as m) {
                <section class="card stack impact" aria-labelledby="impact-title">
                  <h2 id="impact-title">{{ t('errors.impact.title') }}</h2>
                  <p class="reach"><strong class="num">{{ num(m.people) }}</strong> {{ t(m.people === 1 ? 'errors.impact.people.one' : 'errors.impact.people') }}</p>
                  @if (d.seen) {
                    <div class="stack seen">
                      <p>{{ sentence(d.seen) }}</p>
                      <button st-button size="sm" type="button" (click)="copy(i, d.seen)">{{ t('errors.impact.copy') }}</button>
                    </div>
                  }
                  @if (m.pages.length) {
                    <div>
                      <h3 class="pages-title">{{ t('errors.impact.pages') }}</h3>
                      <ul class="pages">
                        @for (pg of m.pages; track pg.path) {
                          <li><code>{{ pg.path }}</code><span class="small muted num">{{ pg.people === 1 ? t('errors.people.one') : t('errors.people', { n: num(pg.people) }) }}, {{ pg.occurrences === 1 ? t('errors.occurrences.one') : t('errors.occurrences', { n: num(pg.occurrences) }) }}</span></li>
                        }
                      </ul>
                      @if (m.pageCount > m.pages.length) { <p class="small muted">{{ t(m.pageCount - m.pages.length === 1 ? 'errors.impact.morePages.one' : 'errors.impact.morePages', { n: num(m.pageCount - m.pages.length) }) }}</p> }
                    </div>
                  }
                </section>
              }
            }

            @if (suspectState(); as s) {
              <section class="stack" aria-labelledby="suspect-title">
                <h2 id="suspect-title">{{ t('github.suspect.title') }}</h2>
                @if (s.commit; as c) {
                  <div class="card stack suspect">
                    <p class="suspect-msg"><a [href]="c.url" target="_blank" rel="noopener noreferrer">{{ c.message || c.sha.slice(0, 7) }}</a></p>
                    <p class="small muted suspect-meta">
                      <code>{{ c.sha.slice(0, 7) }}</code>
                      @if (c.authorLogin) { <span>{{ t('github.suspect.by', { login: c.authorLogin }) }}</span> }
                      @if (c.committedAt) { <span>{{ i18n.date(c.committedAt) }}</span> }
                    </p>
                    @if (s.frame; as f) { <p class="small muted">{{ t('github.suspect.frame', { file: f.path + ':' + f.line, ref: f.ref }) }}</p> }
                  </div>
                } @else if (s.reason === 'paused') {
                  <p class="small muted suspect-note">{{ t('github.suspect.paused') }}</p>
                }
              </section>
            }

            <section class="stack">
              <h2>{{ t('errors.recent') }}</h2>
              @for (g of groups(); track g.first.id) {
                <article class="card stack">
                  @let o = g.first;
                  @if (o.message && !i.title.endsWith(o.message)) { <strong>{{ o.message }}</strong> }
                  @if (o.stack) {
                    <pre class="stack-trace" tabindex="0">@for (s of segments(o); track $index) {@if (s.href) {<a [href]="s.href" target="_blank" rel="noopener noreferrer">{{ s.text }}</a>} @else {<span>{{ s.text }}</span>}}</pre>
                    @if (o.stackResolved) {
                      <button st-button size="sm" variant="ghost" type="button" (click)="showRaw.set(!showRaw())">{{ showRaw() ? t('errors.showResolved') : t('errors.showRaw') }}</button>
                    } @else {
                      <p class="small muted">{{ t('errors.noSourcemap') }}</p>
                    }
                  }
                  <ul class="times">@for (x of g.shown; track x.id) { <ng-container [ngTemplateOutlet]="time" [ngTemplateOutletContext]="{ $implicit: x }" /> }</ul>
                  @if (g.more.length) {
                    <details>
                      <summary>{{ t('errors.moreTimes', { n: num(g.more.length) }) }}</summary>
                      <ul class="times">@for (x of g.more; track x.id) { <ng-container [ngTemplateOutlet]="time" [ngTemplateOutletContext]="{ $implicit: x }" /> }</ul>
                    </details>
                  }
                </article>
              }
              <ng-template #time let-x>
                <li>
                  <span class="when small">{{ i18n.date(x.ts) }} @if (x.release) { <st-badge>{{ x.release }}</st-badge> }</span>
                  @if (x.url) { <code class="url small">{{ x.url }}</code> }
                  @if (replayable(x.sessionId)) {
                    <a st-button size="sm" routerLink="/sessions/{{ x.sessionId }}" [queryParams]="replayParams(x.ts)">{{ t('errors.watch') }}</a>
                  }
                </li>
              </ng-template>
            </section>

            <!-- sessions open replays: hidden when a custom role took view_replays away -->
            @if (ws.can('view_replays')) {
            <section class="stack">
              <h2>{{ t('errors.sessions') }}</h2>
              <p class="muted small">{{ t('errors.sessionsHint') }}</p>
              @for (s of (valueOf(detail)?.sessions ?? []); track s.id) {
                <!-- who and the replay badge on line 1, when, how long and how often on line 2 (one line on wide screens) -->
                <a class="card sess" routerLink="/sessions/{{ s.id }}" [queryParams]="s.hasReplay && s.errorAt ? replayParams(s.errorAt) : global.params()">
                  <code class="who">{{ s.distinctId }}</code>
                  <span class="facts small muted"><span>{{ i18n.date(s.startedAt) }}</span><span class="num">{{ dur(s.durationMs) }}</span>
                    @if (s.occurrences) { <span>{{ s.occurrences === 1 ? t('errors.occurrences.one') : t('errors.occurrences', { n: num(s.occurrences) }) }}</span> }</span>
                  @if (s.hasReplay) { <st-badge class="rb" tone="primary">{{ t(s.errorAt ? 'errors.watchAtError' : 'sessions.replay') }}</st-badge> }
                </a>
              } @empty { <p class="muted small">{{ t('errors.noSessions') }}</p> }
            </section>
            }
          </div>
          }
        </st-skeleton>
      }
    </div></st-project-gate>
  `,
  styles: `
    .page { grid-template-columns: minmax(0, 1fr); }
    .body { display: grid; gap: var(--sp-5); }
    .between { justify-content: space-between; }
    .pages-title { margin: 0; font-size: var(--fs-13); line-height: var(--lh-13); letter-spacing: 0; font-weight: 600; color: var(--text-2); }
    .impact p { margin: 0; } .reach strong { font-size: 1.625rem; line-height: 1.1; letter-spacing: -0.025em; font-weight: 650; }
    .seen { gap: var(--sp-2); justify-items: start; }
    .pages { list-style: none; margin: var(--sp-2) 0 0; padding: 0; display: grid; gap: var(--sp-2); }
    .pages li { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0 var(--sp-3); } .pages code { min-width: 0; overflow-wrap: anywhere; }
    .actions { transition: opacity var(--dur-fast) var(--ease); } .actions.pending { opacity: 0.7; }
    .stack-trace { margin: 0; padding: var(--sp-3); background: var(--surface-2); border-radius: var(--r-control); overflow: auto; white-space: pre; max-height: 24rem; }
    .suspect-msg { margin: 0; font-weight: 600; overflow-wrap: anywhere; } .suspect-meta { display: flex; gap: var(--sp-3); flex-wrap: wrap; margin: 0; }
    /* one row per occurrence: when, on which page, its replay; the page goes under the time on a phone */
    .times { list-style: none; margin: 0; padding: 0; } details summary { cursor: pointer; min-height: var(--hit); display: flex; align-items: center; font-weight: 600; font-size: var(--fs-13); color: var(--primary-text); }
    .times li { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 0 var(--sp-4); align-items: center; min-height: var(--hit); padding: var(--sp-1) 0; border-top: 1px solid var(--border); }
    .times a { grid-column: 2; grid-row: 1 / span 2; } .url { grid-column: 1; overflow-wrap: anywhere; color: var(--text-2); }
    @media (min-width: 721px) { .times li { grid-template-columns: 13rem minmax(0, 1fr) auto; } .times .url { grid-column: 2; grid-row: 1; } .times a { grid-column: 3; grid-row: 1; } }
    .vers { display: inline-flex; gap: var(--sp-1); flex-wrap: wrap; } /* the version badges wrap together, never one alone */
    .sess { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: var(--sp-1) var(--sp-4); align-items: center; text-decoration: none; color: inherit; } .sess:hover { background: var(--surface-2); }
    .sess .who { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .sess .rb { grid-column: 2; grid-row: 1; }
    .facts { grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: 0 var(--sp-3); }
    @media (min-width: 721px) { .sess { display: flex; flex-wrap: wrap; } .facts { display: contents; } .sess .rb { margin-left: auto; } }
  `,
})
export class ErrorDetailPage {
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly valueOf = valueOf;
  protected readonly global = inject(GlobalFilters);
  private readonly api = inject(ObserveApi);
  protected readonly ws = inject(Workspace);
  private readonly toasts = inject(Toasts);
  protected readonly tone = statusTone;
  readonly id = input.required<string>();

  protected readonly detail = resource({
    // The people and pages are counted over the period of the top bar, so the project (and its time zone) must be known first.
    params: () => {
      const g = this.global.value(), tz = this.ws.project()?.timezone;
      if (!g.project || !this.ws.project()) return undefined;
      const b = rangeBounds(g, new Date(), tz);
      return { p: g.project, id: this.id(), from: b.from.toISOString(), to: b.to.toISOString(), version: g.version ?? undefined };
    },
    loader: ({ params: { p, id, ...period } }) => this.api.issue(p, id, period),
  });
  /** Local copy so a status change shows at once (optimistic) and rolls back on failure. */
  protected readonly issue = signal<Issue | null>(null);
  protected readonly busy = signal(false);
  protected readonly showRaw = signal(false);
  protected readonly ghBusy = signal(false);
  protected readonly ghIcon = Github;
  /** Linked repo: without one, no GitHub control and no source links on this page. */
  protected readonly gh = computed(() => githubOf(this.ws.project()));
  /**
   * Suspect commit (blame of the top in-app frame at the release), only with a linked repo. Any failure shows nothing: the page is complete without it.
   * Shown only for the issue on screen, never the previous one while the next loads.
   */
  private readonly suspect = resource({
    params: () => { const p = this.global.value().project, i = this.issue(); return p && i && this.gh() ? { p, id: i.id } : undefined; },
    loader: ({ params }) => this.api.suspectCommit(params.p, params.id).then((r) => ({ id: params.id, r })),
  });
  protected readonly suspectState = computed(() => {
    const d = this.suspect.hasValue() ? this.suspect.value() : null, i = this.issue();
    return d && i && d.id === i.id && (d.r.commit || d.r.reason === 'paused') ? d.r : null;
  });
  /** The same failure is written once, with the times it happened. */
  protected readonly groups = computed(() => groupOccurrences(valueOf(this.detail)?.occurrences ?? []));
  /** Stack of each occurrence as text and links to the code (R11), recomputed only when the stack shown, the repo or the data change. */
  private readonly stacks = computed(() => {
    const gh = this.gh(), raw = this.showRaw(), m = new Map<string, StackSegment[]>();
    for (const o of valueOf(this.detail)?.occurrences ?? []) {
      const text = raw || !o.stackResolved ? (o.stack ?? '') : o.stackResolved;
      m.set(o.id, githubFrameLinks(text, o.release, gh));
    }
    return m;
  });
  /** A creation is running (or GitHub did not answer) since less than 5 minutes; past that the server lets a new click retry. */
  protected ghPending = (i: Issue) => { this.clock(); return i.githubState === 'pending' && !!i.githubClaimedAt && Date.now() - new Date(i.githubClaimedAt).getTime() < CLAIM_MS; };
  /** Ticks once when the shown claim turns stale, so the disabled button comes back without a reload. */
  private readonly clock = signal(0);
  protected segments = (o: Occurrence) => this.stacks().get(o.id) ?? [];
  private readonly replay = computed(() => new Set((valueOf(this.detail)?.sessions ?? []).filter((s) => s.hasReplay).map((s) => s.id)));

  // Also cleared while another issue (or project) loads: the old one must not stay on screen, nor be written over by a late status change.
  constructor() {
    effect(() => { const d = valueOf(this.detail); untracked(() => this.issue.set(d ? d.issue : null)); });
    effect((onCleanup) => {
      const i = this.issue(), at = i?.githubState === 'pending' && i.githubClaimedAt ? new Date(i.githubClaimedAt).getTime() + CLAIM_MS - Date.now() : NaN;
      if (!(at > 0)) return;
      const timer = setTimeout(() => this.clock.update((n) => n + 1), at + 500);
      onCleanup(() => clearTimeout(timer));
    });
  }

  protected sentence(s: IssueSeen): string { const x = seenSentence(s); return this.t(x.key, x.params); }
  /** A message someone who is not a developer can paste into a mail or a chat: the fact, the page, the error and the link. */
  protected copy(i: Issue, s: IssueSeen): void {
    const page = valueOf(this.detail)?.impact?.pages[0]?.path;
    void this.toasts.copy([this.sentence(s), page ? this.t('errors.impact.copyPage', { path: page }) : '', i.title, location.href].filter(Boolean).join('\n'), 'errors.impact.copied');
  }
  protected can = (to: 'open' | 'resolved' | 'ignored') => { const i = this.issue(); return !!i && this.ws.can('manage_issues') && canTransition(i.status, to); };
  protected replayable = (id: string | null) => !!id && this.replay().has(id) && this.ws.can('view_replays');
  protected replayParams = (ts: string) => ({ ...this.global.params(), at: ts });
  protected dur = fmtDuration;
  protected num = (n: unknown) => this.i18n.number(Number(n));

  /** "Create GitHub issue" (R2): the server answers with the linked issue, or a readable reason (repo refused, rate limit, already running). */
  protected async createGithub(): Promise<void> {
    const cur = this.issue(), p = this.global.value().project;
    if (!cur || !p || this.ghBusy()) return;
    this.ghBusy.set(true);
    try {
      const r = await this.api.createGithubIssue(p, cur.id);
      const now = this.issue();
      if (now?.id === cur.id) this.issue.set({ ...now, githubIssueNumber: r.githubIssueNumber, githubIssueUrl: r.githubIssueUrl, githubState: r.githubState });
      if (r.githubIssueUrl) this.toasts.show(this.t('github.created', { n: r.githubIssueNumber ?? '' }), 'success');
    } catch (e) {
      const m = e instanceof HttpErrorResponse ? (e.error as { message?: unknown } | null)?.message : null;
      this.toasts.show(e instanceof HttpErrorResponse && e.status === 403 ? this.t('observe.forbidden') : typeof m === 'string' && m ? m : this.t('github.createFailed'), 'error');
      if (this.issue()?.id === cur.id) this.detail.reload(); // GitHub may not have answered: the claim stays pending server-side, show it
    } finally { this.ghBusy.set(false); }
  }

  protected async change(to: 'open' | 'resolved' | 'ignored'): Promise<void> {
    const prev = this.issue(), p = this.global.value().project;
    if (!prev || !p) return;
    this.issue.set(withStatus(prev, to)); this.busy.set(true);
    try { const next = await this.api.setIssueStatus(p, prev.id, to); if (this.issue()?.id === prev.id) this.issue.set(next); } catch (e) {
      if (this.issue()?.id === prev.id) this.issue.set(prev);
      this.toasts.show(this.t(e instanceof HttpErrorResponse && e.status === 403 ? 'observe.forbidden' : 'observe.saveFailed'), 'error');
    } finally { this.busy.set(false); }
  }
}
