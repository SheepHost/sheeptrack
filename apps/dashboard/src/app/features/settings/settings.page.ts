import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, afterNextRender, afterRenderEffect, inject, signal, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterOutlet } from '@angular/router';
import { filter, map } from 'rxjs';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { isUnder } from '../../ui/sidebar';

/** Settings layout: tabs + child outlet. Add a tab = add a child route in settings.routes.ts and a link here. */
@Component({
  selector: 'st-settings',
  imports: [RouterOutlet, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page" style="padding-bottom: 0">
      <h1>{{ t('nav.settings') }}</h1>
      <nav #nav class="tabs" [attr.aria-label]="t('nav.settings')" [class.fade-start]="fade().start" [class.fade-end]="fade().end" (scroll)="measure()">
        @for (tab of tabs; track tab) {
          <a [routerLink]="tab" [queryParams]="filters.params()" [class.active]="on(tab)" [attr.aria-current]="on(tab) ? 'page' : null">{{ t(tab === 'mcp' ? 'settings.mcpTab' : 'settings.' + tab) }}</a>
        }
      </nav>
    </div>
    <router-outlet />
  `,
  styles: `
    .tabs { position: relative; display: flex; gap: var(--sp-1); border-bottom: 1px solid var(--border); overflow-x: auto; overflow-y: hidden; scrollbar-width: none; }
    .tabs a { display: inline-flex; align-items: center; min-height: var(--hit); padding: 0 var(--sp-3); color: var(--text-2); text-decoration: none; font-weight: 520;
      border-bottom: 2px solid transparent; margin-bottom: -1px; white-space: nowrap; }
    .tabs a.active { color: var(--primary-text); border-bottom-color: var(--primary-text); }
    /* Tablets and small laptops: tighter tabs, so the seven fit the content column without scrolling. */
    @media (max-width: 1180px) { .tabs a { padding-inline: var(--sp-2); } }
    /* Scroll hint: the edge that hides more tabs fades out, only while tabs are hidden there. */
    .tabs.fade-end { mask-image: linear-gradient(to right, #000 calc(100% - 32px), transparent); }
    .tabs.fade-start { mask-image: linear-gradient(to left, #000 calc(100% - 32px), transparent); }
    .tabs.fade-start.fade-end { mask-image: linear-gradient(to right, transparent, #000 32px, #000 calc(100% - 32px), transparent); }
  `,
})
export class SettingsPage {
  protected readonly t = inject(I18n).t;
  protected readonly filters = inject(GlobalFilters);
  protected readonly tabs = ['project', 'install', 'keys', 'share', 'consent', 'persons', 'mcp'];
  private readonly router = inject(Router);
  private readonly url = toSignal(this.router.events.pipe(filter((e) => e instanceof NavigationEnd), map(() => this.router.url)), { initialValue: this.router.url });
  private readonly nav = viewChild<ElementRef<HTMLElement>>('nav');
  protected readonly fade = signal({ start: false, end: false });
  /** From the address, not RouterLinkActive: that one sets its class after the effect below has looked for the current tab. */
  protected on(tab: string): boolean { return isUnder(this.url(), `/settings/${tab}`); }

  constructor() {
    // A deep link or a tab change scrolls the current tab into the strip's view (scrollLeft only: the page never moves).
    afterRenderEffect(() => {
      this.url();
      const nav = this.nav()?.nativeElement, a = nav?.querySelector<HTMLElement>('a.active');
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
