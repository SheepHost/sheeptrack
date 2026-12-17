import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/** Small status pill. Colour is never the only signal: always carries text. */
@Component({
  selector: 'st-badge',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class]': 'tone()' },
  template: `<ng-content />`,
  styles: `
    /* Tonal pill in the UI face (numbers stay tabular). One accent and red for real problems only, so most pills are neutral:
       - neutral: text-2 on surface-2 (environments, kinds, versions, "off" states);
       - primary: the accent tint, for what can be acted on or is selected (replay, current plan, premium);
       - success: a neutral chip in full-strength text with a small teal dot (active, published, resolved, running), never a second green;
       - warning: amber text, kept for real alerts (payment due, test mode, a blocked flag, a suspended organization);
       - danger: the red tint, for errors and failures. */
    :host { display: inline-flex; align-items: center; gap: 6px; height: 22px; padding: 0 var(--sp-2); border-radius: var(--r-pill); font-size: var(--fs-12); line-height: 1;
      font-weight: 600; letter-spacing: var(--track-12); font-variant-numeric: tabular-nums; white-space: nowrap; background: var(--surface-2); color: var(--text-2); }
    :host(.primary) { background: var(--primary-tint); color: var(--primary-text); }
    :host(.success) { color: var(--text); }
    :host(.success)::before { content: ''; flex: none; width: 6px; height: 6px; border-radius: 50%; background: var(--primary); }
    :host(.danger) { background: var(--danger-tint); color: var(--danger-text); }
    :host(.warning) { color: var(--warning-text); }
    @media (prefers-contrast: more) { :host { box-shadow: inset 0 0 0 1px var(--border-strong); } }
    @media (forced-colors: active) { :host(.success)::before { background: CanvasText; } }
  `,
})
export class Badge {
  readonly tone = input<'neutral' | 'primary' | 'success' | 'warning' | 'danger'>('neutral');
}
