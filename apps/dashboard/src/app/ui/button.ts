import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, inject, input } from '@angular/core';

/**
 * `<button st-button variant="primary">` or `<a st-button>`; `size="icon"` for icon-only buttons. Press feedback is instant (scale .98, 100ms).
 * `loading` really blocks activation (mouse, Enter/Space, implicit form submit): a capture-phase click listener on the host runs
 * before the parent's own `(click)` (an Angular host listener would run after it), cancels the default action and stops the other
 * listeners, while the button stays focusable (aria-disabled, no native `disabled` that would drop focus).
 * A consumer binding `[disabled]` keeps working as before; `loading` sets aria-disabled, so do not bind `[attr.aria-disabled]` on the same element.
 */
@Component({
  selector: 'button[st-button], a[st-button]',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[class]': '"btn " + variant() + " " + size()',
    '[attr.aria-busy]': 'loading() || null',
    '[attr.aria-disabled]': 'loading() ? "true" : null',
    '[class.loading]': 'loading()',
  },
  template: `<ng-content />`,
  styles: `
    :host { display: inline-flex; align-items: center; justify-content: center; gap: var(--sp-2); min-height: var(--hit); padding: 0 var(--sp-4);
      border: 1px solid transparent; border-radius: var(--r-pill); font-weight: 560; font-size: var(--fs-15); cursor: pointer; text-decoration: none; white-space: nowrap;
      transition: transform var(--dur-instant) var(--ease), background-color var(--dur-instant) var(--ease), opacity var(--dur-fast) var(--ease); }
    :host(:active) { transform: scale(0.98); }
    :host(.sm) { font-size: var(--fs-13); padding: 0 var(--sp-3); min-height: calc(var(--hit) - 2px); }
    @media (pointer: coarse) { :host(.sm) { min-height: var(--hit); min-width: var(--hit); } } /* touch: sm buttons (sheet close...) reach --hit (44px) too */
    :host(.icon) { padding: 0; min-width: var(--hit); }
    :host(.primary) { background: var(--primary); color: var(--on-primary); }
    :host(.primary:hover) { background: color-mix(in srgb, var(--primary) 88%, var(--text)); }
    :host(.secondary) { background: var(--surface); border-color: var(--border-strong); color: var(--text); }
    :host(.secondary:hover), :host(.ghost:hover) { background: var(--surface-2); }
    :host(.ghost) { background: transparent; color: var(--text); }
    :host(.danger) { background: var(--danger); color: var(--on-danger); }
    :host(.danger:hover) { background: color-mix(in srgb, var(--danger) 88%, white); } /* lighter, not darker: on-danger text stays at 5.6:1 (light) / 6.3:1 (dark); mixing with --text gave 4.2:1 */
    :host([disabled]) { pointer-events: none; }
    :host([disabled]), :host([aria-disabled='true']) { opacity: 0.5; }
    /* No pointer-events: none while loading: the click would fall through to whatever is underneath (a clickable <tr> would open). The capture guard below blocks it. */
    :host(.loading) { opacity: 0.7; cursor: default; }
  `,
})
export class Button {
  readonly variant = input<'primary' | 'secondary' | 'ghost' | 'danger'>('secondary');
  /** `icon`: square, icon-only button (needs an aria-label); min size = --hit (44px on touch). */
  readonly size = input<'md' | 'sm' | 'icon'>('md');
  readonly loading = input(false);

  constructor() {
    const el: HTMLElement = inject(ElementRef).nativeElement;
    const guard = (e: Event) => { if (this.loading()) { e.preventDefault(); e.stopImmediatePropagation(); } };
    el.addEventListener('click', guard, true);
    inject(DestroyRef).onDestroy(() => el.removeEventListener('click', guard, true));
  }
}
