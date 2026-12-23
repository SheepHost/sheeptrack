import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, Injector, afterNextRender, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRouteSnapshot, NavigationEnd, Router, RouterLink, RouterOutlet } from '@angular/router';
import { filter, map } from 'rxjs';
import { Activity, Bell, BookOpen, Bug, Building2, ChartLine, CircleUser, Contrast, Ellipsis, Flag, FlaskConical, Flame, Funnel, House, LayoutDashboard, ListFilter, LogOut, Play, Repeat, Route, Search, Settings as SettingsIcon, ShieldCheck, ShieldUser, SlidersHorizontal, TrendingUp, Users, X } from 'lucide-angular';
import { Connectivity } from '../core/api';
import { Auth } from '../core/auth';
import { GlobalFilters, MAX_DAYS, RangeKey, limitRange } from '../core/filters';
import { I18n } from '../core/i18n';
import { LanguageSync } from '../core/language-sync';
import { githubOf } from '../core/models';
import { Settings } from '../core/settings';
import { Workspace } from '../core/workspace';
import { Badge } from '../ui/badge';
import { GithubMark } from '../ui/brand-icons';
import { Button } from '../ui/button';
import { Command, CommandPalette, Commands } from '../ui/command-palette';
import { DateRange, DateRangePicker } from '../ui/date-range';
import { Icon } from '../ui/icon';
import { Logo } from '../ui/logo';
import { Option, Select } from '../ui/select';
import { NavItem, Sidebar, isUnder } from '../ui/sidebar';
import { Toasts } from '../ui/toast';
import { Toolbar } from '../ui/toolbar';
import { ViewTab, ViewTabs } from '../ui/view-tabs';
import { guideForUrl } from '../features/help/help.links';
import { PATHS_TABS } from '../features/paths/paths.logic';
import { ContractBanner } from '../features/contract-banner/contract-banner';
import { QuotaBanner } from '../features/quota-banner/quota-banner';
import { SupportBanner } from '../features/support-banner/support-banner';
import { CohortChoices, CohortFilter, CohortNote, CohortView } from './cohort-filter';
import { PreferencesSheet } from './preferences-sheet';

const NEW = '__new', MANAGE = '__manage';
const CONSENT = '/settings/consent';

