import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, inject, input, signal, viewChild } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { AnalyticsApi } from '../../core/api-analytics';
import { I18n } from '../../core/i18n';
import { PlayerFrame } from '../sessions/player-frame';
import { snapshotMeta } from './heatmaps.logic';

/**
 * The page behind the heatmap: the replay player (sandboxed iframe, opaque origin) loaded up to the chunk that holds the
 * rrweb FullSnapshot, then paused. Same postMessage contract as the session replay (packages/player/README.md).
 */
@Component({
  selector: 'st-heat-snapshot',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `@if (embed(); as e) {
    @if (e.external) { <iframe #frame [src]="e.url" sandbox="allow-scripts allow-same-origin" [title]="t('heatmaps.snapshotTitle')"></iframe> }
    @else { <iframe #frame src="/player/index.html" sandbox="allow-scripts" [title]="t('heatmaps.snapshotTitle')"></iframe> }
  }`,
  styles: `:host { position: absolute; inset: 0; } iframe { width: 100%; height: 100%; border: 0; background: var(--surface); }`,
})
export class HeatSnapshot {
  readonly project = input.required<string>();
  readonly sessionId = input.required<string>();
  readonly seq = input.required<number>();
  readonly pageViewAt = input('');
  readonly failed = signal(false);
  protected readonly t = inject(I18n).t;
  private readonly api = inject(AnalyticsApi);
  protected readonly embed = inject(PlayerFrame).embed;
  private readonly frame = viewChild<ElementRef<HTMLIFrameElement>>('frame');

  constructor() {
    const onMsg = (e: MessageEvent) => {
      if (e.source !== this.frame()?.nativeElement.contentWindow || (e.data as { type?: string })?.type !== 'ready') return;
      void this.feed().catch(() => this.failed.set(true));
    };
    addEventListener('message', onMsg);
    inject(DestroyRef).onDestroy(() => removeEventListener('message', onMsg));
  }

  // Opaque-origin sandboxed iframe: '*' is the only possible target and the payload holds no secret.
  // nosemgrep: javascript.browser.security.wildcard-postmessage-configuration.wildcard-postmessage-configuration
  private post(m: object) { this.frame()?.nativeElement.contentWindow?.postMessage(m, '*'); }

  private async feed(): Promise<void> {
    const p = this.project(), s = this.sessionId(), seq = this.seq();
    const { seqs, meta, seekMs } = snapshotMeta(await firstValueFrom(this.api.replayChunks(p, s)), seq);
    if (!seqs.includes(seq)) throw new Error('snapshot chunk missing');
    this.post({ type: 'load', mode: 'dom', meta });
    this.post({ type: 'theme', value: document.documentElement.style.colorScheme === 'dark' || matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light' });
    for (const n of seqs) this.post({ type: 'chunk', seq: n, data: await firstValueFrom(this.api.replayChunk(p, s, n)) });
    this.post({ type: 'seek', ms: seekMs });
    this.post({ type: 'pause' });
  }
}
