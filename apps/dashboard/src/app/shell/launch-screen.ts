import { ChangeDetectionStrategy, Component, DestroyRef, effect, inject, input, output, signal } from '@angular/core';
import { Settings } from '../core/settings';
import { Logo } from '../ui/logo';

/**
 * Brand screen with the logo being drawn (<= 900ms). The parent only mounts it when loading exceeds 400ms, once per session.
 * It stays until the logo is drawn AND the app is `ready`, then fades out over 250ms.
 */
@Component({
  selector: 'st-launch-screen',
  imports: [Logo],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.leaving]': 'leaving()', role: 'status', 'aria-label': 'SheepTrack' },
  template: `<div class="mark"><st-logo [size]="88" [draw]="true" /><strong aria-hidden="true">SheepTrack</strong></div>`,
  styles: `
    /* Pure black (or white) canvas, the mark in the accent on the screen's one light field, the wordmark fading in under it. */
    :host { position: fixed; inset: 0; z-index: 2000; display: grid; place-items: center; background: var(--bg); overflow: hidden; }
    :host::before { content: ''; position: absolute; left: 50%; top: 50%; width: min(640px, 130vw); aspect-ratio: 1; translate: -50% -56%; pointer-events: none;
      background: radial-gradient(closest-side, var(--glow), transparent); }
    :host(.leaving) { opacity: 0; transition: opacity var(--dur-standard) var(--ease); pointer-events: none; }
    .mark { position: relative; display: grid; justify-items: center; gap: var(--sp-4); }
    strong { font-size: var(--fs-22); font-weight: 650; letter-spacing: -0.02em; color: var(--text);
      animation: st-fade-in calc(var(--dur-signature) * 0.5) var(--ease) calc(var(--dur-signature) * 0.5) backwards; }
  `,
})
export class LaunchScreen {
  readonly ready = input.required<boolean>();
  readonly done = output<void>();
  protected readonly leaving = signal(false);
  private drawn = signal(false);

  constructor() {
    const reduced = inject(Settings).reducedMotion(), destroyRef = inject(DestroyRef);
    const t = setTimeout(() => this.drawn.set(true), reduced ? 120 : 900);
    destroyRef.onDestroy(() => clearTimeout(t));
    effect(() => {
      if (this.ready() && this.drawn() && !this.leaving()) {
        this.leaving.set(true);
        const d = setTimeout(() => this.done.emit(), reduced ? 120 : 250);
        destroyRef.onDestroy(() => clearTimeout(d));
      }
    });
  }
}