/** Fixed chrome: floating glass sidebar + a row of glass capsules around the routed view. Only the view (st-view) animates on navigation. */
@Component({
  selector: 'st-shell',
  imports: [RouterOutlet, RouterLink, Sidebar, Toolbar, ViewTabs, Select, DateRangePicker, Badge, Button, Icon, Logo, CommandPalette, PreferencesSheet, SupportBanner, QuotaBanner, ContractBanner, CohortFilter, CohortNote],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown)': 'helpKey($event)', '(document:keydown.escape)': 'closeDrawer()', '(document:keydown.tab)': 'trapTab($event)', '(document:keydown.shift.tab)': 'trapTab($event)' },
  template: `
    <a class="skip" href="#main" (click)="skipToContent($event)">{{ t('shell.skip') }}</a>
    <st-support-banner />
    <div class="body">
      <st-sidebar [items]="nav()" [titles]="true" [queryParams]="filters.params()" [label]="t('shell.nav')" [(open)]="navOpen">
        <a brand class="brand" routerLink="/overview" [queryParams]="filters.params()"><st-logo [size]="22" /> <strong>SheepTrack</strong></a>
        <!-- Drawer only (900px and below): a visible way out for touch and screen-reader users, besides Escape and the scrim. -->
        <button brand class="drawer-x" type="button" [attr.aria-label]="t('common.close')" (click)="navOpen.set(false)"><st-icon [icon]="icons.close" [size]="18" /></button>
      </st-sidebar>
      @if (navOpen()) { <div class="scrim" (click)="navOpen.set(false)"></div> }
      <div class="main" [attr.inert]="modal() ? '' : null">
        <!-- One row of glass capsules: project and period on the left, search, help, theme and account on the right. -->
        <header class="appbar" [attr.inert]="modal() ? '' : null">
          <a class="brand" routerLink="/overview" [queryParams]="filters.params()" aria-label="SheepTrack"><st-logo [size]="22" /> <strong>SheepTrack</strong></a>
          <st-toolbar [attr.aria-label]="t('shell.toolbar')">
          <ng-container start>
            @if (ws.orgs().length > 1) {
              <st-select [chip]="true" [options]="orgOptions()" [value]="filters.value().org ?? ''" (valueChange)="ws.selectOrg($event)" [label]="t('filters.org')" [hideLabel]="true" />
            }
            @if (ws.failed()) {
              <span class="err small" role="alert">{{ t('workspace.switchFailed') }}</span>
              <button st-button variant="secondary" size="sm" type="button" (click)="ws.retry()">{{ t('ana.retry') }}</button>
            }
            <span class="projbox">
            @if (projInitial(); as pi) { <span class="pj" aria-hidden="true">{{ pi }}</span> }
            <st-select #proj class="proj" [class.has-pj]="!!projInitial()" [chip]="true" [options]="projectOptions()" [value]="filters.value().project ?? ''" (valueChange)="pickProject($event, proj)" [label]="t('filters.project')" [hideLabel]="true" />
            </span>
            @if (gh(); as g) {
              <button class="cap ghchip" type="button" popovertarget="st-github" [attr.aria-label]="t('github.chipLabel', { repo: g.repo })" [title]="g.repo">
                <st-icon [icon]="icons.github" [size]="16" /> <span class="lbl">{{ g.repo }}</span>
              </button>
              <div id="st-github" class="pop ghpop" popover role="group" [attr.aria-label]="t('github.title')">
                <a [href]="g.htmlUrl" target="_blank" rel="noopener noreferrer" (click)="closeGithub()">{{ t('github.repoLink') }}</a>
                <a [href]="g.htmlUrl + '/issues?q=label%3Asheeptrack'" target="_blank" rel="noopener noreferrer" (click)="closeGithub()">{{ t('github.issuesLink') }}</a>
                <a [href]="g.htmlUrl + '/releases'" target="_blank" rel="noopener noreferrer" (click)="closeGithub()">{{ t('github.releasesLink') }}</a>
                @if (ws.isAdmin() && ws.can('manage_project')) { <a routerLink="/settings/project" [queryParams]="filters.params()" (click)="closeGithub()">{{ t('github.settingsLink') }}</a> }
              </div>
            }
            @if (analysisView()) {
              @if (analysisView() !== 'env') { <st-date-range [chip]="true" [zone]="ws.project()?.timezone" [value]="range()" (valueChange)="setRange($event)" /> }
              <!-- the visible word hides on narrow screens; the sr-only copy keeps the button's name there -->
              <button class="cap more" type="button" popovertarget="st-filters" [attr.aria-label]="moreCount() ? t('filters.moreLabel', { n: moreCount() }) : null">
                <st-icon [icon]="icons.filter" [size]="16" /> <span class="lbl" aria-hidden="true">{{ t('filters.more') }}</span><span class="sr-only">{{ t('filters.more') }}</span>
                @if (moreCount()) { <st-badge tone="primary">{{ moreCount() }}</st-badge> }
              </button>
              <div id="st-filters" class="pop stack" popover (toggle)="$any($event).newState === 'open' && analysisView() === true && cohorts.open()" role="group" [attr.aria-label]="t('filters.more')">
                <st-select [options]="envOptions()" [value]="filters.value().env ?? ''" (valueChange)="filters.set({ env: $event || null })" [label]="t('filters.env')" />
                @if (analysisView() !== 'env') {
                  <label class="ver"><span>{{ t('filters.version') }}</span>
                    <input type="text" placeholder="1.4.0" [value]="filters.value().version ?? ''" (change)="filters.set({ version: $any($event.target).value.trim() || null })" />
                  </label>
                  <st-cohort-filter [view]="cohortView()" />
                }
              </div>
            }
          </ng-container>
          </st-toolbar>
          <div class="acts">
            <button class="cap search" type="button" (click)="cmds.open.set(true)" [attr.aria-label]="t('palette.open')">
              <st-icon [icon]="icons.search" [size]="16" /> <span class="ph">{{ t('palette.open') }}</span> <kbd>Ctrl K</kbd>
            </button>
            <a class="cap icon help" routerLink="/help" [queryParams]="filters.params()" [attr.aria-label]="t('nav.help')" [title]="t('nav.help')"><st-icon [icon]="icons.help" [size]="18" /></a>
            <button class="cap icon theme" type="button" (click)="toggleTheme()" [attr.aria-label]="themeLabel()" [title]="themeLabel()"><st-icon [icon]="icons.theme" [size]="18" /></button>
            <button class="cap icon avatar" type="button" popovertarget="st-account" [attr.aria-label]="t('shell.account')" [title]="auth.user()?.email ?? ''">{{ initials() }}</button>
            <div id="st-account" class="menu-pop" popover role="group" [attr.aria-label]="t('shell.account')">
              <p class="who"><span class="small">{{ t('shell.accountEmail') }}</span><strong>{{ auth.user()?.name || auth.user()?.email }}</strong>@if (auth.user()?.name) { <span class="small">{{ auth.user()?.email }}</span> }</p>
              <a routerLink="/account" [queryParams]="filters.params()" (click)="closeMenu()" autofocus><st-icon [icon]="icons.account" [size]="18" /> {{ t('account.title') }}</a>
              <button type="button" (click)="closeMenu(); prefs.set(true)"><st-icon [icon]="icons.prefs" [size]="18" /> {{ t('prefs.title') }}</button>
              <button type="button" (click)="closeMenu(); auth.logout()"><st-icon [icon]="icons.logout" [size]="18" /> {{ t('auth.logout') }}</button>
            </div>
          </div>
        </header>
        @if (ws.linkMiss(); as m) {
          <div class="row small miss" role="status" data-test="link-miss">
            <span>{{ missText(m) }}</span>
            <button st-button variant="ghost" size="sm" type="button" (click)="ws.clearMiss()">{{ t('common.close') }}</button>
          </div>
        }
        @if (analysisView() === true && filters.value().range === 'custom' && (shortened() || filters.value().clamped)) {
          <div class="row small miss" role="status" data-test="period-shortened"><span>{{ t('filters.tooLong', { n: maxDays }) }}</span></div>
        }
        <st-quota-banner />
        <st-contract-banner />
        @if (tabs(); as tb) {
          <div class="tabs"><st-view-tabs [tabs]="tb" [queryParams]="filters.params()" [label]="t('shell.tabs')" /></div>
        }
        @if (analysisView() === true) { <st-cohort-note [view]="cohortView()" /> }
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
    /* No transform, filter or backdrop-filter on :host, .body or .main: they would re-anchor the fixed drawer, scrim and bottom bar. */
    .skip { position: fixed; left: var(--sp-2); top: -100px; z-index: 3000; padding: var(--sp-2) var(--sp-3); background: var(--surface); border-radius: var(--r-control); }
    .skip:focus { top: var(--sp-2); }
    .body { display: grid; grid-template-columns: var(--sidebar-w) minmax(0, 1fr); align-items: start; flex: 1; min-width: 0; padding-left: var(--sp-3); }
    st-sidebar { margin-block: var(--sp-3); }
    .main { min-width: 0; }
    main { outline: none; padding-bottom: var(--offline-bar); }
    .brand { display: flex; align-items: center; gap: var(--sp-2); text-decoration: none; color: var(--text); }
    .brand:hover { text-decoration: none; }
    .brand strong { font-size: var(--fs-17); font-weight: 650; letter-spacing: -0.02em; } /* wordmark, docs/brand/BRAND.md */
    st-sidebar .brand { flex: 1 1 auto; min-width: 0; min-height: 44px; padding: 0 var(--sp-3); border-radius: 16px; }
    .drawer-x { display: none; flex: none; place-items: center; width: 44px; height: 44px; padding: 0; border: 0; border-radius: var(--r-pill); background: var(--hover); color: var(--text-2); cursor: pointer; }
    .drawer-x:hover { color: var(--text); }

    /* The capsule row: sticky, 64px (--appbar-h, which sticky offsets elsewhere clear). Aligned with the 1120px page column.
       Its fill fades out at the bottom, so content scrolling under the capsules softens instead of cutting off. */
    .appbar { position: sticky; top: 0; z-index: 40; display: flex; align-items: center; gap: var(--sp-2); min-height: var(--appbar-h);
      padding: var(--sp-3) max(var(--sp-5), calc((100% - 1120px) / 2 + var(--sp-5))) var(--sp-2);
      background: linear-gradient(to bottom, var(--bg) 70%, color-mix(in srgb, var(--bg) 0%, transparent)); }
    .appbar > .brand { display: none; }
    .appbar st-toolbar { flex: 1 1 0; }
    .acts { display: flex; align-items: center; gap: var(--sp-2); flex: 0 1 auto; min-width: 0; }

    /* Liquid Glass capsule: translucent fill, blur, thin bright top edge, hairline that turns strong under prefers-contrast: more. */
    .cap { display: inline-flex; align-items: center; gap: var(--sp-2); height: 44px; padding: 0 var(--sp-4) 0 var(--sp-3); border: 0; border-radius: var(--r-pill);
      color: var(--text); font: inherit; font-size: var(--fs-14); font-weight: 600; letter-spacing: var(--track-14); white-space: nowrap; cursor: pointer; text-decoration: none;
      background: var(--glass-bg); backdrop-filter: var(--glass-blur); -webkit-backdrop-filter: var(--glass-blur);
      box-shadow: inset 0 0 0 1px var(--border), inset 0 1px 0 var(--glass-edge), 0 1px 3px var(--sh-a);
      transition: background-color var(--dur-instant) var(--ease), transform var(--dur-instant) var(--ease); }
    .cap:hover { background: var(--glass-bg-solid); text-decoration: none; }
    .cap:active { transform: scale(0.97); }
    .cap st-icon { flex: none; color: var(--glass-text-2); }
    .cap.icon { width: 44px; padding: 0; justify-content: center; flex: none; }
    .avatar { font-size: var(--fs-13); font-weight: 650; letter-spacing: 0; anchor-name: --st-account; }
    .search { flex: 0 1 13rem; min-width: 44px; font-weight: 500; color: var(--glass-text-2); text-align: start; }
    .search .ph { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    kbd { flex: none; font: 600 11px/1 var(--font-ui); padding: 5px 7px; border-radius: 7px; background: var(--hover); color: var(--glass-text-2); }
    /* A long name is cut in its capsule; the initial and the select never part. */
    .projbox { display: flex; align-items: center; gap: var(--sp-2); max-width: min(18rem, 100%); }
    .appbar ::ng-deep st-select.proj { flex: 0 1 auto; grid-template-columns: minmax(0, 1fr); }
    .appbar ::ng-deep st-select.proj select { max-width: 100%; }
    /* Project initial: a small accent square drawn over the project capsule (the select itself stays the control). */
    .pj { position: relative; z-index: 1; flex: none; display: grid; place-items: center; width: 24px; height: 24px; margin-left: 10px; margin-right: calc(-1 * (24px + 10px + var(--sp-2)));
      border-radius: 8px; background: var(--primary); color: var(--on-primary); font-size: var(--fs-12); font-weight: 700; pointer-events: none; }
    .appbar ::ng-deep st-select.proj.has-pj.chip .wrap > select { padding-left: 43px; }
    @media (prefers-contrast: more) { .cap { box-shadow: inset 0 0 0 1px var(--border-strong); } }

    /* Popovers (account menu, filters, GitHub links): glass sheets in the top layer, so the toolbar's sideways scroll cannot clip them. */
    .menu-pop, .pop { margin: 0; width: min(18rem, calc(100vw - 2 * var(--sp-3))); color: var(--text); border: 0; border-radius: var(--r-card);
      background: var(--sheet-bg); backdrop-filter: var(--glass-blur); -webkit-backdrop-filter: var(--glass-blur);
      box-shadow: inset 0 0 0 1px var(--border), inset 0 1px 0 var(--glass-edge), var(--elev-2); }
    .menu-pop { position: fixed; inset: auto var(--sp-3) auto auto; top: calc(var(--appbar-h) - var(--sp-2)); padding: var(--sp-2); }
    .menu-pop:not(:popover-open) { display: none; }
    .menu-pop { position-anchor: --st-account; top: calc(anchor(bottom) + var(--sp-2)); right: anchor(right); left: auto; position-try-fallbacks: flip-inline; }
    .who { display: grid; padding: var(--sp-2) var(--sp-3) var(--sp-3); margin: 0 0 var(--sp-1); border-bottom: 1px solid var(--border); overflow: hidden; }
    .who strong, .who span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .who span { color: var(--glass-text-2); }
    .menu-pop a, .menu-pop button { display: flex; align-items: center; gap: var(--sp-3); width: 100%; min-height: var(--hit); padding: 0 var(--sp-3); background: none; border: 0; border-radius: var(--r-control); color: var(--text);
      font-weight: 500; cursor: pointer; text-decoration: none; text-align: start; }
    .menu-pop st-icon { color: var(--glass-text-2); }
    .menu-pop a:hover, .menu-pop button:hover { background: var(--hover); text-decoration: none; }
    .more { anchor-name: --st-filters; }
    .ghchip { anchor-name: --st-github; max-width: 14rem; } .ghchip .lbl { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .ghpop { display: grid; gap: var(--sp-1); padding: var(--sp-2); }
    .ghpop:not(:popover-open) { display: none; }
    .ghpop a { display: flex; align-items: center; min-height: var(--hit); padding: 0 var(--sp-3); border-radius: var(--r-control); color: var(--text); font-weight: 500; text-decoration: none; }
    .ghpop a:hover { background: var(--hover); }
    /* Under the button where anchor positioning exists, top right otherwise. */
    .pop { position: fixed; inset: auto var(--sp-3) auto auto; top: calc(var(--toolbar-h) + var(--sp-1)); padding: var(--sp-4); }
    .pop:not(:popover-open) { display: none; } /* .stack sets display and would keep a closed popover on screen */
    .pop { position-anchor: --st-filters; top: calc(anchor(bottom) + var(--sp-2)); left: anchor(left); position-try-fallbacks: flip-inline; }
    /* Where anchoring works, drop the fallback's right edge: with both edges set, every flip is narrower than the popover and the browser keeps the first one. */
    @supports (anchor-name: --a) { .pop { right: auto; } }
    .ghpop { position-anchor: --st-github; }
    .ver { display: grid; gap: var(--sp-2); } .ver span { font-size: var(--fs-13); font-weight: 560; }
    .ver input { width: 100%; min-width: 0; min-height: var(--hit); padding: 0 var(--sp-3); background: var(--control-bg); border: 1px solid var(--border-strong); border-radius: var(--r-control); }

    .miss { margin: var(--sp-2) max(var(--sp-5), calc((100% - 1120px) / 2 + var(--sp-5))) 0; padding: var(--sp-2) var(--sp-4); background: var(--surface-2); border-radius: var(--r-control); }
    .miss span { flex: 1 1 16rem; }
    .tabs { max-width: 1120px; margin-inline: auto; padding-inline: var(--sp-5); }
    .err { color: var(--danger-text); }
    .scrim { display: none; }
    .quick { display: none; }
    /* Below 1240px the search capsule folds to a round button (the palette is still Ctrl K). */
    @media (max-width: 1240px) { .search { flex: none; width: 44px; padding: 0; justify-content: center; } .search .ph, .search kbd { display: none; } }
    /* Below 1100px "Filters" folds to its icon (and count), like the search capsule; its name stays in aria-label. */
    @media (max-width: 1100px) { .more .lbl { display: none; } .more { min-width: 44px; padding-inline: var(--sp-3); justify-content: center; } }
    /* Next to the sidebar on a narrow laptop or a tablet in landscape the capsules may need two lines: the row then scrolls with the page
       (as below 900px) instead of pinning a two-line bar over the content. */
    @media (min-width: 901px) and (max-width: 1000px) {
      :host { --toolbar-h: 0px; }
      .appbar { position: static; align-items: start; background: none; }
    }
    @media (max-width: 900px) {
      /* Phones and tablets: the sticky offsets no longer clear a capsule row (it scrolls away, see below). */
      :host { --toolbar-h: 0px; }
      .body { grid-template-columns: minmax(0, 1fr); padding-left: 0; }
      st-sidebar { margin-block: 0; }
      /* Two rows: brand and the round buttons, then the filters. Too tall to stay pinned on a phone, so the row scrolls with the page. */
      .appbar { position: static; height: auto; flex-wrap: wrap; row-gap: var(--sp-3); padding: var(--sp-3) var(--sp-4) var(--sp-1); background: none; }
      .appbar > .brand { display: flex; order: 0; margin-right: auto; min-height: 44px; }
      .acts { order: 1; }
      .appbar st-toolbar { order: 2; flex: 1 1 100%; }
      /* the project name gives way first, so the period and the filters button stay on its line (360px wide included) */
      .appbar .projbox { flex: 1 1 6rem; max-width: 14rem; }
      .appbar st-toolbar ::ng-deep st-select.chip .wrap > select { padding-right: 28px; } .appbar st-toolbar ::ng-deep st-select.chip .chev { right: 8px; }
      .scrim { display: block; position: fixed; inset: 0; z-index: 45; background: var(--scrim); animation: st-fade-in var(--dur-fast) linear; touch-action: none; overscroll-behavior: contain; }
      .lbl { display: none; }
      /* Popovers pinned to the right edge: anchored to the button's left edge they ran off a phone's screen. */
      .pop { left: auto; right: var(--sp-3); position-try-fallbacks: none; }
      .drawer-x { display: grid; }
      .tabs { padding-inline: var(--sp-4); }
      .miss { margin-inline: var(--sp-4); }
      /* Bottom navigation: a floating glass capsule with the four places people go to most, plus "More" for the full drawer.
         68px tall with its bottom margin, the height of --bottom-bar. */
      .quick { display: flex; position: fixed; inset: auto var(--sp-3) calc(var(--sp-2) + env(safe-area-inset-bottom)) var(--sp-3); z-index: 35; justify-content: space-around;
        padding: 6px var(--sp-1); border-radius: var(--r-sheet);
        background: var(--glass-bg); backdrop-filter: var(--glass-blur); -webkit-backdrop-filter: var(--glass-blur);
        box-shadow: inset 0 0 0 1px var(--border), inset 0 1px 0 var(--glass-edge), var(--elev-2); }
      .quick a, .quick button { display: grid; justify-items: center; gap: 2px; min-width: 60px; padding: 0; background: none; border: 0; border-radius: 16px; color: var(--glass-text-2);
        font-size: var(--fs-12); line-height: var(--lh-12); font-weight: 600; text-decoration: none; cursor: pointer; }
      .quick .pi { display: grid; place-items: center; width: 56px; height: 30px; border-radius: var(--r-pill); transition: background-color var(--dur-instant) var(--ease); }
      .quick .on { color: var(--text); } .quick .on .pi { background: var(--primary-tint); color: var(--primary-text); }
      main { padding-bottom: calc(80px + var(--offline-bar)); }
    }
    @media (max-width: 400px) { .appbar > .brand strong { display: none; } }
  `,
})
export class Shell {
  protected readonly auth = inject(Auth);
  protected readonly filters = inject(GlobalFilters);
  protected readonly ws = inject(Workspace);
  protected readonly cmds = inject(Commands);
  private readonly router = inject(Router);
  private readonly i18n = inject(I18n);
  private readonly settings = inject(Settings);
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
  protected readonly icons = { close: X, more: Ellipsis, search: Search, logout: LogOut, prefs: SlidersHorizontal, account: CircleUser, filter: ListFilter, help: BookOpen, github: GithubMark, theme: Contrast };
  /** Repo linked to the current project: the chip and its popover only exist when there is one. */
  protected readonly gh = computed(() => githubOf(this.ws.project()));

