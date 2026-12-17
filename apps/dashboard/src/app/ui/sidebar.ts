import { ChangeDetectionStrategy, Component, computed, inject, input, model } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Params, Router, RouterLink } from '@angular/router';
import { LucideIconData } from 'lucide-angular';
import { filter, map } from 'rxjs';
import { Icon } from './icon';

/**
 * `group` is the visible title of the item's section; items without one form an untitled section.
 * `also` lists other paths that belong to the same entry (an entry with tabs stays highlighted on each of its tabs).
 * `except` lists paths under `path` that have their own entry (Settings is not highlighted on Settings > Consent when Consent has an entry).
 * `end` pins the item to the foot of the sidebar (settings, organisation).
 */
export interface NavItem { path: string; label: string; icon: LucideIconData; group?: string; also?: string[]; except?: string[]; end?: boolean }

/** True when `url` (path and query) is `path` or sits under it. */
export function isUnder(url: string, path: string): boolean {
  const p = url.split(/[?#]/)[0];
  return p === path || p.startsWith(path + '/');
}

/**
 * Navigation as a floating Liquid Glass pane, inset from the window edge (active item = tinted pill).
 * Docks off-canvas under 900px: bind `open` (slides in; fades under reduced motion).
 */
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
              <st-icon [icon]="i.icon" [size]="18" /> <span>{{ i.label }}</span></a></li>
          }
        </ul>
      }
      @if (endItems().length) {
        <ul class="end">
          @for (i of endItems(); track i.path) {
            <li><a [routerLink]="i.path" [queryParams]="queryParams()" [class.active]="active(i)" [attr.aria-current]="active(i) ? (exact(i) ? 'page' : 'true') : null" (click)="open.set(false)">
              <st-icon [icon]="i.icon" [size]="18" /> <span>{{ i.label }}</span></a></li>
          }
        </ul>
      }
    </nav>
    <div class="foot"><ng-content select="[footer]" /></div>
  `,
  styles: `
    /* Floating glass pane: 12px from the window edge, concentric radius (28 = 16 inside + 12 padding). Nothing scrolls under it,
       so the glass reads as a calm tinted surface; the bright top edge and the hairline give it its outline in the dark theme. */
    :host { position: sticky; top: var(--sp-3); height: calc(100dvh - 2 * var(--sp-3)); display: flex; flex-direction: column; gap: var(--sp-1); padding: var(--sp-3);
      overflow-y: auto; scrollbar-width: thin; z-index: 30; border-radius: var(--r-sheet);
      background: var(--glass-bg); backdrop-filter: var(--glass-blur); -webkit-backdrop-filter: var(--glass-blur);
      box-shadow: inset 0 0 0 1px var(--border), inset 0 1px 0 var(--glass-edge), var(--elev-2); }
    .brand { flex: none; display: flex; align-items: center; gap: var(--sp-2); }
    nav { display: flex; flex-direction: column; flex: 1 0 auto; }
    ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 2px; }
    ul:first-child { margin-top: var(--sp-2); }
    ul.end { margin-top: auto; padding-top: var(--sp-4); }
    .gt { margin: var(--sp-4) 0 var(--sp-1); padding: 0 var(--sp-3); font-size: var(--fs-12); line-height: var(--lh-12); letter-spacing: var(--track-12); font-weight: 600; color: var(--glass-text-2); }
    a { display: flex; align-items: center; gap: var(--sp-3); min-height: 38px; padding: 0 var(--sp-3); border-radius: 16px; color: var(--text); text-decoration: none;
      font-weight: 500; font-size: var(--fs-14); letter-spacing: var(--track-14); transition: background-color var(--dur-instant) var(--ease); }
    a st-icon { flex: none; color: var(--glass-text-2); }
    a span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    a:hover { background: var(--hover); text-decoration: none; }
    a.active { background: var(--primary-tint); font-weight: 650; }
    a.active st-icon { color: var(--primary-text); }
    a:focus-visible { outline-offset: -2px; } /* the pane scrolls: an outer ring would be clipped */
    @media (pointer: coarse) { a { min-height: 44px; } }
    @media (max-width: 900px) {
      /* Drawer: the same pane, floating 8px from the edges, slid in from the left. Opaque: it covers the page. */
      :host { position: fixed; inset-block: var(--sp-2); inset-inline-start: var(--sp-2); z-index: 50; height: auto; width: min(var(--sidebar-w), calc(86vw - var(--sp-2))); max-width: 100%;
        overscroll-behavior: contain; /* scrolling past the end of the list does not scroll the page behind */
        background: var(--glass-bg-solid); transform: translateX(var(--shift-drawer)); opacity: var(--drawer-opacity); visibility: hidden;
        transition: transform var(--dur-standard) var(--ease), opacity var(--dur-standard) var(--ease), visibility 0s linear var(--dur-standard); }
      :host(.open) { transform: none; opacity: 1; visibility: visible; transition-delay: 0s; }
    }
  `,
})
export class Sidebar {
  readonly items = input.required<NavItem[]>();
  readonly label = input('');
  readonly queryParams = input<Params>({});
  readonly open = model(false);
  /** Print each group's name as a heading (off: groups only stack, without titles). */
  readonly titles = input(false);
  private readonly router = inject(Router);
  private readonly url = toSignal(this.router.events.pipe(filter((e) => e instanceof NavigationEnd), map(() => this.router.url)), { initialValue: this.router.url });
  private readonly current = computed(() => this.url());
  /** An entry with tabs is the current *section* on its siblings' routes, the current *page* only on its own. */
  protected exact(i: NavItem): boolean { return this.current().split(/[?#]/)[0].replace(/\/$/, '') === i.path; }
  protected active(i: NavItem): boolean {
    const u = this.current();
    return [i.path, ...(i.also ?? [])].some((p) => isUnder(u, p)) && !(i.except ?? []).some((p) => isUnder(u, p));
  }
  protected readonly endItems = computed(() => this.items().filter((i) => i.end));
  protected groups() {
    const map = new Map<string, NavItem[]>();
    for (const i of this.items()) if (!i.end) map.set(i.group ?? '', [...(map.get(i.group ?? '') ?? []), i]);
    return [...map].map(([name, items]) => ({ name, items }));
  }
}
