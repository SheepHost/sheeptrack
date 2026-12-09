import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, Injector, afterNextRender, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRouteSnapshot, NavigationEnd, Router, RouterLink, RouterOutlet } from '@angular/router';
import { filter, map } from 'rxjs';
import { Activity, BookOpen, Bug, Building2, ChartLine, CircleUser, Ellipsis, Flag, FlaskConical, Flame, Funnel, Github, House, LayoutDashboard, ListFilter, LogOut, Play, Repeat, Route, Search, Settings as SettingsIcon, ShieldCheck, SlidersHorizontal, TrendingUp, Users } from 'lucide-angular';
import { Auth } from '../core/auth';
import { GlobalFilters, RangeKey } from '../core/filters';
import { I18n } from '../core/i18n';
import { githubOf } from '../core/models';
import { Workspace } from '../core/workspace';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Command, CommandPalette, Commands } from '../ui/command-palette';
import { DateRange, DateRangePicker } from '../ui/date-range';
import { Icon } from '../ui/icon';
import { Logo } from '../ui/logo';
import { Option, Select } from '../ui/select';
import { NavItem, Sidebar, isUnder } from '../ui/sidebar';
import { Toolbar } from '../ui/toolbar';
import { ViewTab, ViewTabs } from '../ui/view-tabs';
import { guideForUrl } from '../features/help/help.links';
import { PATHS_TABS } from '../features/paths/paths.logic';
import { SupportBanner } from '../features/support-banner/support-banner';
import { PreferencesSheet } from './preferences-sheet';

const NEW = '__new', MANAGE = '__manage';

