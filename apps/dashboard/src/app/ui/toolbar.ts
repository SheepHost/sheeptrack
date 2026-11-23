import { ChangeDetectionStrategy, Component } from '@angular/core';

/** Filter row under the app bar (project, period, filters). Scrolls away with the page. Slots: [start] and [end]. */
@Component({
  selector: 'st-toolbar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { role: 'toolbar' },
  template: `<div class="start"><ng-content select="[start]" /></div><div class="end"><ng-content select="[end]" /></div>`,
  styles: `
    :host { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-3); min-height: 44px; padding: var(--sp-1) var(--sp-5) 0; }
    .start, .end { display: flex; align-items: center; gap: var(--sp-2); min-width: 0; }
    .start { flex: 1 1 0; min-width: 0; overflow-x: auto; overflow-y: hidden; scrollbar-width: none; } .end { flex: none; }
    /* controls keep their own width and scroll sideways on narrow screens instead of overlapping each other */
    .start ::ng-deep > * { flex: none; } /* projected children are not stamped with this component's scope attribute */
    @media (max-width: 720px) { :host { padding-inline: var(--sp-4); } }
  `,
})
export class Toolbar {}
