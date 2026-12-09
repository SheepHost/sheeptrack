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
  template: `<st-logo [size]="96" [draw]="true" />`,
  styles: `
    :host { position: fixed; inset: 0; z-index: 2000; display: grid; place-items: center; background: var(--bg); }
    :host(.leaving) { opacity: 0; transition: opacity var(--dur-standard) var(--ease); pointer-events: none; }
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
