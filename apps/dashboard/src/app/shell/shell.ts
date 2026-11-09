import { ChangeDetectionStrategy, Component, Injector, computed, effect, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRouteSnapshot, NavigationEnd, Router, RouterLink, RouterOutlet } from '@angular/router';
import { filter, map } from 'rxjs';
import { Activity, BookOpen, Bug, Building2, CircleUser, Flag, FlaskConical, Flame, Funnel, House, LayoutDashboard, ListFilter, LogOut, Menu, Play, Repeat, Route, Search, Settings as SettingsIcon, SlidersHorizontal, TrendingUp, Users } from 'lucide-angular';
import { Auth } from '../core/auth';
import { GlobalFilters, RangeKey } from '../core/filters';
import { I18n } from '../core/i18n';
import { Workspace } from '../core/workspace';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Command, CommandPalette, Commands } from '../ui/command-palette';
import { DateRange, DateRangePicker } from '../ui/date-range';
import { Icon } from '../ui/icon';
import { Logo } from '../ui/logo';
import { Option, Select } from '../ui/select';
import { NavItem, Sidebar } from '../ui/sidebar';
import { Toolbar } from '../ui/toolbar';
import { guideForUrl } from '../features/help/help.links';
import { PATHS_TABS } from '../features/paths/paths.logic';
import { SupportBanner } from '../features/support-banner/support-banner';
import { PreferencesSheet } from './preferences-sheet';

const NEW = '__new', MANAGE = '__manage';

