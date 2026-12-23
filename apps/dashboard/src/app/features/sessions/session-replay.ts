import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, ElementRef, inject, input, output, resource, signal, untracked, viewChild } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { RouterLink } from '@angular/router';
import { ChunkInfo, LiveUpdates, SessionComment, SessionDetail } from '../../core/api-observe';
import { I18n } from '../../core/i18n';
import { PlayerFrame } from './player-frame';
import { Settings } from '../../core/settings';
import { Badge, Button, DetailHead, Option, SegmentedControl, Skeleton } from '../../ui';
import { valueOf, visitorName } from '../observe/format';
import { LoadError } from '../observe/load-error';
import { ChunkLoader } from './chunk-loader';
import { LiveChunks, LiveFeed, RESUME_WINDOW_MS, mergeEvents } from './live-feed';
import { ReadyWatchdog } from './ready-watchdog';
import { ClickLabel, Marker, ParentMessage, parsePlayerMessage } from './player-protocol';
import { JUMP_LEAD_MS, buildConsole, buildNetwork, chunkEntries, commentMarkers, jumpTarget, loadMeta, pageBase, reachedEnd, replayOrigin, saveSkipInactivePref, skipInactivePref } from './player.logic';
import { ProblemRow, StoryRow, buildStory, indexAt, isProblem, labelAt, mergeLabels } from './story.logic';
import { clock, duration, pageName, problemDetail, problemText, problemTone, rowDetail, rowText, seenText, sourceText } from './story.text';
import { actionFor, missingView, replayInfo } from './replay-status';
import { store } from '../../core/storage';

/** Where a replay comes from: the admin API or a public share link. */
export interface ReplaySource {
  detail(): Promise<SessionDetail>;
  chunks(): Promise<ChunkInfo[]>;
  chunk(seq: number): Promise<unknown>;
}
/** What the page shows: the session as loaded, then as it grows while the visit goes on. */
interface ReplayData { source: ReplaySource; detail: SessionDetail; chunks: ChunkInfo[]; origin: number }

/** ms from the replay origin, 0 for a date that does not parse. */
const offsetOf = (iso: string, origin: number): number => { const t = Date.parse(iso) - origin; return Number.isFinite(t) ? Math.max(0, t) : 0; };

const LEAD_MS = JUMP_LEAD_MS; // context shown before an event when jumping to it
const IDLE_MS = 30_000; // without a gesture for this long, the visitor is said to be inactive
const LOST_AFTER = 3; // failed calls in a row before saying so: a single one is caught up by the next
const PAGE_SHOWN_MS = 500; // a page view is recorded a few ms before the page is drawn
interface RowView { row: StoryRow; i: number; text: string; detail: string; tone: '' | 'bad' | 'idle'; page: string }

/**
 * The visit told as a story, next to the sandboxed replay (SEC-07): the player runs in an iframe with `sandbox="allow-scripts"`
 * (opaque origin, no cookies). This component is its only link to the data: it fetches the chunks the player asks for with the user's
 * credentials (several at a time) and forwards them by postMessage, so playback starts before the whole session is downloaded.
 * `shared` (public share link): the journey and the problems, without the technical detail, the notes or links to settings.
 */
