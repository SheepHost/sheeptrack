import { ChangeDetectionStrategy, Component, DestroyRef, effect, inject, input, signal } from '@angular/core';

/**
 * Loading-state timing (spec "Animated loading states"): nothing shows before `showAfter` ms, and once shown a skeleton stays
 * at least `minVisible` ms so it never flashes. `visible` is what the UI renders; content appears when `!loading && !visible`.
 */
export class SkeletonGate {
  readonly visible = signal(false);
  private timer?: ReturnType<typeof setTimeout>;
  private shownAt = 0;
  constructor(private readonly showAfter = 150, private readonly minVisible = 300) {}

  set(loading: boolean): void {
    clearTimeout(this.timer);
    if (loading) {
      if (!this.visible()) this.timer = setTimeout(() => { this.shownAt = Date.now(); this.visible.set(true); }, this.showAfter);
    } else if (this.visible()) {
      const left = Math.max(0, this.minVisible - (Date.now() - this.shownAt));
      this.timer = setTimeout(() => this.visible.set(false), left);
    }
  }
  destroy(): void { clearTimeout(this.timer); }
}

/** Gate bound to a boolean signal: `const gate = skeletonGate(() => this.loading())`. Call in an injection context. */
export function skeletonGate(loading: () => boolean) {
  const gate = new SkeletonGate();
  effect(() => gate.set(loading()));
  inject(DestroyRef).onDestroy(() => gate.destroy());
  return gate.visible;
}

/** `<st-skeleton [loading]="x" [lines]="5">content</st-skeleton>`: placeholder rows with a slow shimmer, then a 150ms fade to content. */
@Component({
  selector: 'st-skeleton',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[attr.aria-busy]': 'loading()' },
  template: `
    @if (shown()) {
      <div class="sk" aria-hidden="true">
        @for (l of rows(); track $index) { <span class="line" [style.width.%]="l"></span> }
      </div>
    } @else if (!loading()) {
      <div class="content"><ng-content /></div>
    }
  `,
  styles: `
    :host { display: block; min-height: 0; }
    .sk { display: grid; gap: var(--sp-3); animation: st-fade-in var(--dur-fast) var(--ease); }
    .line { position: relative; display: block; height: 14px; overflow: hidden; border-radius: var(--r-pill); background: var(--surface-2); opacity: var(--sk-opacity); }
    .line::after { content: ''; position: absolute; inset: 0; transform: translateX(-100%);
      background: linear-gradient(90deg, transparent, color-mix(in srgb, var(--text) 8%, transparent), transparent); animation: var(--shimmer); }
    .content { animation: st-fade-in var(--dur-fast) var(--ease); }
  `,
})
export class Skeleton {
  readonly loading = input(false);
  readonly lines = input(4);
  protected readonly shown = skeletonGate(() => this.loading());
  protected rows() { return Array.from({ length: this.lines() }, (_, i) => (i % 3 === 2 ? 62 : 100)); }
}