/** Fixed chrome: translucent sidebar + toolbar around the routed view. Only the view (st-view) animates on navigation. */
@Component({
  selector: 'st-shell',
  imports: [RouterOutlet, RouterLink, Sidebar, Toolbar, ViewTabs, Select, DateRangePicker, Badge, Button, Icon, Logo, CommandPalette, PreferencesSheet, SupportBanner],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown)': 'helpKey($event)', '(document:keydown.escape)': 'closeDrawer()', '(document:keydown.tab)': 'trapTab($event)', '(document:keydown.shift.tab)': 'trapTab($event)' },
  template: `
    <a class="skip" href="#main" (click)="skipToContent($event)">{{ t('shell.skip') }}</a>
    <st-support-banner />
    <header class="appbar" [attr.inert]="modal() ? '' : null">
      <a class="brand" routerLink="/overview" [queryParams]="filters.params()" aria-label="SheepTrack"><st-logo [size]="28" /> <strong>SheepTrack</strong></a>
      <button class="search" type="button" (click)="cmds.open.set(true)" [attr.aria-label]="t('palette.open')">
        <st-icon [icon]="icons.search" [size]="18" /> <span class="ph">{{ t('palette.placeholder') }}</span> <kbd>Ctrl K</kbd>
      </button>
      <a st-button variant="ghost" size="icon" class="help" routerLink="/help" [queryParams]="filters.params()" [attr.aria-label]="t('nav.help')" [title]="t('nav.help')"><st-icon [icon]="icons.help" [size]="20" /></a>
      <button class="avatar" type="button" popovertarget="st-account" [attr.aria-label]="t('shell.account')" [title]="auth.user()?.email ?? ''">{{ initial() }}</button>
      <div id="st-account" class="menu-pop" popover role="group" [attr.aria-label]="t('shell.account')">
        <p class="who"><span class="small muted">{{ t('shell.accountEmail') }}</span><strong>{{ auth.user()?.name || auth.user()?.email }}</strong>@if (auth.user()?.name) { <span class="small muted">{{ auth.user()?.email }}</span> }</p>
        <a routerLink="/account" [queryParams]="filters.params()" (click)="closeMenu()" autofocus><st-icon [icon]="icons.account" [size]="18" /> {{ t('account.title') }}</a>
        <button type="button" (click)="closeMenu(); prefs.set(true)"><st-icon [icon]="icons.prefs" [size]="18" /> {{ t('prefs.title') }}</button>
        <button type="button" (click)="closeMenu(); auth.logout()"><st-icon [icon]="icons.logout" [size]="18" /> {{ t('auth.logout') }}</button>
      </div>
    </header>
    <div class="body">
      <st-sidebar [items]="nav()" [queryParams]="filters.params()" [label]="t('shell.nav')" [(open)]="navOpen">
        <a brand class="brand" routerLink="/overview" [queryParams]="filters.params()"><st-logo [size]="28" /> <strong>SheepTrack</strong></a>
      </st-sidebar>
      @if (navOpen()) { <div class="scrim" (click)="navOpen.set(false)"></div> }
      <div class="main" [attr.inert]="modal() ? '' : null">
        <st-toolbar>
          <ng-container start>
            @if (ws.orgs().length > 1) {
              <st-select [chip]="true" [options]="orgOptions()" [value]="filters.value().org ?? ''" (valueChange)="ws.selectOrg($event)" [label]="t('filters.org')" [hideLabel]="true" />
            }
            @if (ws.failed()) {
              <span class="err small" role="alert">{{ t('workspace.switchFailed') }}</span>
              <button st-button variant="secondary" size="sm" type="button" (click)="ws.retry()">{{ t('ana.retry') }}</button>
            }
            <st-select #proj [chip]="true" [options]="projectOptions()" [value]="filters.value().project ?? ''" (valueChange)="pickProject($event, proj)" [label]="t('filters.project')" [hideLabel]="true" />
            @if (gh(); as g) {
              <button class="chipbtn ghchip" type="button" popovertarget="st-github" [attr.aria-label]="t('github.chipLabel', { repo: g.repo })" [title]="g.repo">
                <st-icon [icon]="icons.github" [size]="16" /> <span class="lbl">{{ g.repo }}</span>
              </button>
              <div id="st-github" class="pop ghpop" popover role="group" [attr.aria-label]="t('github.title')">
                <a [href]="g.htmlUrl" target="_blank" rel="noopener noreferrer" (click)="closeGithub()">{{ t('github.repoLink') }}</a>
                <a [href]="g.htmlUrl + '/issues?q=label%3Asheeptrack'" target="_blank" rel="noopener noreferrer" (click)="closeGithub()">{{ t('github.issuesLink') }}</a>
                <a [href]="g.htmlUrl + '/releases'" target="_blank" rel="noopener noreferrer" (click)="closeGithub()">{{ t('github.releasesLink') }}</a>
                @if (ws.isAdmin()) { <a routerLink="/settings/project" [queryParams]="filters.params()" (click)="closeGithub()">{{ t('github.settingsLink') }}</a> }
              </div>
            }
            @if (analysisView()) {
              <st-date-range [chip]="true" [value]="range()" (valueChange)="setRange($event)" />
              <button class="chipbtn more" type="button" popovertarget="st-filters" [attr.aria-label]="moreCount() ? t('filters.moreLabel', { n: moreCount() }) : null">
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
        </st-toolbar>
        @if (ws.linkMiss(); as m) {
          <div class="row small miss" role="status" data-test="link-miss">
            <span>{{ missText(m) }}</span>
            <button st-button variant="ghost" size="sm" type="button" (click)="ws.clearMiss()">{{ t('common.close') }}</button>
          </div>
        }
        @if (tabs(); as tb) {
          <div class="tabs"><st-view-tabs [tabs]="tb" [queryParams]="filters.params()" [label]="t('shell.tabs')" /></div>
        }
        <main #main id="main" tabindex="-1"><router-outlet /></main>
      </div>
    </div>
    <nav class="quick" [attr.aria-label]="t('shell.quick')" [attr.inert]="modal() ? '' : null">
      @for (q of quick(); track q.path) {
        <a [routerLink]="q.path" [queryParams]="filters.params()" [class.on]="isOn(q)" [attr.aria-current]="isOn(q) ? 'page' : null"><span class="pi"><st-icon [icon]="q.icon" [size]="20" /></span>{{ q.label }}</a>
      }
      <button #menuBtn class="menu" type="button" [attr.aria-expanded]="navOpen()" (click)="navOpen.set(true)"><span class="pi"><st-icon [icon]="icons.more" [size]="20" /></span>{{ t('shell.more') }}</button>
    </nav>
    <st-command-palette />
    <st-preferences-sheet [(open)]="prefs" />
  `,
  styles: `
    :host { display: flex; flex-direction: column; min-width: 0; min-height: 100dvh; overflow-x: clip; }
    .skip { position: fixed; left: var(--sp-2); top: -100px; z-index: 3000; padding: var(--sp-2) var(--sp-3); background: var(--surface); border-radius: var(--r-control); }
    .skip:focus { top: var(--sp-2); }
    /* App bar: brand, one big search field, help and the account menu. Material is only the chrome, never behind data. */
    .appbar { position: sticky; top: 0; z-index: 40; display: flex; align-items: center; gap: var(--sp-3); height: var(--appbar-h); padding: 0 var(--sp-4) 0 var(--sp-5);
      background: var(--glass-bg); backdrop-filter: var(--glass-blur); -webkit-backdrop-filter: var(--glass-blur); }
    .appbar .brand { width: calc(var(--sidebar-w) - var(--sp-5) - var(--sp-3)); flex: none; }
    .brand { display: flex; align-items: center; gap: var(--sp-2); text-decoration: none; color: var(--text); font-size: var(--fs-17); }
    .brand:hover { text-decoration: none; }
    .brand strong { font-weight: 600; letter-spacing: -0.01em; } /* wordmark: Inter 600, docs/brand/BRAND.md */
    .search { flex: 1 1 auto; max-width: 600px; display: flex; align-items: center; gap: var(--sp-3); height: 44px; padding: 0 var(--sp-4) 0 var(--sp-4); margin-right: auto;
      background: var(--surface-2); border: 0; border-radius: var(--r-pill); color: var(--text-2); cursor: pointer; text-align: start; transition: background-color var(--dur-instant) var(--ease); }
    .search:hover { background: color-mix(in srgb, var(--surface-2) 85%, var(--text)); color: var(--text); } /* the label darkens with the fill: text-2 on the mixed fill would fall under 4.5:1 */
    .search:hover kbd { color: var(--text); }
    .search .ph { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    kbd { font-size: var(--fs-12); color: var(--text-2); border: 1px solid var(--border-strong); border-radius: 6px; padding: 0 6px; }
    .help { border-radius: var(--r-pill); color: var(--text-2); }
    .avatar { flex: none; width: 36px; height: 36px; border: 0; border-radius: var(--r-pill); background: var(--primary); color: var(--on-primary); font-weight: 600; font-size: var(--fs-15); cursor: pointer; anchor-name: --st-account; }
    .menu-pop { position: fixed; inset: auto var(--sp-3) auto auto; top: calc(var(--appbar-h) - var(--sp-2)); margin: 0; width: min(18rem, calc(100vw - 2 * var(--sp-3))); padding: var(--sp-2);
      background: var(--surface); color: var(--text); border: 1px solid var(--border); border-radius: var(--r-card); box-shadow: var(--elev-2); }
    .menu-pop:not(:popover-open) { display: none; }
    .menu-pop { position-anchor: --st-account; top: calc(anchor(bottom) + var(--sp-1)); right: anchor(right); left: auto; position-try-fallbacks: flip-inline; }
    .who { display: grid; padding: var(--sp-2) var(--sp-3) var(--sp-3); margin-bottom: var(--sp-1); border-bottom: 1px solid var(--border); overflow: hidden; }
    .who strong, .who span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .menu-pop a, .menu-pop button { display: flex; align-items: center; gap: var(--sp-3); width: 100%; min-height: var(--hit); padding: 0 var(--sp-3); background: none; border: 0; border-radius: var(--r-control); color: var(--text);
      font-weight: 520; cursor: pointer; text-decoration: none; text-align: start; }
    .menu-pop a:hover, .menu-pop button:hover { background: var(--surface-2); text-decoration: none; }
    .body { display: grid; grid-template-columns: var(--sidebar-w) minmax(0, 1fr); align-content: start; flex: 1; min-width: 0; }
    .main { min-width: 0; }
    main { outline: none; }
    .miss { max-width: 1120px; margin: var(--sp-2) auto 0; padding: var(--sp-2) var(--sp-4); background: var(--surface-2); border-radius: var(--r-control); }
    .miss span { flex: 1 1 16rem; }
    .tabs { max-width: 1120px; margin-inline: auto; padding-inline: var(--sp-5); }
    .more { anchor-name: --st-filters; }
    .ghchip { anchor-name: --st-github; max-width: 14rem; } .ghchip .lbl { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .ghpop { display: grid; gap: var(--sp-1); padding: var(--sp-2); }
    .ghpop:not(:popover-open) { display: none; }
    .ghpop a { display: flex; align-items: center; min-height: var(--hit); padding: 0 var(--sp-3); border-radius: var(--r-control); color: var(--text); font-weight: 520; text-decoration: none; }
    .ghpop a:hover { background: var(--surface-2); }
    .chipbtn { display: inline-flex; align-items: center; gap: var(--sp-2); min-height: 36px; padding: 0 var(--sp-4); background: var(--surface-2); border: 0; border-radius: var(--r-pill); font-weight: 560; font-size: var(--fs-13); cursor: pointer; transition: background-color var(--dur-instant) var(--ease); }
    .chipbtn:hover { background: color-mix(in srgb, var(--surface-2) 85%, var(--text)); }
    @media (pointer: coarse) { .chipbtn { min-height: var(--hit); } }
    /* Top layer, so the toolbar's sideways scroll cannot clip it. Under the button where anchor positioning exists, top right otherwise. */
    .pop { position: fixed; inset: auto var(--sp-3) auto auto; top: calc(var(--toolbar-h) + var(--sp-1)); width: min(18rem, calc(100vw - 2 * var(--sp-3))); margin: 0;
      padding: var(--sp-4); background: var(--surface); color: var(--text); border: 1px solid var(--border); border-radius: var(--r-card); box-shadow: var(--elev-2); }
    .pop:not(:popover-open) { display: none; } /* .stack sets display and would keep a closed popover on screen */
    .pop { position-anchor: --st-filters; top: calc(anchor(bottom) + var(--sp-1)); left: anchor(left); position-try-fallbacks: flip-inline; }
    .ghpop { position-anchor: --st-github; }
    .ver { display: grid; gap: var(--sp-2); } .ver span { font-size: var(--fs-13); font-weight: 560; }
    .ver input { min-height: var(--hit); padding: 0 var(--sp-3); background: var(--surface); border: 1px solid var(--border-strong); border-radius: var(--r-control); }
    .err { color: var(--danger-text); }
    .scrim { display: none; }
    .quick { display: none; }
    @media (max-width: 900px) {
      .body { grid-template-columns: minmax(0, 1fr); }
      .appbar { padding-inline: var(--sp-4); gap: var(--sp-2); }
      .appbar .brand { width: auto; } .appbar .brand strong { display: none; }
      .search { max-width: none; } .search .ph, .search kbd { display: none; } .search { flex: none; width: 44px; padding: 0; justify-content: center; margin-right: 0; } .appbar .brand { margin-right: auto; }
      .scrim { display: block; position: fixed; inset: 0; z-index: 45; background: var(--scrim); animation: st-fade-in var(--dur-fast) linear; }
      .lbl { display: none; }
      .tabs { padding-inline: var(--sp-4); }
      /* Bottom navigation: the five places people go to most, plus "More" for the full drawer. */
      .quick { display: flex; position: fixed; inset: auto 0 0 0; z-index: 35; justify-content: space-around; padding: var(--sp-2) var(--sp-2) calc(var(--sp-2) + env(safe-area-inset-bottom));
        background: var(--glass-bg-solid); border-top: 1px solid var(--border); }
      .quick a, .quick button { display: grid; justify-items: center; gap: 2px; min-width: 64px; padding: 0; background: none; border: 0; color: var(--text-2); font-size: var(--fs-12); font-weight: 560; text-decoration: none; cursor: pointer; }
      .quick .pi { display: grid; place-items: center; width: 56px; height: 30px; border-radius: var(--r-pill); transition: background-color var(--dur-instant) var(--ease); }
      .quick .on { color: var(--primary-text); } .quick .on .pi { background: var(--primary-tint); }
      main { padding-bottom: 80px; }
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
  private readonly menuBtn = viewChild<ElementRef<HTMLButtonElement>>('menuBtn');
  private readonly mainEl = viewChild<ElementRef<HTMLElement>>('main');
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly narrow = signal(typeof matchMedia === 'function' && matchMedia('(max-width: 900px)').matches);
  /** The drawer is a modal only on phones and tablets: there the page behind it is inert, focus moves in and Escape closes it. */
  protected readonly modal = computed(() => this.navOpen() && this.narrow());
  protected readonly prefs = signal(false);
  private readonly paletteUsed = signal(false);
  private readonly guideCmds = signal<Command[]>([]);
  protected readonly icons = { more: Ellipsis, search: Search, logout: LogOut, prefs: SlidersHorizontal, account: CircleUser, filter: ListFilter, help: BookOpen, github: Github };
  /** Repo linked to the current project: the chip and its popover only exist when there is one. */
  protected readonly gh = computed(() => githubOf(this.ws.project()));

  /** Every view, one entry each: command palette and quick navigation. The sidebar groups some of them (`nav`). */
  private readonly views = computed<NavItem[]>(() => {
    const n = (path: string, icon: NavItem['icon'], group: string): NavItem => ({ path: `/${path}`, icon, group, label: this.t(`nav.${path}`) });
    return [
      n('overview', House, 'a'), n('dashboards', LayoutDashboard, 'a'), n('trends', TrendingUp, 'b'), n('funnels', Funnel, 'b'),
      n('retention', Repeat, 'b'), n('paths', Route, 'b'), n('events', Activity, 'b'),
      n('sessions', Play, 'c'), n('heatmaps', Flame, 'c'), n('errors', Bug, 'c'),
      n('flags', Flag, 'd'), n('experiments', FlaskConical, 'd'), n('cohorts', Users, 'd'),
      n('settings', SettingsIcon, 'e'), n('organization', Building2, 'e'), ...(this.auth.isOperator() ? [n('admin', ShieldCheck, 'f')] : []), n('help', BookOpen, 'e'),
    ];
  });
  /** Entries that group several views: the tabs shown above the page, the sidebar entry and where it leads. */
  private readonly tabGroups = computed(() => {
    const v = (path: string): ViewTab => ({ path: `/${path}`, label: this.t(`nav.${path}`) });
    return [
      { entry: { path: '/trends', label: this.t('nav.analyses'), icon: ChartLine, group: 'b' } as NavItem, tabs: ['trends', 'funnels', 'retention', 'paths', 'events'].map(v) },
      { entry: { path: '/flags', label: this.t('nav.flagsExperiments'), icon: Flag, group: 'd' } as NavItem, tabs: ['flags', 'experiments'].map(v) },
    ];
  });
  protected readonly nav = computed<NavItem[]>(() => {
    const out: NavItem[] = [];
    const done = new Set<string>();
    for (const item of this.views()) {
      if (item.path === '/help') continue; // the app bar carries it
      const g = this.tabGroups().find((x) => x.tabs.some((t) => t.path === item.path));
      if (!g) { out.push(item); continue; }
      if (done.has(g.entry.path)) continue;
      done.add(g.entry.path);
      out.push({ ...g.entry, also: g.tabs.map((t) => t.path) });
    }
    return out;
  });
  private readonly url = toSignal(this.router.events.pipe(filter((e) => e instanceof NavigationEnd), map(() => this.router.url)), { initialValue: this.router.url });
  /** Tabs of the entry the current view belongs to (a flag's own page counts: it is under /flags). */
  protected readonly tabs = computed<ViewTab[] | null>(() => this.tabGroups().find((g) => g.tabs.some((t) => isUnder(this.url(), t.path)))?.tabs ?? null);
  /** Bottom bar on phones. */
  protected readonly quick = computed(() => ['/overview', '/trends', '/sessions', '/errors'].map((p) => this.nav().find((i) => i.path === p)!).filter(Boolean));
  protected isOn(i: NavItem): boolean { return [i.path, ...(i.also ?? [])].some((p) => isUnder(this.url(), p)); }
  protected readonly initial = computed(() => (Array.from((this.auth.user()?.name || this.auth.user()?.email || '?').trim())[0] ?? '?').toLocaleUpperCase()); // Array.from: an emoji is one letter, not half a surrogate pair
  protected closeGithub(): void { (document.getElementById('st-github') as HTMLElement & { hidePopover?: () => void } | null)?.hidePopover?.(); }
  protected closeMenu(): void { (document.getElementById('st-account') as HTMLElement & { hidePopover?: () => void } | null)?.hidePopover?.(); }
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
    if (typeof matchMedia === 'function') {
      const mq = matchMedia('(max-width: 900px)');
      const on = () => this.narrow.set(mq.matches);
      mq.addEventListener('change', on);
      inject(DestroyRef).onDestroy(() => mq.removeEventListener('change', on));
    }
    // Opening moves focus to the first link; closing gives it back to the "More" button (if focus was in the drawer or lost).
    let wasModal = false;
    effect(() => {
      const open = this.modal();
      untracked(() => {
        if (open) afterNextRender(() => this.host.nativeElement.querySelector<HTMLElement>('st-sidebar a')?.focus(), { injector: this.injector });
        else if (wasModal) afterNextRender(() => { const a = document.activeElement; if (!a || a === document.body || this.host.nativeElement.querySelector('st-sidebar')?.contains(a)) this.menuBtn()?.nativeElement.focus(); }, { injector: this.injector });
        wasModal = open;
      });
    });
    effect(() => {
      const items: Command[] = [
        ...this.views().map((i) => ({ id: i.path, label: i.label, group: this.t('palette.views'), icon: i.icon, run: () => void this.router.navigate([i.path], { queryParams: this.filters.params() }) })),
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

  /** The page has a <base href="/">, so a bare #main link would reload the app at the root: move the focus to the content instead. */
  protected skipToContent(e: Event): void {
    e.preventDefault();
    const m = this.mainEl()?.nativeElement;
    m?.focus();
    m?.scrollIntoView({ block: 'start' });
  }

  protected closeDrawer(): void { if (this.modal()) this.navOpen.set(false); }

  /** Focus trap of the phone drawer: Tab wraps from its last link to its first (Shift+Tab the other way), and focus that got out comes back. */
  protected trapTab(e: Event): void {
    if (!this.modal()) return;
    const items = [...this.host.nativeElement.querySelectorAll<HTMLElement>('st-sidebar a[href], st-sidebar button:not([disabled])')];
    if (!items.length) return;
    const k = e as KeyboardEvent, at = document.activeElement as HTMLElement | null, i = at ? items.indexOf(at) : -1;
    const wrap = i === -1 || (k.shiftKey ? i === 0 : i === items.length - 1);
    if (!wrap) return;
    k.preventDefault();
    (k.shiftKey && i !== -1 ? items[items.length - 1] : items[0]).focus();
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
  /** The link named an organization or a project this user cannot reach: say what is shown instead. */
  protected missText(m: { kind: 'org' | 'project'; org: string | null }): string {
    const org = this.ws.orgs().find((o) => o.id === m.org)?.name ?? '';
    const project = this.ws.project()?.name;
    if (m.kind === 'org') return this.t('workspace.missOrg', { org });
    return project ? this.t('workspace.missProject', { org, project }) : this.t('workspace.missProjectNone', { org });
  }

  protected pickProject(value: string, menu: Select): void {
    this.ws.clearMiss();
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
