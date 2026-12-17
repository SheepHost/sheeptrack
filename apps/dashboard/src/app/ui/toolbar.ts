import { ChangeDetectionStrategy, Component } from '@angular/core';

/**
 * Row of floating glass capsules (project, period, filters). Slots: [start] and [end].
 * Chip selects and the period picker placed in it take the capsule look (44px pill on glass) instead of their tonal chip look.
 */
@Component({
  selector: 'st-toolbar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { role: 'toolbar' },
  template: `<div class="start"><ng-content select="[start]" /></div><div class="end"><ng-content select="[end]" /></div>`,
  styles: `
    :host { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-3); min-width: 0; min-height: 44px; }
    .start, .end { display: flex; align-items: center; gap: var(--sp-2); min-width: 0; }
    /* Controls keep their own width. When they do not fit (a phone, a tablet next to the sidebar, a custom period with its two dates) they wrap
       onto a second line instead of scrolling out of sight behind a hidden scrollbar, so the period and "Filters" are always in view.
       Popovers live in the top layer, so nothing clips them. The 4px padding (cancelled by the margin) keeps focus rings off the row's edge. */
    .start { flex: 1 1 0; min-width: 0; flex-wrap: wrap; row-gap: var(--sp-2); padding: 4px; margin: -4px; } .end { flex: none; }
    .start ::ng-deep > * { flex: none; } /* projected children are not stamped with this component's scope attribute */

    /* Capsule look for st-select [chip] and st-date-range [chip] (their own chip style is a tonal pill for in-page filter bars).
       The .wrap step outranks select.ts's :host(.chip) select, including its coarse-pointer rule. */
    /* The global .chip class also lands on the hosts: strip it so the capsule is drawn once, by the field itself. */
    .start ::ng-deep :is(st-select, st-date-range).chip { min-height: 0; padding: 0; background: transparent; border-radius: 0; transform: none; }
    .start ::ng-deep st-select.chip .wrap > select,
    .start ::ng-deep st-date-range.chip > input {
      min-height: 44px; height: 44px; border: 0; border-radius: var(--r-pill); color: var(--text); font-size: var(--fs-14); font-weight: 600; letter-spacing: var(--track-14);
      background: var(--glass-bg); backdrop-filter: var(--glass-blur); -webkit-backdrop-filter: var(--glass-blur);
      box-shadow: inset 0 0 0 1px var(--border), inset 0 1px 0 var(--glass-edge), 0 1px 3px var(--sh-a);
      transition: background-color var(--dur-instant) var(--ease), transform var(--dur-instant) var(--ease); }
    .start ::ng-deep st-select.chip .wrap > select { padding-inline: var(--sp-4) calc(var(--sp-4) + 18px); }
    .start ::ng-deep st-date-range.chip > input { padding-inline: var(--sp-3); font-weight: 500; }
    .start ::ng-deep st-select.chip .wrap > select:hover,
    .start ::ng-deep st-date-range.chip > input:hover { background: var(--glass-bg-solid); }
    .start ::ng-deep st-select.chip .wrap > select:active { transform: scale(0.98); }
    .start ::ng-deep st-select.chip .chev { color: var(--glass-text-2); }
    @media (prefers-contrast: more) {
      .start ::ng-deep st-select.chip .wrap > select, .start ::ng-deep st-date-range.chip > input { box-shadow: inset 0 0 0 1px var(--border-strong); }
    }
  `,
})
export class Toolbar {}
