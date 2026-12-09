import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, ElementRef, inject, input, output, resource, signal, untracked, viewChild } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { ChunkInfo, SessionComment, SessionDetail } from '../../core/api-observe';
import { I18n } from '../../core/i18n';
import { PlayerFrame } from './player-frame';
import { Settings } from '../../core/settings';
import { Badge, EmptyState, Select, Skeleton } from '../../ui';
import { fmtDuration, valueOf } from '../observe/format';
import { LoadError } from '../observe/load-error';
import { ChunkLoader } from './chunk-loader';
import { ReadyWatchdog } from './ready-watchdog';
import { ParentMessage, Segment, parsePlayerMessage } from './player-protocol';
import { ItemKind, TimelineItem, buildConsole, buildNetwork, buildTimeline, commentMarkers, jumpTarget, loadMeta, pageBase, reachedEnd, replayOrigin, saveSkipInactivePref, skipInactivePref, toMarkers } from './player.logic';
import { store } from '../../core/storage';

/** Where a replay comes from: the admin API or a public share link. */
export interface ReplaySource {
  detail(): Promise<SessionDetail>;
  chunks(): Promise<ChunkInfo[]>;
  chunk(seq: number): Promise<unknown>;
}

/** ms from the replay origin, 0 for a date that does not parse. */
const offsetOf = (iso: string, origin: number): number => { const t = Date.parse(iso) - origin; return Number.isFinite(t) ? Math.max(0, t) : 0; };

const LEAD_MS = 2000; // context shown before an event when jumping to it
const FILTERS = ['all', 'click', 'error', 'network', 'custom', 'frustration', 'page'] as const;

/**
 * Sandboxed replay (SEC-07): the player runs in an iframe with `sandbox="allow-scripts"` (opaque origin, no cookies).
 * This component is its only link to the data: it fetches the chunks the player asks for with the user's credentials (several at a time)
 * and forwards them by postMessage, so playback starts before the whole session is downloaded.
 */
