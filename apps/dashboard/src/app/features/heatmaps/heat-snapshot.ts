import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, effect, inject, input, output, untracked, viewChild } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { AnalyticsApi } from '../../core/api-analytics';
import { I18n } from '../../core/i18n';
import { Settings } from '../../core/settings';
import { PlayerFrame } from '../sessions/player-frame';
import { ReadyWatchdog } from '../sessions/ready-watchdog';
import { parsePlayerMessage, ParentMessage } from '../sessions/player-protocol';
import { snapshotKey, snapshotMeta } from './heatmaps.logic';

/**
 * The page behind the heatmap: the replay player (sandboxed iframe) in its 'page' view, i.e. the whole recorded document scaled to
 * the frame width with no controls, loaded up to the chunk to show and paused there. Same postMessage contract as the session replay
 * (packages/player/README.md). The player reports the recorded document size (`pageSize`): the parent sizes the sheet from it, so
 * the frame and the click overlay share one coordinate space and scroll together.
 */
@Component({
  selector: 'st-heat-snapshot',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `@if (embed(); as e) {
    @if (e.external) { <iframe #frame [src]="e.url" sandbox="allow-scripts allow-same-origin" [title]="t('heatmaps.snapshotTitle')" tabindex="-1" (load)="onFrameLoad()"></iframe> }
    @else { <iframe #frame src="/player/index.html" sandbox="allow-scripts" [title]="t('heatmaps.snapshotTitle')" tabindex="-1" (load)="onFrameLoad()"></iframe> }
  }`,
  styles: `:host { position: absolute; inset: 0; } iframe { width: 100%; height: 100%; border: 0; background: var(--surface); display: block; }`,
})
export class HeatSnapshot {
  readonly project = input.required<string>();
  readonly sessionId = input.required<string>();
  readonly showSeq = input.required<number>();
  readonly showAt = input.required<string>();
  readonly href = input('');
  /** Recorded document size (CSS px), from the player; `key` = the snapshot it belongs to (snapshotKey). */
  readonly pageSize = output<{ key: string; width: number; height: number }>();
  /** The snapshot `key` could not be loaded. */
  readonly failed = output<string>();
  private readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  private readonly api = inject(AnalyticsApi);
  private readonly settings = inject(Settings);
  protected readonly embed = inject(PlayerFrame).embed;
  private readonly frame = viewChild<ElementRef<HTMLIFrameElement>>('frame');
  private ready = false;
  private run = 0;
  private loaded = ''; // key of the snapshot the player holds
  /** The player never said `ready` (unreachable PLAYER_ORIGIN, missing /player/index.html): report the snapshot as failed so the page offers a retry. */
  private readonly watchdog = new ReadyWatchdog(() => { if (!this.ready) this.failed.emit(this.key()); });
  private key(): string { return snapshotKey({ sessionId: this.sessionId(), showSeq: this.showSeq(), showAt: this.showAt() }); }

  constructor() {
    const onMsg = (e: MessageEvent) => {
      if (e.source !== this.frame()?.nativeElement.contentWindow) return;
      const m = parsePlayerMessage(e.data);
      if (m?.type === 'ready') { this.ready = true; this.watchdog.ready(); void this.feed(); }
      else if (m?.type === 'pageSize' && this.loaded) this.pageSize.emit({ key: this.loaded, width: m.width, height: m.height });
    };
    addEventListener('message', onMsg);
    inject(DestroyRef).onDestroy(() => { this.watchdog.disarm(); removeEventListener('message', onMsg); });
    effect(() => { if (this.frame()) untracked(() => { if (!this.ready) this.watchdog.arm(); }); });
    // Another page / period picked: the same iframe is kept, the player is reloaded with the new snapshot.
    effect(() => { this.project(); this.sessionId(); this.showSeq(); this.showAt(); this.href(); untracked(() => { if (this.ready) void this.feed(); }); });
    effect(() => { const lang = this.i18n.lang(); untracked(() => this.post({ type: 'lang', value: lang })); });
    effect(() => { const th = this.theme(); untracked(() => this.post({ type: 'theme', value: th })); });
  }

  protected onFrameLoad(): void { if (!this.ready) this.watchdog.arm(); }

  private theme(): 'light' | 'dark' {
    const t = this.settings.value().theme;
    return t === 'system' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : t;
  }

  // External player: pinned to its origin. Internal one: opaque origin, '*' is the only possible target (see PlayerFrame).
  private post(m: ParentMessage) {
    const target = this.embed()?.target;
    // nosemgrep: javascript.browser.security.wildcard-postmessage-configuration.wildcard-postmessage-configuration
    if (this.ready && target) this.frame()?.nativeElement.contentWindow?.postMessage(m, target);
  }

  private async feed(): Promise<void> {
    const run = ++this.run;
    const p = this.project(), s = this.sessionId(), showSeq = this.showSeq(), key = this.key();
    try {
      const chunks = (await firstValueFrom(this.api.replayChunks(p, s))).filter((c) => c.kind === 'dom');
      const { seqs, meta, seekMs } = snapshotMeta(chunks, showSeq, this.showAt(), this.href());
      if (run !== this.run) return;
      if (!seqs.includes(showSeq)) throw new Error('snapshot chunk missing');
      this.post({ type: 'lang', value: this.i18n.lang() });
      this.post({ type: 'theme', value: this.theme() });
      this.post({ type: 'view', value: 'page' });
      this.loaded = key;
      this.post({ type: 'load', mode: 'dom', meta });
      for (const [i, n] of seqs.entries()) {
        const data = await firstValueFrom(this.api.replayChunk(p, s, n));
        if (run !== this.run) return; // superseded by a newer snapshot
        this.post({ type: 'chunk', seq: i, data });
      }
      this.post({ type: 'seek', ms: seekMs });
      this.post({ type: 'pause' });
    } catch {
      if (run === this.run) this.failed.emit(key);
    }
  }
}
