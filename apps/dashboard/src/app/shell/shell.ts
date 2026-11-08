import { ChangeDetectionStrategy, Component, Injector, computed, effect, inject, signal } from '@angular/core';
import { Router, RouterLink, RouterOutlet } from '@angular/router';
import { Activity, BookOpen, Bug, Building2, Flag, FlaskConical, Flame, FolderKanban, Funnel, House, LayoutDashboard, LogOut, Menu, Play, Repeat, Route, Search, Settings as SettingsIcon, ShieldCheck, SlidersHorizontal, Users } from 'lucide-angular';
import { Auth } from '../core/auth';
import { GlobalFilters, RangeKey } from '../core/filters';
import { I18n } from '../core/i18n';
import { Workspace } from '../core/workspace';
import { Button } from '../ui/button';
import { Command, CommandPalette, Commands } from '../ui/command-palette';
import { DateRange, DateRangePicker } from '../ui/date-range';
import { Icon } from '../ui/icon';
import { Logo } from '../ui/logo';
import { Select } from '../ui/select';
import { NavItem, Sidebar } from '../ui/sidebar';
import { Toolbar } from '../ui/toolbar';
import { guideForUrl } from '../features/help/help.links';
import { SupportBanner } from '../features/support-banner/support-banner';
import { PreferencesSheet } from './preferences-sheet';

/** Fixed chrome: translucent sidebar + toolbar around the routed view. Only the view (st-view) animates on navigation. */
@Component({
  selector: 'st-shell',
  imports: [RouterOutlet, RouterLink, Sidebar, Toolbar, Select, DateRangePicker, Button, Icon, Logo, CommandPalette, PreferencesSheet, SupportBanner],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown)': 'helpKey($event)' },
  template: `
    <st-support-banner />
    <a class="skip" href="#main">{{ t('shell.skip') }}</a>
    <st-sidebar [items]="nav()" [queryParams]="filters.params()" [label]="t('shell.nav')" [(open)]="navOpen">
      <a brand class="brand" routerLink="/overview" [queryParams]="filters.params()"><st-logo [size]="28" /> <strong>SheepTrack</strong></a>
      <div footer class="foot">
        <span class="small muted" [title]="auth.user()?.email ?? ''">{{ auth.user()?.name || auth.user()?.email }}</span>
        <button st-button variant="ghost" size="sm" type="button" (click)="prefs.set(true)"><st-icon [icon]="icons.prefs" [size]="16" /> {{ t('prefs.title') }}</button>
        <button st-button variant="ghost" size="sm" type="button" (click)="auth.logout()"><st-icon [icon]="icons.logout" [size]="16" /> {{ t('auth.logout') }}</button>
      </div>
    </st-sidebar>
    @if (navOpen()) { <div class="scrim" (click)="navOpen.set(false)"></div> }
    <div class="main">
      <st-toolbar>
        <ng-container start>
          <button st-button class="menu" variant="ghost" type="button" [attr.aria-label]="t('shell.menu')" (click)="navOpen.set(true)"><st-icon [icon]="icons.menu" /></button>
          @if (ws.orgs().length > 1) {
            <st-select [options]="orgOptions()" [value]="filters.value().org ?? ''" (valueChange)="ws.selectOrg($event)" [label]="t('filters.org')" [hideLabel]="true" />
          }
          @if (ws.failed()) {
            <span class="err small" role="alert">{{ t('workspace.switchFailed') }}</span>
            <button st-button variant="secondary" size="sm" type="button" (click)="ws.retry()">{{ t('ana.retry') }}</button>
          }
          <st-select [options]="projectOptions()" [value]="filters.value().project ?? ''" (valueChange)="filters.set({ project: $event || null })" [label]="t('filters.project')" [hideLabel]="true" />
          <st-date-range [value]="range()" (valueChange)="setRange($event)" />
          <st-select [options]="envOptions()" [value]="filters.value().env ?? ''" (valueChange)="filters.set({ env: $event || null })" [label]="t('filters.env')" [hideLabel]="true" />
          <input class="ver" type="text" [attr.aria-label]="t('filters.version')" [placeholder]="t('filters.version')" [value]="filters.value().version ?? ''"
            (change)="filters.set({ version: $any($event.target).value.trim() || null })" />
        </ng-container>
        <ng-container end>
          <button st-button variant="secondary" type="button" (click)="cmds.open.set(true)"><st-icon [icon]="icons.search" [size]="16" /> <span class="lbl">{{ t('palette.open') }}</span> <kbd>Ctrl K</kbd></button>
        </ng-container>
      </st-toolbar>
      <main id="main" tabindex="-1"><router-outlet /></main>
    </div>
    <st-command-palette />
    <st-preferences-sheet [(open)]="prefs" />
  `,
  styles: `
    :host { display: grid; grid-template-columns: var(--sidebar-w) minmax(0, 1fr); align-content: start; min-width: 0; min-height: 100dvh; overflow-x: clip; } /* start: a short page must not stretch the empty support-banner row */
    .skip { position: fixed; left: var(--sp-2); top: -100px; z-index: 3000; padding: var(--sp-2) var(--sp-3); background: var(--surface); border-radius: var(--r-control); }
    .skip:focus { top: var(--sp-2); }
    .brand { display: flex; align-items: center; gap: var(--sp-2); text-decoration: none; color: var(--text); font-size: var(--fs-17); }
    .brand strong { font-weight: 600; letter-spacing: -0.01em; } /* wordmark: Inter 600, docs/brand/BRAND.md */
    .foot { display: grid; gap: var(--sp-1); } .foot span { padding: 0 var(--sp-3); overflow: hidden; text-overflow: ellipsis; }
    .foot button { justify-content: flex-start; }
    .main { min-width: 0; }
    main { view-transition-name: st-view; outline: none; }
    .ver { width: 9ch; min-height: var(--hit); padding: 0 var(--sp-2); background: var(--surface); border: 1px solid var(--border-strong); border-radius: var(--r-control); }
    kbd { font-size: var(--fs-12); color: var(--text-2); border: 1px solid var(--border); border-radius: 4px; padding: 0 4px; }
    .err { color: var(--danger-text); }
    .menu { display: none; } .scrim { display: none; }
    @media (max-width: 900px) {
      :host { grid-template-columns: minmax(0, 1fr); }
      .menu { display: inline-flex; padding: 0 var(--sp-2); }
      .scrim { display: block; position: fixed; inset: 0; z-index: 25; background: var(--scrim); animation: st-fade-in var(--dur-fast) linear; }
      .lbl, kbd { display: none; }
    }
  `,
})
export class Shell {
  protected readonly auth = inject(Auth);
  protected readonly filters = inject(GlobalFilters);
  protected readonly ws = inject(Workspace);
  protected readonly cmds = inject(Commands);
  private readonly router = inject(Router);
  private readonly i18n = inject(I18n);
  private readonly injector = inject(Injector);
  protected readonly t = this.i18n.t;
  protected readonly navOpen = signal(false);
  protected readonly prefs = signal(false);
  private readonly paletteUsed = signal(false);
  private readonly guideCmds = signal<Command[]>([]);
  protected readonly icons = { menu: Menu, search: Search, logout: LogOut, prefs: SlidersHorizontal };