/** Fixed chrome: translucent sidebar + toolbar around the routed view. Only the view (st-view) animates on navigation. */
@Component({
  selector: 'st-shell',
  imports: [RouterOutlet, RouterLink, Sidebar, Toolbar, Select, DateRangePicker, Badge, Button, Icon, Logo, CommandPalette, PreferencesSheet, SupportBanner],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown)': 'helpKey($event)' },
  template: `
    <st-support-banner />
    <a class="skip" href="#main">{{ t('shell.skip') }}</a>
    <st-sidebar [items]="nav()" [queryParams]="filters.params()" [label]="t('shell.nav')" [(open)]="navOpen">
      <a brand class="brand" routerLink="/overview" [queryParams]="filters.params()"><st-logo [size]="28" /> <strong>SheepTrack</strong></a>
      <div footer class="foot">
        <span class="small muted" [title]="auth.user()?.email ?? ''">{{ auth.user()?.name || auth.user()?.email }}</span>
        <a st-button variant="ghost" size="sm" routerLink="/account" [queryParams]="filters.params()" (click)="navOpen.set(false)"><st-icon [icon]="icons.account" [size]="16" /> {{ t('account.title') }}</a>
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
          <st-select #proj [options]="projectOptions()" [value]="filters.value().project ?? ''" (valueChange)="pickProject($event, proj)" [label]="t('filters.project')" [hideLabel]="true" />
          @if (analysisView()) {
            <st-date-range [value]="range()" (valueChange)="setRange($event)" />
            <button st-button class="more" variant="secondary" type="button" popovertarget="st-filters" [attr.aria-label]="t('filters.moreLabel', { n: moreCount() })">
              <st-icon [icon]="icons.filter" [size]="16" /> <span class="lbl">{{ t('filters.more') }}</span>
              @if (moreCount()) { <st-badge tone="primary">{{ moreCount() }}</st-badge> }
            </button>
            <div id="st-filters" class="pop stack" popover role="group" [attr.aria-label]="t('filters.more')">
              <st-select [options]="envOptions()" [value]="filters.value().env ?? ''" (valueChange)="filters.set({ env: $event || null })" [label]="t('filters.env')" />
              <label class="ver"><span>{{ t('filters.version') }}</span>
                <input type="text" placeholder="1.4.0" [value]="filters.value().version ?? ''" (change)="filters.set({ version: $any($event.target).value.trim() || null })" />
              </label>
            </div>
          }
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
    main { outline: none; }
    .more { anchor-name: --st-filters; }
    /* Top layer, so the toolbar's sideways scroll cannot clip it. Under the button where anchor positioning exists, top right otherwise. */
    .pop { position: fixed; inset: auto var(--sp-3) auto auto; top: calc(var(--toolbar-h) + var(--sp-1)); width: min(18rem, calc(100vw - 2 * var(--sp-3))); margin: 0;
      padding: var(--sp-4); background: var(--surface); color: var(--text); border: 1px solid var(--border); border-radius: var(--r-card); box-shadow: var(--elev-2); }
    .pop:not(:popover-open) { display: none; } /* .stack sets display and would keep a closed popover on screen */
    .pop { position-anchor: --st-filters; top: calc(anchor(bottom) + var(--sp-1)); left: anchor(left); position-try-fallbacks: flip-inline; }
    .ver { display: grid; gap: var(--sp-2); } .ver span { font-size: var(--fs-13); font-weight: 560; }
    .ver input { min-height: var(--hit); padding: 0 var(--sp-3); background: var(--surface); border: 1px solid var(--border-strong); border-radius: var(--r-control); }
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
  protected readonly icons = { menu: Menu, search: Search, logout: LogOut, prefs: SlidersHorizontal, account: CircleUser, filter: ListFilter };

  protected readonly nav = computed<NavItem[]>(() => {
    const n = (path: string, icon: NavItem['icon'], group: string): NavItem => ({ path: `/${path}`, icon, group, label: this.t(`nav.${path}`) });
    const analyze = this.t('help.cat.analytics'), behavior = this.t('nav.group.behavior'), product = this.t('nav.group.product');
    return [
      n('overview', House, analyze), n('dashboards', LayoutDashboard, analyze), n('trends', TrendingUp, analyze), n('funnels', Funnel, analyze),
      n('retention', Repeat, analyze), n('paths', Route, analyze), n('events', Activity, analyze),
      n('sessions', Play, behavior), n('heatmaps', Flame, behavior), n('errors', Bug, behavior),
      n('flags', Flag, product), n('experiments', FlaskConical, product), n('cohorts', Users, product),
      n('settings', SettingsIcon, ''), n('organization', Building2, ''), n('help', BookOpen, ''),
    ];
  });
  /** Period, environment and version only mean something on views flagged `data.filters` (app.routes.ts). */
  protected readonly analysisView = toSignal(this.router.events.pipe(filter((e) => e instanceof NavigationEnd), map(() => this.flagged(this.router.routerState.snapshot.root))),
    { initialValue: this.flagged(this.router.routerState.snapshot.root) });
  protected readonly moreCount = computed(() => (this.filters.value().env ? 1 : 0) + (this.filters.value().version ? 1 : 0));
  protected readonly orgOptions = computed(() => this.ws.orgs().map((o) => ({ value: o.id, label: o.name })));
  protected readonly projectOptions = computed(() => {
    const org = this.filters.value().org;
    const list: Option[] = this.ws.projects().filter((p) => !org || p.organizationId === org).map((p) => ({ value: p.id, label: p.name }));
    return [...(list.length ? list : [{ value: '', label: this.t('filters.noProject') }]), { value: NEW, label: `+ ${this.t('projects.new')}` }, { value: MANAGE, label: this.t('projects.manage') }];
  });
  protected readonly envOptions = computed(() => [{ value: '', label: this.t('filters.envAll') }, { value: 'prod', label: 'prod' }, { value: 'dev', label: 'dev' }]);
  protected readonly range = computed<DateRange>(() => { const f = this.filters.value(); return { range: f.range, from: f.from, to: f.to }; });

  constructor() {
    effect(() => {
      const items: Command[] = [
        ...this.nav().map((i) => ({ id: i.path, label: i.label, group: this.t('palette.views'), icon: i.icon, run: () => void this.router.navigate([i.path], { queryParams: this.filters.params() }) })),
        ...this.extraCmds(),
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

  /** The two trailing entries of the project menu are actions: run them and put the menu back on the current project. */
  protected pickProject(value: string, menu: Select): void {
    if (value !== NEW && value !== MANAGE) { void this.filters.set({ project: value || null }); return; }
    menu.value.set(this.filters.value().project ?? '');
    void this.router.navigate(['/projects'], { queryParams: { ...this.filters.params(), ...(value === NEW ? { new: 1 } : {}) } });
  }

  /** Palette entries for screens outside the sidebar and for each Paths tab (?tab= is read by the Paths page). */
  private extraCmds(): Command[] {
    const go = (id: string, label: string, path: string, query: Record<string, string> = {}): Command =>
      ({ id, label, group: this.t('palette.views'), run: () => void this.router.navigate([path], { queryParams: { ...this.filters.params(), ...query } }) });
    return [
      ...PATHS_TABS.filter((v) => v !== 'paths').map((v) => go(`paths-${v}`, `${this.t('nav.paths')} · ${this.t('paths.tab.' + v)}`, '/paths', { tab: v })),
      go('projects', this.t('projects.manage'), '/projects'), go('consent', this.t('nav.consent'), '/settings/consent'), go('account', this.t('account.title'), '/account'),
    ];
  }

  private flagged(r: ActivatedRouteSnapshot): boolean {
    for (let x: ActivatedRouteSnapshot | null = r; x; x = x.firstChild) if (x.data['filters']) return true;
    return false;
  }

  protected setRange(r: DateRange): void { void this.filters.set({ range: r.range as RangeKey, from: r.from, to: r.to }); }
}
