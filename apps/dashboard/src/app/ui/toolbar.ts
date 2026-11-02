import { ChangeDetectionStrategy, Component } from '@angular/core';

/** Translucent top bar (sticky; page content scrolls under it). Slots: [start] and [end]. Opaque fallback via --glass-bg. */
@Component({
  selector: 'st-toolbar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { role: 'toolbar' },
  template: `<div class="start"><ng-content select="[start]" /></div><div class="end"><ng-content select="[end]" /></div>`,
  styles: `
    :host { position: sticky; top: 0; z-index: 20; display: flex; align-items: center; justify-content: space-between; gap: var(--sp-3); min-height: var(--toolbar-h);
      padding: var(--sp-2) var(--sp-4); background: var(--glass-bg); backdrop-filter: var(--glass-blur); -webkit-backdrop-filter: var(--glass-blur);
      border-bottom: 1px solid var(--border); box-shadow: inset 0 1px 0 var(--glass-edge); }
    .start, .end { display: flex; align-items: center; gap: var(--sp-2); min-width: 0; }
    .start { flex: 1 1 0; min-width: 0; overflow-x: auto; overflow-y: hidden; scrollbar-width: none; } .end { flex: none; }
    /* controls keep their own width and scroll sideways on narrow screens instead of overlapping each other */
    .start ::ng-deep > * { flex: none; } /* projected children are not stamped with this component's scope attribute */
    @media (max-width: 720px) { :host { padding-inline: var(--sp-2); } }
  `,
})
export class Toolbar {}
