import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Params, Router, RouterLink } from '@angular/router';
import { filter, map } from 'rxjs';
import { isUnder } from './sidebar';

export interface ViewTab { path: string; label: string }

/** Tabs of a navigation entry that groups several views (Analytics: trends, funnels...). Links keep the global filters. */
@Component({
  selector: 'st-view-tabs',
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <nav [attr.aria-label]="label()">
      @for (t of tabs(); track t.path) {
        <a [routerLink]="t.path" [queryParams]="queryParams()" [class.on]="on(t)" [attr.aria-current]="on(t) ? 'page' : null">{{ t.label }}</a>
      }
    </nav>
  `,
  styles: `
    :host { display: block; margin-top: var(--sp-2); }
    nav { display: flex; gap: var(--sp-1); overflow-x: auto; scrollbar-width: none; border-bottom: 1px solid var(--border); }
    a { flex: none; display: inline-flex; align-items: center; min-height: 44px; padding: 0 var(--sp-4); color: var(--text-2); text-decoration: none; font-weight: 560;
      border-bottom: 3px solid transparent; margin-bottom: -1px; transition: color var(--dur-instant) var(--ease), background-color var(--dur-instant) var(--ease); border-radius: var(--r-control) var(--r-control) 0 0; }
    a:hover { color: var(--text); background: var(--surface-2); text-decoration: none; }
    a.on { color: var(--primary-text); border-bottom-color: var(--primary); }
  `,
})
export class ViewTabs {
  readonly tabs = input.required<ViewTab[]>();
  readonly label = input('');
  readonly queryParams = input<Params>({});
  private readonly router = inject(Router);
  private readonly url = toSignal(this.router.events.pipe(filter((e) => e instanceof NavigationEnd), map(() => this.router.url)), { initialValue: this.router.url });
  protected on(t: ViewTab): boolean { return isUnder(this.url(), t.path); }
}