  /** Sidebar section titles: what you look at ("Analyser") and what you act on ("Piloter"). */
  private readonly analyse = computed(() => this.t('shell.group.analyse'));
  private readonly steer = computed(() => this.t('shell.group.steer'));
  /**
   * Every view, one entry each, in sidebar order: command palette and quick navigation. The sidebar groups some of them (`nav`).
   * Overview has no section; settings, organisation and administration are pinned to the foot of the sidebar (`end`).
   */
  private readonly views = computed<NavItem[]>(() => {
    const A = this.analyse(), P = this.steer();
    const n = (path: string, icon: NavItem['icon'], group: string, end = false): NavItem => ({ path: `/${path}`, icon, group, label: this.t(`nav.${path}`), ...(end ? { end } : {}) });
    return [
      n('overview', House, ''),
      // A custom role that took replays or personal data away hides those views (the server refuses them anyway).
      n('trends', TrendingUp, A), n('funnels', Funnel, A), n('retention', Repeat, A), n('paths', Route, A), ...(this.ws.can('view_personal_data') ? [n('events', Activity, A)] : []),
      ...(this.ws.can('view_replays') ? [n('sessions', Play, A)] : []), n('heatmaps', Flame, A), n('errors', Bug, A),
      n('flags', Flag, P), n('experiments', FlaskConical, P), n('cohorts', Users, P), n('dashboards', LayoutDashboard, P),
      ...(this.ws.canWrite() ? [n('alerts', Bell, P)] : []), // members and above: the server refuses alerts to viewers
      // Settings > Consent has its own entry under "Piloter": Settings is not highlighted there.
      { ...n('settings', SettingsIcon, '', true), except: [CONSENT] }, n('organization', Building2, '', true),
      ...(this.auth.isOperator() ? [n('admin', ShieldUser, '', true)] : []), n('help', BookOpen, ''),
    ];
  });
  /** Entries that group several views: the tabs shown above the page, the sidebar entry and where it leads. */
  private readonly tabGroups = computed(() => {
    const v = (path: string): ViewTab => ({ path: `/${path}`, label: this.t(`nav.${path}`) });
    return [
      { entry: { path: '/trends', label: this.t('nav.analyses'), icon: ChartLine, group: this.analyse() } as NavItem, tabs: ['trends', 'funnels', 'retention', 'paths', ...(this.ws.can('view_personal_data') ? ['events'] : [])].map(v) },
      { entry: { path: '/flags', label: this.t('nav.flagsExperiments'), icon: Flag, group: this.steer() } as NavItem, tabs: ['flags', 'experiments'].map(v) },
    ];
  });
  protected readonly nav = computed<NavItem[]>(() => {
    const out: NavItem[] = [];
    const done = new Set<string>();
    for (const item of this.views()) {
      if (item.path === '/help') continue; // the capsule row carries it
      const g = this.tabGroups().find((x) => x.tabs.some((t) => t.path === item.path));
      if (!g) { out.push(item); continue; }
      if (done.has(g.entry.path)) continue;
      done.add(g.entry.path);
      out.push({ ...g.entry, also: g.tabs.map((t) => t.path) });
      // Consent lives under Settings but is something you steer: it gets an entry next to flags (sidebar only; the palette already has it).
      if (g.entry.path === '/flags') out.push({ path: CONSENT, label: this.t('nav.consent'), icon: ShieldCheck, group: this.steer() });
    }
    return out;
  });
  private readonly url = toSignal(this.router.events.pipe(filter((e) => e instanceof NavigationEnd), map(() => this.router.url)), { initialValue: this.router.url });
  /** Tabs of the entry the current view belongs to (a flag's own page counts: it is under /flags). */
  protected readonly tabs = computed<ViewTab[] | null>(() => this.tabGroups().find((g) => g.tabs.some((t) => isUnder(this.url(), t.path)))?.tabs ?? null);
  /** Bottom bar on phones. */
  protected readonly quick = computed(() => ['/overview', '/trends', '/sessions', '/errors'].map((p) => this.nav().find((i) => i.path === p)!).filter(Boolean));
  protected isOn(i: NavItem): boolean { return [i.path, ...(i.also ?? [])].some((p) => isUnder(this.url(), p)); }
  /** Avatar: first and last name initials ("Lucie Arnaud" -> "LA"), else the e-mail's first letter. Array.from: an emoji is one letter, not half a surrogate pair. */
  protected readonly initials = computed(() => {
    const u = this.auth.user(), first = (s: string) => Array.from(s)[0] ?? '';
    const words = (u?.name ?? '').trim().split(/\s+/).filter(Boolean);
    const out = words.length ? first(words[0]) + (words.length > 1 ? first(words[words.length - 1]) : '') : first((u?.email ?? '').trim());
    return (out || '?').toLocaleUpperCase();
  });
  /** First letter of the current project, shown in the accent square of the project capsule. */
  protected readonly projInitial = computed(() => Array.from(this.ws.project()?.name.trim() ?? '')[0] ?? '');
  /** The theme the screen shows now: the forced one, else the system's. */
  private readonly systemDark = signal(typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches);
  private readonly shownDark = computed(() => { const th = this.settings.value().theme; return th === 'dark' || (th === 'system' && this.systemDark()); });
  protected readonly themeLabel = computed(() => this.t(this.shownDark() ? 'shell.theme.toLight' : 'shell.theme.toDark'));
  /** Shortcut for the Theme row of Preferences: forces the opposite of what is shown ("System" stays one click away there). */
  protected toggleTheme(): void { this.settings.set({ theme: this.shownDark() ? 'light' : 'dark' }); }
  protected closeGithub(): void { (document.getElementById('st-github') as HTMLElement & { hidePopover?: () => void } | null)?.hidePopover?.(); }
  protected closeMenu(): void { (document.getElementById('st-account') as HTMLElement & { hidePopover?: () => void } | null)?.hidePopover?.(); }
  /** Period, environment and version only mean something on views flagged `data.filters` (app.routes.ts); 'env': the environment only (live feed). */
  protected readonly analysisView = toSignal(this.router.events.pipe(filter((e) => e instanceof NavigationEnd), map(() => this.flagged(this.router.routerState.snapshot.root))),
    { initialValue: this.flagged(this.router.routerState.snapshot.root) });
  protected readonly cohorts = inject(CohortChoices);
  protected readonly cohortView = toSignal(this.router.events.pipe(filter((e) => e instanceof NavigationEnd), map(() => this.cohortData(this.router.routerState.snapshot.root))),
    { initialValue: this.cohortData(this.router.routerState.snapshot.root) });
  protected readonly moreCount = computed(() => (this.filters.value().env ? 1 : 0) + (this.filters.value().version && this.analysisView() !== 'env' ? 1 : 0)
    + (this.analysisView() === true && this.cohortView() === 'on' ? [this.filters.value().cohort, this.filters.value().notCohort].filter(Boolean).length : 0));
  protected readonly orgOptions = computed(() => this.ws.orgs().map((o) => ({ value: o.id, label: o.name })));
  /** Creating a project needs the admin role (same rule as the Projects page). */
  private readonly canCreate = computed(() => ['owner', 'admin'].includes(this.ws.org()?.role ?? ''));
  protected readonly projectOptions = computed(() => {
    const org = this.filters.value().org;
    const list: Option[] = this.ws.projects().filter((p) => !org || p.organizationId === org).map((p) => ({ value: p.id, label: p.name }));
    return [...(list.length ? list : [{ value: '', label: this.t('filters.noProject') }]), ...(this.canCreate() ? [{ value: NEW, label: `+ ${this.t('projects.new')}` }] : []), { value: MANAGE, label: this.t('projects.manage') }];
  });
  protected readonly envOptions = computed(() => [{ value: '', label: this.t('filters.envAll') }, { value: 'prod', label: 'prod' }, { value: 'dev', label: 'dev' }]);
  protected readonly range = computed<DateRange>(() => { const f = this.filters.value(); return { range: f.range, from: f.from, to: f.to }; });

