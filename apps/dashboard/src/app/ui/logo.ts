import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/** Sheep + trace mark as pure SVG strokes. `draw` plays the signature stroke animation (<= 900ms, via --dur-signature). */
@Component({
  selector: 'st-logo',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.draw]': 'draw()', '[attr.aria-hidden]': 'true' },
  template: `
    <svg viewBox="0 0 64 64" [attr.width]="size()" [attr.height]="size()" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path class="a" pathLength="1" stroke="var(--primary-text)" d="M20 38c-7 0-10-9-3-12-1-9 10-13 15-6 5-7 17-3 15 6 8 2 8 12 0 12Z" />
      <circle class="b" pathLength="1" stroke="var(--primary-text)" cx="55" cy="36" r="4.5" />
      <path class="b" pathLength="1" stroke="var(--primary-text)" d="M26 38v6M42 38v6" />
      <path class="c" pathLength="1" stroke="var(--danger)" d="M8 54h14l4-6 6 11 6-9 4 4h14" />
    </svg>
  `,
  styles: `
    :host { display: inline-flex; }
    .draw .a { animation: tr calc(var(--dur-signature) * 0.65) var(--ease) backwards; }
    .draw .b { animation: tr calc(var(--dur-signature) * 0.4) var(--ease) calc(var(--dur-signature) * 0.45) backwards; }
    .draw .c { animation: tr calc(var(--dur-signature) * 0.65) var(--ease) calc(var(--dur-signature) * 0.35) backwards; }
    @keyframes tr { from { stroke-dasharray: 1; stroke-dashoffset: 1; } to { stroke-dasharray: 1; stroke-dashoffset: 0; } }
  `,
})
export class Logo {
  readonly size = input(28);
  readonly draw = input(false);
}
