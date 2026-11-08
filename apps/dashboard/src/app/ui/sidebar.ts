import { ChangeDetectionStrategy, Component, input, model } from '@angular/core';
import { Params, RouterLink, RouterLinkActive } from '@angular/router';
import { LucideIconData } from 'lucide-angular';
import { Icon } from './icon';

/** `group` is the visible title of the item's section; items without one form an untitled section. */
export interface NavItem { path: string; label: string; icon: LucideIconData; group?: string }

/** Translucent navigation rail (heavier material than the toolbar). Docks off-canvas under 900px: bind `open`. */
@Component({
  selector: 'st-sidebar',
  imports: [RouterLink, RouterLinkActive, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.open]': 'open()' },
  template: `
    <div class="brand"><ng-content select="[brand]" /></div>
    <nav [attr.aria-label]="label()">
      @for (g of groups(); track g.name; let gi = $index) {
        @if (g.name) { <h2 class="gt" [id]="'nav-g' + gi">{{ g.name }}</h2> }
        <ul [attr.aria-labelledby]="g.name ? 'nav-g' + gi : null">
          @for (i of g.items; track i.path) {
            <li><a [routerLink]="i.path" [queryParams]="queryParams()" routerLinkActive="active" ariaCurrentWhenActive="page" (click)="open.set(false)">
              <st-icon [icon]="i.icon" /> <span>{{ i.label }}</span></a></li>
          }
        </ul>
      }
    </nav>
    <div class="foot"><ng-content select="[footer]" /></div>
  `,
  styles: `
    :host { position: sticky; top: 0; height: 100dvh; display: flex; flex-direction: column; gap: var(--sp-3); padding: var(--sp-3); overflow-y: auto; z-index: 30;
      background: var(--glass-bg); backdrop-filter: var(--glass-blur); -webkit-backdrop-filter: var(--glass-blur); border-right: 1px solid var(--border); }
    .brand { padding: var(--sp-2) var(--sp-2) var(--sp-3); }
    nav { display: grid; flex: 1; align-content: start; }
    ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 2px; }
    ul + ul { margin-top: var(--sp-3); padding-top: var(--sp-3); border-top: 1px solid var(--border); }
    .gt { margin: var(--sp-4) 0 var(--sp-1); padding: 0 var(--sp-3); font-size: var(--fs-12); font-weight: 600; color: var(--text-2); }
    .gt:first-child { margin-top: 0; }
    a { display: flex; align-items: center; gap: var(--sp-3); min-height: var(--hit); padding: 0 var(--sp-3); border-radius: var(--r-control); color: var(--text-2); text-decoration: none;
      font-weight: 520; transition: background-color var(--dur-instant) var(--ease), color var(--dur-instant) var(--ease); }
    a:hover { background: var(--surface-2); color: var(--text); }
    a.active { background: var(--primary-tint); color: var(--primary-text); }
    @media (max-width: 900px) {
      :host { position: fixed; inset-block: 0; inset-inline-start: 0; width: min(var(--sidebar-w), 86vw); max-width: 100%; background: var(--glass-bg-solid); transform: translateX(-100%); visibility: hidden;
        transition: transform var(--dur-standard) var(--ease), visibility 0s linear var(--dur-standard); box-shadow: var(--elev-2); }
      :host(.open) { transform: none; visibility: visible; transition-delay: 0s; }
    }
  `,
})
export class Sidebar {
  readonly items = input.required<NavItem[]>();
  readonly label = input('');
  readonly queryParams = input<Params>({});
  readonly open = model(false);
  protected groups() {
    const map = new Map<string, NavItem[]>();
    for (const i of this.items()) map.set(i.group ?? '', [...(map.get(i.group ?? '') ?? []), i]);
    return [...map].map(([name, items]) => ({ name, items }));
  }
}