  constructor() {
    // A 403 capability_required: say which part of the role is missing, in the user's language (pages show their own generic error).
    const net = inject(Connectivity), toasts = inject(Toasts);
    effect(() => {
      const hit = net.capabilityDenied();
      if (hit) untracked(() => toasts.show(this.ws.restriction()?.inactive ? this.t('capability.inactive') : this.t('capability.denied', { action: this.t('capability.' + hit.capability) }), 'error'));
    });
    // No organization left: every other screen needs one, so lead to the page that creates it. The account and the help stay reachable.
    effect(() => {
      if (this.ws.noOrg() && !['/organization', '/account', '/help', '/admin'].some((p) => isUnder(this.url(), p))) untracked(() => void this.router.navigate(['/organization'], { replaceUrl: true }));
    });
    inject(LanguageSync); // the language of the e-mails the server sends follows the one chosen here
    if (typeof matchMedia === 'function') {
      const mq = matchMedia('(max-width: 900px)');
      const on = () => this.narrow.set(mq.matches);
      mq.addEventListener('change', on);
      const dark = matchMedia('(prefers-color-scheme: dark)');
      const onDark = () => this.systemDark.set(dark.matches);
      dark.addEventListener('change', onDark);
      inject(DestroyRef).onDestroy(() => { mq.removeEventListener('change', on); dark.removeEventListener('change', onDark); });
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

  /** The deepest route that says something wins: a child may show fewer filters than its section. */
  private flagged(r: ActivatedRouteSnapshot): boolean | 'env' {
    let out: boolean | 'env' = false;
    for (let x: ActivatedRouteSnapshot | null = r; x; x = x.firstChild) out = x.data['filters'] ?? out;
    return out;
  }

  private cohortData(r: ActivatedRouteSnapshot): CohortView {
    let out: CohortView = 'on';
    for (let x: ActivatedRouteSnapshot | null = r; x; x = x.firstChild) out = x.data['cohort'] ?? out;
    return out;
  }

  protected readonly maxDays = MAX_DAYS;
  /** The last edit of the custom dates made the period too long, and its other bound was moved. */
  protected readonly shortened = signal(false);
  protected setRange(r: DateRange): void {
    const cut = r.range === 'custom' ? limitRange(r, this.filters.value()) : null;
    this.shortened.set(!!cut);
    void this.filters.set({ range: r.range as RangeKey, from: r.from, to: r.to, ...cut });
  }
}