  protected readonly nav = computed<NavItem[]>(() => {
    const n = (path: string, icon: NavItem['icon'], group = 'a'): NavItem => ({ path: `/${path}`, icon, group, label: this.t(`nav.${path}`) });
    return [
      n('overview', House), n('sessions', Play), n('events', Activity), n('funnels', Funnel), n('retention', Repeat), n('paths', Route),
      n('cohorts', Users), n('heatmaps', Flame), n('flags', Flag, 'b'), n('experiments', FlaskConical, 'b'), n('consent', ShieldCheck, 'b'), n('errors', Bug, 'b'),
      n('dashboards', LayoutDashboard, 'c'), n('projects', FolderKanban, 'c'), n('settings', SettingsIcon, 'c'), n('organization', Building2, 'c'), n('help', BookOpen, 'c'),
    ];
  });
  protected readonly orgOptions = computed(() => this.ws.orgs().map((o) => ({ value: o.id, label: o.name })));
  protected readonly projectOptions = computed(() => {
    const org = this.filters.value().org;
    const list = this.ws.projects().filter((p) => !org || p.organizationId === org).map((p) => ({ value: p.id, label: p.name }));
    return list.length ? list : [{ value: '', label: this.t('filters.noProject') }];
  });
  protected readonly envOptions = computed(() => [{ value: '', label: this.t('filters.envAll') }, { value: 'prod', label: 'prod' }, { value: 'dev', label: 'dev' }]);
  protected readonly range = computed<DateRange>(() => { const f = this.filters.value(); return { range: f.range, from: f.from, to: f.to }; });

  constructor() {
    effect(() => {
      const items: Command[] = [
        ...this.nav().map((i) => ({ id: i.path, label: i.label, group: this.t('palette.views'), icon: i.icon, run: () => void this.router.navigate([i.path], { queryParams: this.filters.params() }) })),
        ...this.ws.projects().map((p) => ({ id: `p-${p.id}`, label: p.name, group: this.t('filters.project'), run: () => void this.filters.set({ org: p.organizationId, project: p.id }) })),
        ...this.guideCmds(),
      ];
      this.cmds.list.set(items);
    });
    // Guides join the palette the first time it opens (and follow the language afterwards).
    effect(() => {
      if (this.cmds.open()) this.paletteUsed.set(true);
    });
    effect(() => {
      if (!this.paletteUsed()) return;
      const lang = this.i18n.lang();
      void import('../features/help/help-commands')
        .then((m) => m.guideCommands(this.injector, lang, (c) => `${this.t('nav.help')} · ${this.t('help.cat.' + c)}`, (slug) => void this.router.navigate(['/help', slug], { queryParams: this.filters.params() })))
        .then((list) => this.guideCmds.set(list))
        .catch(() => undefined);
    });
  }

  /** `?` opens the guide of the current view (or the help home). Ignored while typing or when a dialog is open. */
  protected helpKey(e: KeyboardEvent): void {
    const el = e.target as HTMLElement | null;
    if (e.key !== '?' || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented || this.cmds.open() || el?.closest('input, textarea, select, [contenteditable], dialog')) return;
    e.preventDefault();
    const slug = guideForUrl(this.router.url);
    void this.router.navigate(slug ? ['/help', slug] : ['/help'], { queryParams: this.filters.params() });
  }

  protected setRange(r: DateRange): void { void this.filters.set({ range: r.range as RangeKey, from: r.from, to: r.to }); }
}