@Component({
  selector: 'st-session-replay',
  imports: [Badge, EmptyState, LoadError, Select, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (data.error()) {
      <st-load-error (retry)="data.reload()" />
    } @else {
      <st-skeleton [loading]="!data.hasValue()" [lines]="8">
        @if (valueOf(data); as d) {
          <div class="layout">
            <div class="main">
              @if (d.chunks.length) {
                @if (embed(); as e) {
                  <!-- sandbox must be static (Angular forbids binding it). allow-same-origin only for a player on another origin (SEC-07). -->
                  <!-- The one-item @for remounts the iframe (new key) when the player never answered and the user retries. -->
                  @for (k of frameKeys(); track k) {
                    @if (e.external) { <iframe #frame class="player" [src]="e.url" sandbox="allow-scripts allow-same-origin" allow="fullscreen" [title]="t('sessions.playerTitle')" (load)="onFrameLoad()"></iframe> }
                    @else { <iframe #frame class="player" src="/player/index.html" sandbox="allow-scripts" allow="fullscreen" [title]="t('sessions.playerTitle')" (load)="onFrameLoad()"></iframe> }
                  }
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
              } @else {
                <st-empty-state [title]="t('sessions.noReplay')" [description]="t('sessions.noReplayHint')" [help]="'replays'" />
              }
            </div>
            <aside class="side" [attr.aria-label]="t('sessions.timeline')">
              <st-select [options]="filterOptions()" [(value)]="filter" [label]="t('sessions.timeline')" [hideLabel]="true" />
              @if (gap(); as g) {
                <p class="notice small" role="status">{{ t('sessions.timelineTruncated', { shown: g.shown, total: g.total, count: g.count, from: clock(g.from), to: clock(g.to) }) }}</p>
              }
              @if (visible().length) {
                <ol class="items">
                  @for (i of visible(); track $index) {
                    <li>
                      <button type="button" class="item" [class.now]="i === current()" [attr.aria-current]="i === current() ? 'time' : null" [disabled]="!d.chunks.length" (click)="jump(i)" [title]="i.label">
                        <span class="t num">{{ clock(i.t) }}</span>
                        <st-badge [tone]="tone(i.kind)">{{ t('sessions.kind.' + i.kind) }}</st-badge>
                        <span class="label">{{ i.label }}</span>
                      </button>
                    </li>
                  }
                </ol>
              } @else {
                <p class="muted small">{{ t('sessions.noEvents') }}</p>
              }
              <ng-content select="[replay-side]" />
            </aside>
          </div>
        }
      </st-skeleton>
    }
  `,
  styles: `
    :host { display: block; container-type: inline-size; }
    .layout { display: grid; gap: var(--sp-4); grid-template-columns: minmax(0, 1fr) 340px; align-items: start; }
    .player { width: 100%; height: min(70vh, 640px); min-height: 320px; border: 1px solid var(--border); border-radius: var(--r-card); background: var(--surface); display: block; }
    .side { display: grid; gap: var(--sp-3); max-height: min(70vh, 640px); grid-template-rows: auto minmax(0, 1fr) auto; }
    .items { list-style: none; margin: 0; padding: 0; overflow-y: auto; border: 1px solid var(--border); border-radius: var(--r-card); background: var(--surface); }
    /* Long sessions have thousands of entries: rows outside the scroll area skip layout and paint (the size hint keeps the scrollbar stable). */
    .items li { content-visibility: auto; contain-intrinsic-block-size: auto var(--hit); }
    .item { display: grid; grid-template-columns: 3.5rem auto minmax(0, 1fr); gap: var(--sp-2); align-items: center; width: 100%; text-align: left; border: 0; background: none; padding: var(--sp-2) var(--sp-3); min-height: var(--hit); cursor: pointer; border-bottom: 1px solid var(--border); }
    .item:hover:not(:disabled), .item:focus-visible { background: var(--surface-2); } .item.now { background: var(--primary-tint); }
    .notice { margin: 0; padding: var(--sp-3); border-radius: var(--r-control); background: var(--surface-2); border: 1px solid var(--border); }
    .t { color: var(--text-2); font-size: var(--fs-13); } .label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--fs-13); }
    @container (max-width: 820px) { .layout { grid-template-columns: minmax(0, 1fr); } .side { max-height: 360px; } .player { height: 60vh; } }
  `,
})
export class SessionReplay {
  protected readonly t = inject(I18n).t;
  protected readonly valueOf = valueOf;
  private readonly settings = inject(Settings);
  private readonly playerFrame = inject(PlayerFrame);
  protected readonly embed = this.playerFrame.embed;
  protected readonly playerConfigFailed = this.playerFrame.failed;
  protected retryPlayerConfig(): void { this.playerFrame.retry(); }
  readonly source = input.required<ReplaySource | null>();
  /** Event timestamp (ISO) or offset in ms to jump to once loaded. */
  readonly at = input<string | null>(null);
  readonly loaded = output<SessionDetail>();
  /** Comments of the session, drawn as 'comment' markers on the progress bar. */
  readonly comments = input<SessionComment[]>([]);
  /** Start playing as soon as the player is ready (autoplay chain). */
  readonly autoplay = input(false);
  /** The replay played to its end. */
  readonly ended = output<void>();
  /** Phases drawn under the player track (AI summary); [] clears them. */
  readonly segments = input<Segment[]>([]);

  private readonly frame = viewChild<ElementRef<HTMLIFrameElement>>('frame');
  protected readonly filter = signal<string>('all');
  protected readonly chunkError = signal(false);
  /** The player iframe never said `ready` (unreachable PLAYER_ORIGIN, missing /player/index.html): error + retry instead of a blank frame. */
  protected readonly playerStalled = signal(false);
  private readonly frameKey = signal(0);
  protected readonly frameKeys = computed(() => [this.frameKey()]);
  private readonly watchdog = new ReadyWatchdog(() => { if (this.alive && !this.ready) this.playerStalled.set(true); });
  /** Current position, ms from the replay origin (as reported by the player). */
  readonly time = signal(0);
  private playing = false;
  private ready = false;
  /** Seek asked before the player was ready, sent once it is. */
  private pendingSeek: number | null = null;
  private alive = true;
  /** Chunks by position (the player counts 0..N-1; stored seqs can have gaps), downloaded in parallel as the player asks for them. */
  private readonly loader = new ChunkLoader(
    // async: a synchronous throw of chunk() becomes a rejected download, handled by the retry path.
    async (i) => {
      const src = this.source(), d = valueOf(this.data);
      // The loaded data must belong to the current source (it still holds the previous session while the next one loads).
      if (!src || !d || d.source !== src || i >= d.chunks.length) throw new Error('no chunk');
      return src.chunk(d.chunks[i].seq);
    },
    (i, data) => { if (this.alive) this.post({ type: 'chunk', seq: i, data }); },
    () => this.chunkError.set(true),
  );

  protected readonly data = resource({
    params: () => this.source() ?? undefined,
    loader: async ({ params: src }) => {
      const [detail, chunks] = await Promise.all([src.detail(), src.chunks().catch((e: unknown) => { if (e instanceof HttpErrorResponse && e.status === 404) return [] as ChunkInfo[]; throw e; })]);
      return { source: src, detail, chunks, origin: replayOrigin(chunks, detail.session.startedAt) };
    },
  });
  protected readonly items = computed<TimelineItem[]>(() => { const d = valueOf(this.data); return d ? buildTimeline(d.detail.events, d.origin) : []; });
  protected readonly visible = computed(() => {
    const f = this.filter();
    return this.items().filter((i) => f === 'all' || i.kind === f || (f === 'frustration' && (i.kind === 'rage' || i.kind === 'dead' || i.kind === 'errorclick')));
  });
  /** Set when the server left events out of a very long session: the list is not the whole session and must say so. */
  protected readonly gap = computed(() => {
    const d = valueOf(this.data), o = d?.detail.omitted;
    if (!d || !d.detail.truncated || !o) return null;
    const total = d.detail.totalEvents ?? d.detail.events.length + o.count;
    return { shown: d.detail.events.length, total, count: o.count, from: offsetOf(o.from, d.origin), to: offsetOf(o.to, d.origin) };
  });
  protected readonly filterOptions = computed(() => FILTERS.map((v) => ({ value: v, label: this.t('sessions.filter.' + v) })));
  protected readonly current = computed(() => { const now = this.time(); let cur: TimelineItem | undefined; for (const i of this.items()) if (i.t <= now) cur = i; return cur; });

  constructor() {
    const onMessage = (e: MessageEvent) => {
      if (e.source !== this.frame()?.nativeElement.contentWindow) return; // only our own player frame
      const m = parsePlayerMessage(e.data);
      if (!m) return;
      if (m.type === 'ready') { this.watchdog.ready(); this.playerStalled.set(false); this.onReady(); }
      else if (m.type === 'needChunk') this.loader.want(m.seq);
      else if (m.type === 'time') {
        this.time.set(m.current);
        if (reachedEnd(this.playing, m)) this.ended.emit();
        this.playing = m.playing;
      }
      else if (m.type === 'skipInactive') saveSkipInactivePref((k, v) => store.set(k, v), m.value);
    };
    addEventListener('message', onMessage);
    inject(DestroyRef).onDestroy(() => { this.alive = false; this.watchdog.disarm(); removeEventListener('message', onMessage); });

    // A new iframe (first display, session change, retry): the player has a limited time to say `ready`.
    effect(() => { if (this.frame()) untracked(() => { if (!this.ready) this.watchdog.arm(); }); });

    effect(() => { const d = valueOf(this.data); if (d) untracked(() => { this.loaded.emit(d.detail); this.reset(); }); });
    effect(() => { const c = this.comments(); untracked(() => { if (valueOf(this.data)) this.post({ type: 'markers', items: this.markers(c) }); }); });
    effect(() => { const items = this.segments(); untracked(() => this.post({ type: 'segments', items })); });
    effect(() => { const th = this.theme(); const rm = this.settings.reducedMotion(); untracked(() => { this.post({ type: 'theme', value: th }); this.post({ type: 'reducedMotion', value: rm }); }); });
  }

  private theme(): 'light' | 'dark' {
    const t = this.settings.value().theme;
    return t === 'system' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : t;
  }

  private markers(c = this.comments()) { return [...toMarkers(this.items()), ...commentMarkers(c)]; }

  private reset(): void { this.watchdog.disarm(); this.playing = false; this.ready = false; this.pendingSeek = null; this.loader.reset(); this.chunkError.set(false); this.playerStalled.set(false); this.time.set(0); }

  private post(m: ParentMessage): void {
    const target = this.embed()?.target; // the external player's origin; '*' only for the internal one (opaque origin)
    // nosemgrep: javascript.browser.security.wildcard-postmessage-configuration.wildcard-postmessage-configuration
    if (this.ready && target) this.frame()?.nativeElement.contentWindow?.postMessage(m, target);
  }

  private onReady(): void {
    const d = valueOf(this.data);
    if (!d || !d.chunks.length) return;
    this.ready = true;
    this.post({ type: 'theme', value: this.theme() });
    this.post({ type: 'reducedMotion', value: this.settings.reducedMotion() });
    this.post({ type: 'skipInactive', value: skipInactivePref((k) => store.get(k)) });
    this.post({ type: 'load', mode: d.chunks[0].kind, meta: loadMeta(d.chunks, d.detail.session.durationMs, pageBase(d.detail.events)) });
    this.post({ type: 'markers', items: this.markers() });
    this.post({ type: 'network', items: buildNetwork(d.detail.events, d.origin) });
    this.post({ type: 'console', items: buildConsole(d.detail.events, d.origin) });
    this.post({ type: 'segments', items: this.segments() });
    const to = jumpTarget(this.at(), d.origin);
    if (to !== null) this.post({ type: 'seek', ms: Math.max(0, to - LEAD_MS) });
    if (this.pendingSeek !== null) { this.post({ type: 'seek', ms: this.pendingSeek }); this.pendingSeek = null; }
    if (this.autoplay()) this.post({ type: 'play' });
  }

  /** The frame finished loading: the player's countdown starts (again) from here. */
  protected onFrameLoad(): void { if (!this.ready) this.watchdog.arm(); }
  /** Retry after a silent player: remounts the iframe (the effect above re-arms the countdown). */
  protected reloadPlayer(): void { this.watchdog.disarm(); this.playerStalled.set(false); this.ready = false; this.playing = false; this.frameKey.update((k) => k + 1); }
  protected resume(): void { this.chunkError.set(false); this.loader.retry(); }
  /** Seeks to an exact offset (comments) and gives the focus back to the player. */
  seek(ms: number): void {
    if (!this.ready) { this.pendingSeek = Math.max(0, ms); return; } // still loading: applied once the player is ready
    this.post({ type: 'seek', ms: Math.max(0, ms) }); this.frame()?.nativeElement.focus();
  }
  /** Seeks the player to `ms` (player time), with the usual lead-in. */
  seekTo(ms: number): void { this.seek(Math.max(0, ms - LEAD_MS)); }
  protected jump(i: TimelineItem): void { this.seekTo(i.t); } // both wait for the player when it is not ready yet (they were dropped silently)
  protected clock(ms: number): string { return fmtDuration(ms); }
  protected tone(k: ItemKind) { return k === 'error' || k === 'rage' || k === 'errorclick' ? 'danger' : k === 'network' || k === 'dead' ? 'warning' : k === 'custom' ? 'primary' : 'neutral'; }
}