@Component({
  selector: 'st-session-replay',
  imports: [Badge, Button, DetailHead, LoadError, RouterLink, SegmentedControl, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (data.error()) {
      <st-load-error [error]="data.error()" (retry)="data.reload()" />
    } @else {
      <st-skeleton [loading]="!data.hasValue()" [lines]="8">
        @if (view(); as d) {
          <!-- not .page: the routed page around this component already sets the column, padding and width -->
          <div class="body">
          <st-detail-head>
            <h1 [title]="d.detail.session.distinctId ?? ''">{{ visitorName(t, d.detail.session.distinctId) }}</h1>
            <div dh-actions><ng-content select="[replay-actions]" /></div>
            <p dh-meta class="sub">@if (d.detail.session.live) { <st-badge tone="success">{{ t('sessions.live.badge') }}</st-badge> }{{ summary() }}</p>
          </st-detail-head>

          @if (problems().length) {
            <section class="card issues" [attr.aria-label]="t('sessions.problems.title')">
              <h2>{{ problems().length === 1 ? t('sessions.problems.one') : t('sessions.problems.many', { n: problems().length }) }}</h2>
              <ol>
                @for (p of problemViews(); track p.row.id) {
                  <li>
                    <button type="button" class="issue" (click)="play(p.row.t)" [attr.aria-label]="p.text + ', ' + clock(p.row.t)">
                      <span class="dot" [class.warn]="p.tone === 'warning'" aria-hidden="true"></span>
                      <span class="what"><b>{{ p.text }}</b>@if (p.detail) { <span class="why">{{ p.detail }}</span> }</span>
                      <span class="t num">{{ clock(p.row.t) }}@if (d.chunks.length) { <span aria-hidden="true"> &#9654;</span> }</span>
                    </button>
                  </li>
                }
              </ol>
            </section>
          }

          @if (visits().length) {
            <nav class="journey" [attr.aria-label]="t('sessions.journey.title')">
              <ol #journey>
                @for (v of visits(); track v.i) {
                  <li>
                    <button type="button" class="step" [class.now]="v.i === visitNow()" [attr.aria-current]="v.i === visitNow() ? 'step' : null" (click)="showPage(v)">
                      <span class="path" [title]="pageName(v)">{{ pageName(v) }}</span>
                      <span class="meta num">{{ t('sessions.journey.when', { t: clock(v.t), d: duration(v.end - v.t) }) }}</span>
                      @if (v.scroll !== null) {
                        <span class="seen" aria-hidden="true"><i [style.width.%]="v.scroll"></i></span>
                        <span class="meta">{{ seenText(v.scroll) }}</span>
                      }
                      @if ((v.tags.length && !shared()) || v.problems) {
                        <span class="tags">
                          @if (v.problems) { <span class="tag bad">{{ v.problems === 1 ? t('sessions.journey.problemOne') : t('sessions.journey.problems', { n: v.problems }) }}</span> }
                          @if (!shared()) { @for (tag of v.tags.slice(0, 3); track tag) { <span class="tag">{{ tag }}</span> } }
                        </span>
                      }
                    </button>
                  </li>
                }
              </ol>
            </nav>
          }

          <div class="layout" [style.--ratio]="ratio()">
            <div class="main" #main>
              @if (d.chunks.length) {
                <ng-content select="[replay-live]" />
                <!-- Always there while the page can follow a visit: a status region is announced only when its text changes. -->
                @if (live()) {
                  <p class="live" role="status" [class.warn]="liveState() === 'lost'">@if (liveState(); as l) { <b>{{ t('sessions.live.' + l) }}</b> {{ t('sessions.live.' + l + 'Hint') }} }</p>
                }
                @if (embed(); as e) {
                  <!-- sandbox must be static (Angular forbids binding it). allow-same-origin only for a player on another origin (SEC-07). -->
                  <!-- The one-item @for remounts the iframe (new key) when the player never answered and the user retries. -->
                  <div class="screen">
                  @for (k of frameKeys(); track k) {
                    @if (e.external) { <iframe #frame class="player" [src]="e.url" sandbox="allow-scripts allow-same-origin" allow="fullscreen" [title]="t('sessions.playerTitle')" (load)="onFrameLoad()"></iframe> }
                    @else { <iframe #frame class="player" src="/player/index.html" sandbox="allow-scripts" allow="fullscreen" [title]="t('sessions.playerTitle')" (load)="onFrameLoad()"></iframe> }
                  }
                  </div>
                }
                @if (noDomain()) {
                  <p class="notice small" role="note">{{ t('sessions.playerDomain') }}@if (!shared()) { {{ ' ' }}<a routerLink="/help/auto-hebergement">{{ t('sessions.playerDomainHelp') }}</a> }</p>
                }
                @if (playerConfigFailed()) {
                  <st-load-error (retry)="retryPlayerConfig()" />
                }
                @if (playerStalled()) {
                  <st-load-error [message]="t('sessions.playerSilent')" (retry)="reloadPlayer()" />
                }
                @if (chunkError()) {
                  <st-load-error (retry)="resume()" />
                }
                @if (!isLive() && partial(); as p) {
                  <p class="notice small" role="note">{{ t('sessions.partial') }}@if (p.reason && !shared()) { {{ ' ' + t('sessions.partialCause', { cause: t('sessions.cause.' + p.reason) }) }} }</p>
                }
              } @else {
                @let mv = missing();
                <section class="missing" [class.short]="shared()" [attr.aria-label]="t('sessions.noReplay')">
                  <h2>{{ t('sessions.noReplay') }}</h2>
                  @if (shared()) {
                    <!-- Public share link: the status only, never the internal cause (quota, sampling, settings). -->
                    <p class="small muted">{{ t('sessions.missing.story') }}</p>
                  } @else {
                  @if (mv.reason) {
                    <div class="reason">
                      <p><b>{{ t('sessions.cause.' + mv.reason) }}</b></p>
                      @if (mv.reason === 'no_consent') { <p class="small muted">{{ t('sessions.missing.visitorChoice') }}</p> }
                      @if (mv.action) { <a st-button size="sm" [routerLink]="mv.action">{{ t('sessions.action.' + mv.reason) }}</a> }
                    </div>
                  } @else {
                    <p>{{ t(mv.inferred ? 'sessions.missing.unknownInferred' : 'sessions.missing.unknown') }}</p>
                  }
                  <p class="small muted">{{ t('sessions.missing.story') }}</p>
                  <details class="more" [open]="!mv.reason">
                    <summary class="small">{{ t(mv.reason ? 'sessions.missing.others' : 'sessions.missing.possible') }}</summary>
                    <ul class="others">
                      @for (c of mv.others; track c) {
                        <li>{{ t('sessions.cause.' + c) }}@if (!mv.reason && actionFor(c); as a) { {{ ' ' }}<a [routerLink]="a">{{ t('sessions.action.' + c) }}</a> }</li>
                      }
                    </ul>
                  </details>
                  }
                </section>
              }
            </div>
            <aside class="side" #side [attr.aria-label]="t('sessions.timeline')">
              <st-segmented [options]="tabs()" [(value)]="tab" [label]="t('sessions.timeline')" />
              @if (gap(); as g) {
                <p class="notice small" role="status">{{ t('sessions.timelineTruncated', { shown: g.shown, total: g.total, count: g.count, from: clock(g.from), to: clock(g.to) }) }}</p>
              }
              @switch (tab()) {
                @case ('notes') { <div class="notes"><ng-content select="[replay-notes]" /></div> }
                @case ('ai') { <div class="notes"><ng-content select="[replay-ai]" /></div> }
                @default {
                  @let list = tab() === 'problems' ? problemRows() : rowViews();
                  @if (list.length) {
                    <ol class="story" #storyList>
                      @for (r of list; track r.row.id) {
                        @if (r.row.type === 'page') {
                          <li class="pg"><span class="path">{{ r.page }}</span> <span class="num">{{ clock(r.row.t) }}</span></li>
                        } @else {
                          <li class="row" [class.bad]="r.tone === 'bad'" [class.idle]="r.tone === 'idle'">
                            <button type="button" [attr.data-i]="r.i" [class.now]="r.i === rowNow()" [attr.aria-current]="r.i === rowNow() ? 'time' : null" (click)="go(r.row.t)">
                              <span class="t num">{{ clock(r.row.t) }}</span>
                              <span class="txt">@if (r.tone === 'bad') { <b>{{ r.text }}</b> } @else { {{ r.text }} }@if (r.detail) { <span class="why">{{ r.detail }}</span> }</span>
                            </button>
                          </li>
                        }
                      }
                    </ol>
                  } @else {
                    <p class="muted small empty">{{ tab() === 'problems' ? t('sessions.problems.none') : t('sessions.noEvents') }}</p>
                  }
                  @if (!shared() && tab() === 'story') {
                    <details class="tech" (toggle)="techOpen.set($any($event.target).open)">
                      <summary class="small">{{ t('sessions.tech.show', { n: d.detail.events.length }) }}</summary>
                      @if (techOpen()) {
                        @if (d.detail.session.distinctId; as id) { <p class="small muted">{{ t('sessions.tech.visitor') }} <code class="vid">{{ id }}</code></p> }
                        <h3 class="small">{{ t('sessions.tech.events') }}</h3>
                        <ol class="items">
                          @for (e of techEvents(); track $index) {
                            <li><button type="button" (click)="go(e.t)"><span class="t num">{{ clock(e.t) }}</span><code>{{ e.name }}</code><span class="lbl">{{ e.label }}</span></button></li>
                          }
                        </ol>
                        @if (network().length) {
                          <h3 class="small">{{ t('sessions.tech.network') }}</h3>
                          <ol class="items">
                            @for (n of network(); track $index) {
                              <li><button type="button" [class.bad]="n.status === 0 || n.status >= 400" (click)="go(n.t)"><span class="t num">{{ clock(n.t) }}</span><code>{{ n.method }} {{ n.status || t('sessions.tech.noAnswer') }}</code><span class="lbl">{{ n.url }}</span></button></li>
                            }
                          </ol>
                        }
                        @if (consoleItems().length) {
                          <h3 class="small">{{ t('sessions.tech.console') }}</h3>
                          <ol class="items">
                            @for (c of consoleItems(); track $index) {
                              <li><button type="button" [class.bad]="c.level === 'error'" (click)="go(c.t)"><span class="t num">{{ clock(c.t) }}</span><code>{{ c.level }}</code><span class="lbl">{{ c.text }}</span></button></li>
                            }
                          </ol>
                        }
                      }
                    </details>
                  }
                }
              }
            </aside>
          </div>
          </div>
        }
      </st-skeleton>
    }
  `,
  styles: `
    :host { display: block; container-type: inline-size; }
    /* The sections sit inside st-skeleton's content box: the gap between them lives on this wrapper. */
    .body { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--sp-4); }
    st-detail-head { margin-bottom: var(--sp-1); }
    h2 { margin: 0; font-size: var(--fs-17); font-weight: 650; }
    .card { background: var(--surface); border-radius: var(--r-card); padding: var(--sp-4); }
    .issues { display: grid; gap: var(--sp-2); }
    .issues ol, .journey ol { list-style: none; margin: 0; padding: 0; }
    .issues ol { display: grid; gap: var(--sp-1); }
    .issue { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: var(--sp-3); align-items: center; width: 100%; text-align: left; border: 0; background: none;
      padding: var(--sp-2) var(--sp-3); border-radius: var(--r-control); min-height: var(--hit); cursor: pointer; color: inherit; font: inherit; }
    .issue:hover, .issue:focus-visible { background: var(--hover); }
    .issue b { font-weight: 600; } .why { display: block; color: var(--text-2); font-size: var(--fs-13); overflow-wrap: anywhere; }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--danger); } .dot.warn { background: var(--warning); }
    .issue .t { color: var(--text-2); font-size: var(--fs-13); white-space: nowrap; }
    .journey ol { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(150px, 1fr); gap: var(--sp-2); overflow-x: auto; padding-bottom: 2px; }
    .step { display: grid; gap: var(--sp-1); align-content: start; width: 100%; height: 100%; text-align: left; background: var(--surface); border-radius: var(--r-card); padding: var(--sp-3);
      border: 2px solid transparent; cursor: pointer; color: inherit; font: inherit; }
    .step:hover { background: var(--surface-2); } .step.now { border-color: var(--primary); }
    .step .path { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .meta { font-size: var(--fs-13); color: var(--text-2); }
    .seen { display: block; height: 4px; border-radius: 2px; background: var(--surface-2); overflow: hidden; } .seen i { display: block; height: 100%; background: var(--primary); }
    .tags { display: flex; gap: var(--sp-1); flex-wrap: wrap; }
    .tag { font-size: var(--fs-12); border-radius: var(--r-pill); padding: 0 var(--sp-2); background: var(--surface-2); max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .tag.bad { background: var(--danger-tint); color: var(--danger-text); }
    .layout { display: grid; gap: var(--sp-4); grid-template-columns: minmax(0, 1fr) 360px; align-items: start; }
    .main { display: grid; gap: var(--sp-3); }
    /* The frame takes the proportions of the recorded window (--ratio, height over width) plus the player's own bars (86px), so a
       desktop recording has no empty bands; a phone recording stops at the height of the screen. */
    .screen { container-type: inline-size; }
    .player { width: 100%; height: clamp(320px, calc(100cqw * var(--ratio, .625) + 88px), min(74vh, 800px)); border: 1px solid var(--border); border-radius: var(--r-card); background: var(--surface); display: block; }
    .player:fullscreen { border: 0; border-radius: 0; }
    .missing { background: var(--surface); border-radius: var(--r-card); padding: var(--sp-5); display: grid; gap: var(--sp-3); align-content: start; min-height: 300px; }
    .missing p { margin: 0; }
    /* shared link: three lines, no list of reasons: no tall empty block under them */
    .missing.short { min-height: 0; }
    .reason { display: grid; gap: var(--sp-2); justify-items: start; border-left: 3px solid var(--primary); padding: var(--sp-2) var(--sp-3); background: var(--bg); border-radius: 0 var(--r-control) var(--r-control) 0; }
    .others { margin: var(--sp-2) 0 0; padding-left: 1.2rem; color: var(--text-2); font-size: var(--fs-13); display: grid; gap: var(--sp-1); }
    .more summary { cursor: pointer; display: flex; align-items: center; gap: var(--sp-2); min-height: var(--hit); font-weight: 560; color: var(--text-2); }
    .side { display: grid; gap: var(--sp-3); align-content: start; min-width: 0; }
    /* Four tabs with the AI summary: columns sized to their labels (the thumb follows the measured button), so "Problems 2" and
       "AI summary" are not cut while "Story" has room to spare. */
    .side st-segmented { width: 100%; grid-auto-columns: auto; }
    .story { list-style: none; margin: 0; padding: 0; background: var(--surface); border-radius: var(--r-card); overflow-y: auto;
      /* the list ends with the player beside it: same height, minus the tabs above and the technical details below */
      max-height: max(320px, calc(clamp(320px, calc((100cqw - 360px - var(--sp-4)) * var(--ratio, .625) + 88px), min(74vh, 800px)) - 2 * var(--hit) - 2 * var(--sp-3) - 20px)); }
    .pg { position: sticky; top: 0; z-index: 1; display: flex; justify-content: space-between; gap: var(--sp-2); background: var(--surface); padding: var(--sp-2) var(--sp-3) var(--sp-1);
      font-weight: 600; font-size: var(--fs-13); border-top: 1px solid var(--border); }
    .pg:first-child { border-top: 0; } .pg .path { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .pg .num { font-weight: 400; color: var(--text-2); }
    /* Long sessions have thousands of rows: rows outside the scroll area skip layout and paint (the size hint keeps the scrollbar stable). */
    .row, .items li { content-visibility: auto; contain-intrinsic-block-size: auto var(--hit); }
    .row button { display: grid; grid-template-columns: 2.8rem minmax(0, 1fr); gap: var(--sp-2); width: 100%; text-align: left; border: 0; background: none; padding: var(--sp-1) var(--sp-3);
      min-height: var(--hit); align-items: start; font: inherit; font-size: var(--fs-13); color: inherit; cursor: pointer; }
    .row button:hover, .row button:focus-visible { background: var(--hover); }
    .row.bad button { background: var(--danger-tint); } .row.bad b { color: var(--danger-text); font-weight: 600; }
    .row button.now { background: var(--primary-tint); box-shadow: inset 3px 0 0 var(--primary); }
    .row.idle .txt { color: var(--text-2); font-style: italic; }
    .t { color: var(--text-2); } .txt { overflow-wrap: anywhere; padding-top: 0.15em; } .row .t { padding-top: 0.15em; }
    .empty { margin: 0; padding: var(--sp-3); }
    .notice { margin: 0; padding: var(--sp-3); border-radius: var(--r-control); background: var(--surface-2); border: 1px solid var(--border); }
    .live { margin: 0; font-size: var(--fs-13); color: var(--text-2); } .live:empty { display: none; } .live b { color: var(--text); font-weight: 600; } .live.warn b { color: var(--warning-text); }
    .tech summary { cursor: pointer; display: flex; align-items: center; gap: var(--sp-2); min-height: var(--hit); color: var(--primary-text); font-weight: 560; }
    .vid { overflow-wrap: anywhere; }
    .tech h3 { margin: var(--sp-2) 0 var(--sp-1); font-weight: 600; }
    .items { list-style: none; margin: 0; padding: 0; max-height: 320px; overflow-y: auto; background: var(--surface); border-radius: var(--r-control); font-size: var(--fs-12); }
    .items button { display: grid; grid-template-columns: 2.8rem auto minmax(0, 1fr); gap: var(--sp-2); align-items: center; width: 100%; text-align: left; border: 0; border-bottom: 1px solid var(--border);
      background: none; padding: var(--sp-1) var(--sp-2); min-height: var(--hit); cursor: pointer; font: inherit; color: inherit; }
    .items button:hover, .items button:focus-visible { background: var(--hover); } .items button.bad code { color: var(--danger-text); }
    .items .lbl { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    @container (max-width: 820px) { .layout { grid-template-columns: minmax(0, 1fr); } .story { max-height: 420px; } }
  `,
})
export class SessionReplay {
  private readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly valueOf = valueOf;
  protected readonly visitorName = visitorName;
  protected readonly clock = clock;
  protected readonly actionFor = actionFor;
  private readonly settings = inject(Settings);
  private readonly playerFrame = inject(PlayerFrame);
  protected readonly embed = this.playerFrame.embed;
  protected readonly playerConfigFailed = this.playerFrame.failed;
  protected retryPlayerConfig(): void { this.playerFrame.retry(); }
  readonly source = input.required<ReplaySource | null>();
  /** Event timestamp (ISO) or offset in ms to jump to once loaded. */
  readonly at = input<string | null>(null);
  readonly loaded = output<SessionDetail>();
  /** Comments of the session, drawn as 'comment' markers on the progress bar; their count is shown on the Notes tab. */
  readonly comments = input<SessionComment[]>([]);
  /** Start playing as soon as the player is ready (autoplay chain). */
  readonly autoplay = input(false);
  /** Public share link: no technical detail (raw events, network, console), no notes, no links to the project settings. */
  readonly shared = input(false);
  /** The replay played to its end. */
  readonly ended = output<void>();
  /** Show the "AI summary" tab (its content is projected as [replay-ai]). Never on a shared view. */
  readonly aiTab = input(false);

  /**
   * Asks for what the visit received since `since`: set when the visit can be followed while it happens (never on a share link).
   * A new function means another session, or a right that changed.
   */
  readonly live = input<((since?: string) => Promise<LiveUpdates>) | null>(null);

  private readonly frame = viewChild<ElementRef<HTMLIFrameElement>>('frame');
  private readonly storyList = viewChild<ElementRef<HTMLElement>>('storyList');
  private readonly journeyList = viewChild<ElementRef<HTMLElement>>('journey');
  private readonly mainArea = viewChild<ElementRef<HTMLElement>>('main');
  private readonly sideArea = viewChild<ElementRef<HTMLElement>>('side');
  protected readonly tab = signal<string>('story');
  protected readonly techOpen = signal(false);
  protected readonly chunkError = signal(false);
  /** Without PLAYER_ORIGIN the player runs on an opaque origin, where a recorded page cannot be drawn (Android images can): say so instead of a blank frame. */
  protected readonly noDomain = computed(() => this.embed()?.external === false && this.view()?.chunks[0]?.kind === 'dom');
  /** The player iframe never said `ready` (unreachable PLAYER_ORIGIN, missing /player/index.html): error + retry instead of a blank frame. */
  protected readonly playerStalled = signal(false);
  private readonly frameKey = signal(0);
  protected readonly frameKeys = computed(() => [this.frameKey()]);
  private readonly watchdog = new ReadyWatchdog(() => { if (this.alive && !this.ready) this.playerStalled.set(true); });
  /** Current position, ms from the replay origin (as reported by the player; without a replay, the row or page last chosen). */
  readonly time = signal(0);
  /** Texts of the clicked elements, read by the player in the recorded page. */
  private readonly labels = signal<ClickLabel[]>([]);
  /** Height over width of the recorded window, once the player knows it. */
  protected readonly ratio = signal<number | null>(null);
  private playing = false;
  /** The visit ended while the viewer was following: the replay stops at its end on its own. */
  private tail = false;
  private chunkFailures = 0;
  private ready = false;
  /** Seek asked before the player was ready, sent once it is. */
  private pendingSeek: number | null = null;
  private pendingPlay = false;
  private alive = true;
  /** Chunks by position (the player counts 0..N-1; stored seqs can have gaps), downloaded in parallel as the player asks for them. */
  private readonly loader = new ChunkLoader(
    // async: a synchronous throw of chunk() becomes a rejected download, handled by the retry path.
    async (i) => {
      const src = this.source(), d = this.view();
      // The loaded data must belong to the current source (it still holds the previous session while the next one loads).
      if (!src || !d || d.source !== src || i >= d.chunks.length) throw new Error('no chunk');
      return src.chunk(d.chunks[i].seq);
    },
    (i, data) => { this.chunkFailures = 0; if (this.alive) this.post({ type: 'chunk', seq: i, data }); },
    // While following, the next answers retry: only a chunk that keeps failing is worth a message.
    () => { if (!this.isLive() || ++this.chunkFailures > 5) this.chunkError.set(true); },
  );

  protected readonly data = resource({
    params: () => this.source() ?? undefined,
    loader: async ({ params: src }) => {
      const { detail, chunks } = await this.fetchAll(src);
      return this.dataOf(src, detail, chunks);
    },
  });

  private readonly grown = signal<{ base: ReplayData; data: ReplayData } | null>(null);
  protected readonly view = computed<ReplayData | undefined>(() => { const d = valueOf(this.data), g = this.grown(); return g && g.base === d ? g.data : d; });
  /** The visit is being followed. */
  protected readonly isLive = signal(false);
  /** It was, and is over (or the visitor is away): said until another session is shown. */
  private readonly over = signal(false);
  private readonly silentMs = signal(0);
  private readonly failures = signal(0);
  /** From the player: is the viewer at the latest moment, and since when does the recording show no gesture. */
  private readonly player = signal({ following: true, idleMs: 0 });
  protected readonly liveState = computed<'following' | 'behind' | 'idle' | 'lost' | 'over' | null>(() => {
    if (!this.isLive()) return this.over() ? 'over' : null;
    if (this.failures() >= LOST_AFTER) return 'lost';
    const p = this.player();
    if (p.idleMs + this.silentMs() > IDLE_MS) return 'idle';
    return p.following ? 'following' : 'behind';
  });

  /** Set when the server left events out of a very long session: the list is not the whole session and must say so. */
  protected readonly gap = computed(() => {
    const d = this.view(), o = d?.detail.omitted;
    if (!d || !d.detail.truncated || !o) return null;
    const total = d.detail.totalEvents ?? d.detail.events.length + o.count;
    return { shown: d.detail.events.length, total, count: o.count, from: offsetOf(o.from, d.origin), to: offsetOf(o.to, d.origin) };
  });

  protected readonly story = computed(() => {
    const d = this.view();
    if (!d) return { visits: [], rows: [], problems: [], source: null };
    const end = Math.max(0, Date.parse(d.detail.session.endedAt ?? '') - d.origin) || (Date.parse(d.detail.session.startedAt) - d.origin + (d.detail.session.durationMs ?? 0));
    const g = this.gap();
    return buildStory(d.detail.events, d.origin, Number.isFinite(end) ? end : 0, g ? { from: g.from, to: g.to } : null);
  });
  protected readonly visits = computed(() => this.story().visits);
  protected readonly problems = computed(() => this.story().problems);

  /** Click label per row id: the player's text when it found one (matched by time), the selector's words otherwise. */
  private readonly rowLabels = computed(() => {
    const labels = this.labels(), m = new Map<string, string>();
    if (!labels.length) return m;
    for (const r of this.story().rows) if (r.type === 'click' || r.type === 'burst') { const l = labelAt(labels, r.clicks.length ? r.clicks : [r.t]); if (l) m.set(r.id, l); }
    return m;
  });
  protected readonly rowViews = computed<RowView[]>(() => {
    const labels = this.rowLabels(), visits = this.visits(), shared = this.shared();
    const views: RowView[] = this.story().rows.map((row, i) => ({
      row, i,
      text: row.type === 'page' ? '' : rowText(this.t, row, labels.get(row.id)),
      detail: row.type === 'page' ? '' : rowDetail(this.t, row, shared),
      tone: isProblem(row) ? 'bad' : row.type === 'idle' ? 'idle' : '',
      page: row.type === 'page' ? pageName(this.t, visits[row.visit] ?? { path: '' }) : '',
    }));
    // A public share link does not name the project's custom events (technical detail); `i` keeps pointing at the story row.
    return shared ? views.filter((v) => v.row.type !== 'event') : views;
  });
  /** Problems tab: the problem rows, under their page. */
  protected readonly problemRows = computed<RowView[]>(() => {
    const out: RowView[] = [];
    let page = -1;
    const views = this.rowViews();
    for (const v of views) {
      if (!isProblem(v.row)) continue;
      if (v.row.visit !== page) {
        page = v.row.visit;
        const header = views.find((x) => x.row.type === 'page' && x.row.visit === page);
        if (header) out.push(header);
      }
      out.push(v);
    }
    return out;
  });
  protected readonly problemViews = computed(() => {
    const labels = this.rowLabels();
    const shared = this.shared();
    return this.problems().map((row: ProblemRow) => ({ row, text: problemText(this.t, row, labels.get(row.id), shared), detail: problemDetail(this.t, row, shared), tone: problemTone(row) }));
  });

  /** For the support ticket of a share link: the first problem found and the page it happened on (the first page when there is none). */
  readonly firstProblem = computed<{ page: string | null; problem: { text: string; t: number } | null }>(() => {
    const visits = this.visits(), first = this.problemViews()[0];
    const pageOf = (i: number) => { const v = visits[i]; return v ? v.url ?? pageName(this.t, v) : null; };
    if (!first) return { page: pageOf(0), problem: null };
    return { page: pageOf(first.row.visit), problem: { text: first.text, t: first.row.t } };
  });

  protected readonly rowNow = computed(() => {
    const rows = this.story().rows;
    let i = indexAt(rows, this.time());
    // A shared view has no custom event rows: the row before it on the same page.
    if (this.shared()) while (i >= 0 && rows[i].type === 'event') i--;
    // Page headers are not rows: the row before the position on that page, if any.
    return i >= 0 && rows[i].type === 'page' ? -1 : i;
  });
  protected readonly visitNow = computed(() => indexAt(this.visits(), this.time()));

  protected readonly tabs = computed<Option[]>(() => [
    { value: 'story', label: this.t('sessions.tab.story') },
    { value: 'problems', label: this.t('sessions.tab.problems', { n: this.problems().length }) },
    ...(this.shared() ? [] : [{ value: 'notes', label: this.t('sessions.tab.notes', { n: this.comments().length }) }]),
    ...(this.shared() || !this.aiTab() ? [] : [{ value: 'ai', label: this.t('sessions.tab.ai') }]),
  ]);

  /** "15 Dec 2026, 11:11 · 1 min 13 s over 5 pages. Came from the "hiver" campaign. macOS, version 2.4.1." */
  protected readonly summary = computed(() => {
    const d = this.view();
    if (!d) return '';
    const s = d.detail.session, n = this.visits().length;
    const when = this.i18n.date(s.startedAt), dur = duration(this.t, s.durationMs ?? 0);
    const parts = [n > 1 ? this.t('sessions.summary.pages', { date: when, d: dur, n }) : n === 1 ? this.t('sessions.summary.page', { date: when, d: dur }) : this.t('sessions.summary.noPage', { date: when, d: dur })];
    const src = sourceText(this.t, this.story().source);
    if (src) parts.push(src);
    if (s.os && s.appVersion) parts.push(this.t('sessions.summary.osVersion', { os: s.os, v: s.appVersion }));
    else if (s.os) parts.push(this.t('sessions.summary.os', { os: s.os }));
    else if (s.appVersion) parts.push(this.t('sessions.summary.version', { v: s.appVersion }));
    return parts.join(' ');
  });

  protected readonly missing = computed(() => missingView(replayInfo(this.view()?.detail)));
  protected readonly partial = computed(() => { const i = replayInfo(this.view()?.detail); return i?.status === 'partial' ? i : null; });

  protected readonly network = computed(() => { const d = this.view(); return d ? buildNetwork(d.detail.events, d.origin) : []; });
  protected readonly consoleItems = computed(() => { const d = this.view(); return d ? buildConsole(d.detail.events, d.origin) : []; });
  /** Raw events for the technical detail: name and the one prop that says most. */
  protected readonly techEvents = computed(() => {
    const d = this.view();
    if (!d) return [];
    const s = (v: unknown) => (typeof v === 'string' ? v.slice(0, 300) : '');
    return d.detail.events.map((e) => {
      const p = e.props ?? {};
      return { t: offsetOf(e.ts, d.origin), name: e.name.slice(0, 120), label: s(p['selector']) || s(p['message']) || s(p['url']) || s(p['screen']) || s(p['type']) };
    });
  });

  constructor() {
    const onMessage = (e: MessageEvent) => {
      if (e.source !== this.frame()?.nativeElement.contentWindow) return; // only our own player frame
      const m = parsePlayerMessage(e.data);
      if (!m) return;
      if (m.type === 'ready') { this.watchdog.ready(); this.playerStalled.set(false); this.onReady(); }
      else if (m.type === 'needChunk') this.loader.want(m.seq);
      else if (m.type === 'time') {
        this.time.set(m.current);
        // The end of a live visit is no reason to go on to the next replay, neither while it happens nor when it stops under the viewer.
        if (reachedEnd(this.playing, m)) { if (!this.isLive() && !this.tail) this.ended.emit(); this.tail = false; }
        this.playing = m.playing;
      }
      else if (m.type === 'labels') { if (m.items.length) this.labels.update((cur) => mergeLabels(cur, m.items)); }
      else if (m.type === 'live') this.player.set({ following: m.following, idleMs: m.idleMs });
      else if (m.type === 'pageSize') this.ratio.set(m.height / m.width);
      else if (m.type === 'skipInactive') saveSkipInactivePref((k, v) => store.set(k, v), m.value);
    };
    addEventListener('message', onMessage);
    inject(DestroyRef).onDestroy(() => { this.alive = false; this.watchdog.disarm(); removeEventListener('message', onMessage); });

    // A new iframe (first display, session change, retry): the player has a limited time to say `ready`.
    effect(() => { if (this.frame()) untracked(() => { if (!this.ready) this.watchdog.arm(); }); });

    effect(() => { const d = valueOf(this.data); if (d) untracked(() => { this.loaded.emit(d.detail); this.reset(); }); });
    // Follows the visit once the session is loaded and the view is allowed. The data of the previous session never starts it.
    effect((onCleanup) => {
      const d = valueOf(this.data), fetch = this.live();
      if (!d || d.source !== this.source() || !fetch) return;
      onCleanup(untracked(() => this.follow(d, fetch)));
    });
    effect(() => { const c = this.comments(); untracked(() => { if (this.view()) this.post({ type: 'markers', items: this.markers(c) }); }); });
    // Problem sentences change with the labels the player finds (and the language): the bar's tooltips follow.
    effect(() => { this.problemViews(); untracked(() => { if (this.view()) this.post({ type: 'markers', items: this.markers() }); }); });
    effect(() => { this.segments(); untracked(() => { if (this.view()) this.post({ type: 'segments', items: this.segments() }); }); });
    // Requests and logs of a live visit reach the player's panel as they come (a load sends them whole).
    effect(() => { const n = this.network(), c = this.consoleItems(); untracked(() => { if (this.isLive() && !this.shared()) this.sendTechnical(n, c); }); });
    // Following: the page being visited stays in view in the journey, where new pages are added on the right.
    effect(() => {
      const i = this.visitNow(), list = this.journeyList()?.nativeElement;
      if (i < 0 || !list || !untracked(this.isLive)) return;
      const el = list.children[i] as HTMLElement | undefined;
      if (el) list.scrollTo?.({ left: el.offsetLeft - list.offsetLeft - (list.clientWidth - el.offsetWidth) / 2 });
    });
    effect(() => { const lang = this.i18n.lang(); untracked(() => this.post({ type: 'lang', value: lang })); });
    effect(() => { const th = this.theme(); const rm = this.settings.reducedMotion(); untracked(() => { this.post({ type: 'theme', value: th }); this.post({ type: 'reducedMotion', value: rm }); }); });
    // A shared view never shows the notes: fall back to the story.
    effect(() => { if ((this.shared() && (this.tab() === 'notes' || this.tab() === 'ai')) || (!this.aiTab() && this.tab() === 'ai')) untracked(() => this.tab.set('story')); });
    // Keep the current row in view in the side list when the position moves (playback, a seek), without moving the page itself.
    // Only on a change of row: a list scrolled by hand while paused stays where it was put.
    effect(() => {
      const i = this.rowNow(), list = this.storyList()?.nativeElement;
      if (i < 0 || !list) return;
      untracked(() => {
        const el = list.querySelector<HTMLElement>(`button[data-i="${i}"]`);
        if (!el) return; // not in the list shown (Problems tab)
        const top = el.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop, h = list.clientHeight;
        if (top < list.scrollTop + 32 || top > list.scrollTop + h - 64) list.scrollTo({ top: Math.max(0, top - h / 3) });
      });
    });
  }

  private theme(): 'light' | 'dark' {
    const t = this.settings.value().theme;
    return t === 'system' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : t;
  }

  /** Progress bar pins: the problems (not every click) and the comments. Sent whole each time: the player replaces its list. */
  private markers(c = this.comments()): Marker[] {
    const kind = (r: ProblemRow): Marker['kind'] => r.type === 'request' || (r.type === 'click' && r.request) ? 'network' : r.type === 'error' ? 'error' : r.type === 'burst' && !r.errors && !r.rage ? 'dead' : r.type === 'burst' && !r.errors ? 'rage' : 'errorclick';
    return [...this.problemViews().map((p) => ({ t: p.row.t, kind: kind(p.row), label: p.text.slice(0, 200) })), ...commentMarkers(c)];
  }
  /** Pages of the visit on the progress bar. */
  protected readonly segments = computed(() => this.visits().map((v) => ({ start: v.t, end: v.end, label: pageName(this.t, v).slice(0, 80), ...(v.url ? { url: v.url } : {}) })));

  private reset(): void {
    this.watchdog.disarm(); this.playing = false; this.ready = false; this.pendingSeek = null; this.pendingPlay = false; this.loader.reset(); this.chunkError.set(false); this.playerStalled.set(false);
    this.tail = false; this.chunkFailures = 0; this.sent = { net: 0, con: 0 };
    this.time.set(0); this.ratio.set(null); this.labels.set([]); this.techOpen.set(false);
  }

  private post(m: ParentMessage): void {
    const target = this.embed()?.target; // the external player's origin; '*' only for the internal one (opaque origin)
    // nosemgrep: javascript.browser.security.wildcard-postmessage-configuration.wildcard-postmessage-configuration
    if (this.ready && target) this.frame()?.nativeElement.contentWindow?.postMessage(m, target);
  }

  private onReady(): void {
    const d = this.view();
    if (!d || !d.chunks.length) return;
    this.ready = true;
    this.post({ type: 'lang', value: this.i18n.lang() });
    this.post({ type: 'theme', value: this.theme() });
    this.post({ type: 'reducedMotion', value: this.settings.reducedMotion() });
    this.post({ type: 'skipInactive', value: skipInactivePref((k) => store.get(k)) });
    this.sendReplay(d);
    const to = jumpTarget(this.at(), d.origin);
    if (to !== null) this.post({ type: 'seek', ms: Math.max(0, to - LEAD_MS) });
    if (this.pendingSeek !== null) { this.post({ type: 'seek', ms: this.pendingSeek }); this.pendingSeek = null; }
    if (this.autoplay() || this.pendingPlay) this.post({ type: 'play' });
    this.pendingPlay = false;
  }

  /** The recording and what is drawn around it: at the start, and when the index has to be replaced. */
  private sendReplay(d: ReplayData): void {
    this.post({ type: 'load', mode: d.chunks[0].kind, meta: loadMeta(d.chunks, d.detail.session.durationMs, pageBase(d.detail.events), this.isLive()) });
    this.post({ type: 'markers', items: this.markers() });
    this.post({ type: 'segments', items: this.segments() });
    if (!this.shared()) { this.sent = { net: -1, con: -1 }; this.sendTechnical(this.network(), this.consoleItems()); } // the technical detail never reaches a public share link
  }
  /** Lengths last sent: these lists only grow, and rebuilding the player's panel every two seconds for nothing would undo a scroll. */
  private sent = { net: 0, con: 0 };
  private sendTechnical(net: ReturnType<typeof buildNetwork>, con: ReturnType<typeof buildConsole>): void {
    if (!this.ready) return;
    if (net.length !== this.sent.net) { this.sent.net = net.length; this.post({ type: 'network', items: net }); }
    if (con.length !== this.sent.con) { this.sent.con = con.length; this.post({ type: 'console', items: con }); }
  }

  // ---- live visit ----
  private async fetchAll(src: ReplaySource): Promise<{ detail: SessionDetail; chunks: ChunkInfo[] }> {
    const [detail, chunks] = await Promise.all([src.detail(), src.chunks().catch((e: unknown) => { if (e instanceof HttpErrorResponse && e.status === 404) return [] as ChunkInfo[]; throw e; })]);
    return { detail, chunks };
  }
  private dataOf(source: ReplaySource, detail: SessionDetail, chunks: ChunkInfo[]): ReplayData { return { source, detail, chunks, origin: replayOrigin(chunks, detail.session.startedAt) }; }

  /** Follows the visit of `base`, or watches for its visitor to come back when it ended a short time ago. Returns how to stop. */
  private follow(base: ReplayData, fetch: (since?: string) => Promise<LiveUpdates>): () => void {
    this.over.set(false); this.failures.set(0); this.silentMs.set(0); this.player.set({ following: true, idleMs: 0 });
    const now = (): ReplayData => this.view() ?? base;
    const first = now().detail.session, live = !!first.live;
    if (!live && !(Date.now() - Date.parse(first.endedAt) < RESUME_WINDOW_MS)) return () => undefined;
    const index = new LiveChunks();
    let active = true, unfinished = false;
    const show = (data: ReplayData): void => this.grown.set({ base, data });
    /** The chunks the player does not have yet; the loader finds them in the view, so it is set first. */
    const grow = (detail: SessionDetail, incoming: ChunkInfo[]): void => {
      const cur = now(), chunks = index.add(cur.chunks, incoming, Date.now());
      show({ ...cur, detail, chunks });
      if (chunks !== cur.chunks) this.post({ type: 'chunks', items: chunkEntries(chunks, cur.chunks.length) });
    };
    const reload = async (): Promise<void> => {
      const all = await this.fetchAll(base.source);
      if (active) grow(all.detail, all.chunks);
    };
    /** The visit is over: its final state (complete list of events, why a part is missing) and the chunks that came too late for their place. */
    const finish = async (): Promise<void> => {
      const all = await this.fetchAll(base.source);
      if (!active) return;
      const cur = now(), late = index.skipped || all.chunks.length !== cur.chunks.length;
      if (!late) { show({ ...cur, detail: all.detail }); return; }
      index.skipped = false;
      const at = this.time(), playing = this.playing;
      show(this.dataOf(base.source, all.detail, all.chunks));
      this.loader.reset(); // positions moved
      if (!this.ready || !all.chunks.length) return;
      this.sendReplay(now());
      this.post({ type: 'seek', ms: at });
      if (playing) this.post({ type: 'play' });
    };
    const setLive = (on: boolean, more = true): void => {
      if (on === this.isLive()) return;
      this.tail = !on && this.playing;
      this.isLive.set(on); this.over.set(!on && more);
      this.post({ type: 'live', value: on });
    };
    if (live) {
      this.isLive.set(true);
      // The right to follow became known after the replay was handed to the player: start over at the latest moment, unless it is being watched.
      if (this.ready && !this.playing && this.time() === 0) this.sendReplay(now()); else this.post({ type: 'live', value: true });
    }
    const feed = new LiveFeed({
      fetch, reload,
      update: async (u) => {
        const cur = now();
        if (!cur.chunks.length && u.chunks.length) { this.data.reload(); return; } // the recording started after the page was opened
        this.silentMs.set(u.silentMs ?? 0);
        if (u.live) setLive(true);
        if (u.overflow) await reload();
        else {
          const events = mergeEvents(cur.detail.events, u.events), added = events.length - cur.detail.events.length;
          grow({ ...cur.detail, session: { ...u.session, viewed: cur.detail.session.viewed, live: u.live }, events, ...(cur.detail.totalEvents === undefined ? {} : { totalEvents: cur.detail.totalEvents + added }) }, u.chunks);
        }
        if (!active) return;
        if (!u.live && this.isLive()) { setLive(false, u.enabled); unfinished = true; }
        if (unfinished && !u.live) { await finish(); unfinished = false; } // a failure is tried again with the next answer
        if (!this.chunkError()) this.loader.retry();
      },
      failures: (n) => this.failures.set(n),
      stopped: () => { if (this.isLive()) { setLive(false, false); show({ ...now(), detail: { ...now().detail, session: { ...now().detail.session, live: false } } }); } },
    }, live);
    return () => { active = false; feed.stop(); if (this.isLive()) { this.isLive.set(false); this.post({ type: 'live', value: false }); } this.over.set(false); };
  }

  /** The frame finished loading: the player's countdown starts (again) from here. */
  protected onFrameLoad(): void { if (!this.ready) this.watchdog.arm(); }
  /** Retry after a silent player: remounts the iframe (the effect above re-arms the countdown). */
  protected reloadPlayer(): void { this.watchdog.disarm(); this.playerStalled.set(false); this.ready = false; this.playing = false; this.frameKey.update((k) => k + 1); }
  protected resume(): void { this.chunkError.set(false); this.loader.retry(); }
  /** Seeks to an exact offset (comments) and gives the focus back to the player. */
  seek(ms: number): void {
    if (!this.view()?.chunks.length) { this.time.set(Math.max(0, ms)); return; } // no replay: the position only moves the highlight
    if (!this.ready) { this.pendingSeek = Math.max(0, ms); return; } // still loading: applied once the player is ready
    this.post({ type: 'seek', ms: Math.max(0, ms) }); this.frame()?.nativeElement.focus();
  }
  /** Seeks the player to `ms` (player time), with the usual lead-in. */
  seekTo(ms: number): void { this.seek(Math.max(0, ms - LEAD_MS)); }
  protected jump(i: { t: number }): void { this.seekTo(i.t); } // waits for the player when it is not ready yet (it was dropped silently)
  /**
   * A row, a problem or a page was chosen: move the replay there (a little before, except for a page), or just highlight it without a replay.
   * `reveal` (problems card, journey: above the player): scrolls the player into view, it can be below the fold. Without a replay,
   * the story list instead, where the chosen row is highlighted (on a narrow screen it sits below the "no recording" panel).
   */
  protected go(ms: number, lead = true, reveal = false): void {
    const hasReplay = !!this.view()?.chunks.length;
    if (reveal) (hasReplay ? this.mainArea() : this.sideArea())?.nativeElement.scrollIntoView?.({ block: 'nearest', behavior: this.settings.reducedMotion() ? 'auto' : 'smooth' });
    if (!this.view()?.chunks.length) { this.time.set(ms); return; }
    if (lead) this.seekTo(ms); else this.seek(ms);
  }

  /** A page of the journey: once it is drawn. The page view is sent first, and the recording still shows the previous page then. */
  protected showPage(v: { t: number; end: number }): void { this.go(Math.min(v.t + PAGE_SHOWN_MS, Math.max(v.t, v.end)), false, true); }
  /** The play arrow of a problem: plays from a little before it. */
  protected play(ms: number): void {
    this.go(ms, true, true);
    if (this.ready) this.post({ type: 'play' }); else this.pendingPlay = true; // like the seek: once the player is ready
  }

  protected pageName(v: { path: string }): string { return pageName(this.t, v); }
  protected duration(ms: number): string { return duration(this.t, ms); }
  protected seenText(pct: number): string { return seenText(this.t, pct); }
}
