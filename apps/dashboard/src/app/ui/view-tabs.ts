import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, afterNextRender, afterRenderEffect, inject, input, signal, viewChild } from '@angular/core';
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
    <nav #nav [attr.aria-label]="label()" [class.fade-start]="fade().start" [class.fade-end]="fade().end" (scroll)="measure()">
      @for (t of tabs(); track t.path) {
        <a [routerLink]="t.path" [queryParams]="queryParams()" [class.on]="on(t)" [attr.aria-current]="on(t) ? 'page' : null">{{ t.label }}</a>
      }
    </nav>
  `,
  styles: `
    /* A row of pills, like the sidebar items: quiet at rest, --hover on hover, the current view tinted with the accent (never colour alone: weight 650 too).
       min-width: 0: as a grid or flex item the strip never widens its parent to its own length; it scrolls inside instead. */
    :host { display: block; min-width: 0; margin-top: var(--sp-2); }
    nav { position: relative; display: flex; gap: var(--sp-1); overflow-x: auto; scrollbar-width: none; padding: 2px; } /* 2px: room for the focus ring inside the scroller */
    /* Scroll hint: the edge that hides more tabs fades out (only that edge, only while tabs are hidden there). */
    nav.fade-end { mask-image: linear-gradient(to right, #000 calc(100% - 32px), transparent); }
    nav.fade-start { mask-image: linear-gradient(to left, #000 calc(100% - 32px), transparent); }
    nav.fade-start.fade-end { mask-image: linear-gradient(to right, transparent, #000 32px, #000 calc(100% - 32px), transparent); }
    a { flex: none; display: inline-flex; align-items: center; min-height: 36px; padding: 0 var(--sp-4); color: var(--text-2); text-decoration: none;
      font-size: var(--fs-14); letter-spacing: var(--track-14); font-weight: 500; border-radius: var(--r-pill);
      transition: color var(--dur-instant) var(--ease), background-color var(--dur-instant) var(--ease); }
    a:hover { color: var(--text); background: var(--hover); text-decoration: none; }
    a.on { color: var(--primary-text); background: var(--primary-tint); font-weight: 650; }
    a:focus-visible { outline-offset: -2px; }
    @media (pointer: coarse) { a { min-height: var(--hit); } }
    @media (prefers-contrast: more) { a.on { box-shadow: inset 0 0 0 1px var(--primary-text); } }
  `,
})
export class ViewTabs {
  readonly tabs = input.required<ViewTab[]>();
  readonly label = input('');
  readonly queryParams = input<Params>({});
  private readonly router = inject(Router);
  private readonly url = toSignal(this.router.events.pipe(filter((e) => e instanceof NavigationEnd), map(() => this.router.url)), { initialValue: this.router.url });
  private readonly nav = viewChild<ElementRef<HTMLElement>>('nav');
  protected readonly fade = signal({ start: false, end: false });
  protected on(t: ViewTab): boolean { return isUnder(this.url(), t.path); }

  constructor() {
    // After each navigation (and on first render) the current tab is scrolled into the strip's view. scrollLeft only: the page never moves.
    afterRenderEffect(() => {
      this.url(); this.tabs();
      const nav = this.nav()?.nativeElement, a = nav?.querySelector<HTMLElement>('a.on');
      if (nav && a && nav.scrollWidth > nav.clientWidth) nav.scrollLeft = Math.max(0, a.offsetLeft - (nav.clientWidth - a.offsetWidth) / 2);
      this.measure();
    });
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(() => this.measure());
      afterNextRender(() => { const n = this.nav()?.nativeElement; if (n) ro.observe(n); });
      inject(DestroyRef).onDestroy(() => ro.disconnect());
    }
  }

  protected measure(): void {
    const n = this.nav()?.nativeElement;
    if (!n) return;
    const max = n.scrollWidth - n.clientWidth;
    const next = { start: max > 1 && n.scrollLeft > 1, end: max > 1 && n.scrollLeft < max - 1 };
    const cur = this.fade();
    if (cur.start !== next.start || cur.end !== next.end) this.fade.set(next);
  }
}
