import { ChangeDetectionStrategy, Component, computed, inject, input, model } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Params, Router, RouterLink } from '@angular/router';
import { LucideIconData } from 'lucide-angular';
import { filter, map } from 'rxjs';
import { Icon } from './icon';

/**
 * `group` is the visible title of the item's section; items without one form an untitled section.
 * `also` lists other paths that belong to the same entry (an entry with tabs stays highlighted on each of its tabs).
 */
export interface NavItem { path: string; label: string; icon: LucideIconData; group?: string; also?: string[] }

/** True when `url` (path and query) is `path` or sits under it. */
export function isUnder(url: string, path: string): boolean {
  const p = url.split(/[?#]/)[0];
  return p === path || p.startsWith(path + '/');
}

/** Navigation drawer on the canvas (no surface of its own, pill indicator). Docks off-canvas under 900px: bind `open` (slides in; fades under reduced motion). */
@Component({
  selector: 'st-sidebar',
  imports: [RouterLink, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.open]': 'open()' },
  template: `
    <div class="brand"><ng-content select="[brand]" /></div>
    <nav [attr.aria-label]="label()">
      @for (g of groups(); track g.name; let gi = $index) {
        @if (g.name && titles()) { <h2 class="gt" [id]="'nav-g' + gi">{{ g.name }}</h2> }
        <ul [attr.aria-labelledby]="g.name && titles() ? 'nav-g' + gi : null">
          @for (i of g.items; track i.path) {
            <li><a [routerLink]="i.path" [queryParams]="queryParams()" [class.active]="active(i)" [attr.aria-current]="active(i) ? (exact(i) ? 'page' : 'true') : null" (click)="open.set(false)">
              <st-icon [icon]="i.icon" /> <span>{{ i.label }}</span></a></li>
          }
        </ul>
      }
    </nav>
    <div class="foot"><ng-content select="[footer]" /></div>
  `,
  styles: `
    :host { position: sticky; top: var(--appbar-h); height: calc(100dvh - var(--appbar-h)); display: flex; flex-direction: column; gap: var(--sp-3); padding: var(--sp-1) var(--sp-3) var(--sp-3); overflow-y: auto; z-index: 30; }
    .brand { display: none; }
    nav { display: grid; flex: 1; align-content: start; }
    ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 2px; }
    ul + ul { margin-top: var(--sp-2); padding-top: var(--sp-2); border-top: 1px solid var(--border); }
    .gt { margin: var(--sp-4) 0 var(--sp-1); padding: 0 var(--sp-4); font-size: var(--fs-12); font-weight: 600; color: var(--text-2); }
    .gt:first-child { margin-top: 0; }
    a { display: flex; align-items: center; gap: var(--sp-3); min-height: 44px; padding: 0 var(--sp-4); border-radius: var(--r-pill); color: var(--text-2); text-decoration: none;
      font-weight: 520; font-size: var(--fs-15); transition: background-color var(--dur-instant) var(--ease), color var(--dur-instant) var(--ease); }
    a:hover { background: var(--surface-2); color: var(--text); text-decoration: none; }
    a.active { background: var(--primary-tint); color: var(--primary-text); font-weight: 600; }
    @media (max-width: 900px) {
      :host { position: fixed; inset-block: 0; inset-inline-start: 0; z-index: 50; height: 100dvh; width: min(var(--sidebar-w), 86vw); max-width: 100%; padding-top: var(--sp-3); background: var(--glass-bg-solid); transform: translateX(var(--shift-drawer)); opacity: var(--drawer-opacity); visibility: hidden;
        transition: transform var(--dur-standard) var(--ease), opacity var(--dur-standard) var(--ease), visibility 0s linear var(--dur-standard); box-shadow: var(--elev-2); border-radius: 0 var(--r-sheet) var(--r-sheet) 0; }
      :host(.open) { transform: none; opacity: 1; visibility: visible; transition-delay: 0s; }
      .brand { display: block; padding: var(--sp-2) var(--sp-3) var(--sp-3); }
    }
  `,
})
export class Sidebar {
  readonly items = input.required<NavItem[]>();
  readonly label = input('');
  readonly queryParams = input<Params>({});
  readonly open = model(false);
  /** Print each group's name as a heading (off: groups are only separated by a hairline). */
  readonly titles = input(false);
  private readonly router = inject(Router);
  private readonly url = toSignal(this.router.events.pipe(filter((e) => e instanceof NavigationEnd), map(() => this.router.url)), { initialValue: this.router.url });
  private readonly current = computed(() => this.url());
  /** An entry with tabs is the current *section* on its siblings' routes, the current *page* only on its own. */
  protected exact(i: NavItem): boolean { return this.current().split(/[?#]/)[0].replace(/\/$/, '') === i.path; }
  protected active(i: NavItem): boolean { const u = this.current(); return [i.path, ...(i.also ?? [])].some((p) => isUnder(u, p)); }
  protected groups() {
    const map = new Map<string, NavItem[]>();
    for (const i of this.items()) map.set(i.group ?? '', [...(map.get(i.group ?? '') ?? []), i]);
    return [...map].map(([name, items]) => ({ name, items }));
  }
}
