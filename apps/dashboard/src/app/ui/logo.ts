import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/**
 * SheepTrack mark: a cloven hoofprint, the track a sheep leaves (geometry and grid: docs/brand/BRAND.md).
 * Decorative: callers always print "SheepTrack" next to it. `draw` presses the two claws in turn, like a step
 * (transform + opacity only, within --dur-signature; reduced motion keeps the fade and drops the offset).
 */
@Component({
  selector: 'st-logo',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.draw]': 'draw()', '[attr.aria-hidden]': 'true' },
  template: `
    <svg viewBox="0 0 64 64" [attr.width]="size()" [attr.height]="size()" fill="var(--primary-text)">
      <path class="l" d="M29 12V45A11 11 0 0 1 7 45A35.75 35.75 0 0 1 29 12Z" />
      <path class="r" d="M35 8V41A11 11 0 0 0 57 41A35.75 35.75 0 0 0 35 8Z" />
    </svg>
  `,
  styles: `
    :host { display: inline-flex; }
    :host(.draw) path { animation: st-press calc(var(--dur-signature) * 0.6) var(--ease) backwards; }
    :host(.draw) .r { animation-delay: calc(var(--dur-signature) * 0.4); }
    @keyframes st-press { from { opacity: 0; transform: translateY(calc(var(--shift-sm) * -1)); } }
  `,
})
export class Logo {
  readonly size = input(28);
  readonly draw = input(false);
}
