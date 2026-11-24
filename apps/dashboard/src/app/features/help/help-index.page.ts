import { ChangeDetectionStrategy, Component, computed, inject, input, resource, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Search } from 'lucide-angular';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { Badge, Button, EmptyState, Icon, Skeleton } from '../../ui';
import { GuideCategory } from './guide.model';
import { HelpCatalog } from './help.catalog';
import { Segment, searchGuides } from './search';

export const CATEGORIES: GuideCategory[] = ['start', 'install', 'analytics', 'replay', 'flags', 'privacy', 'admin'];

/** Text with its highlighted parts in `<mark>`; segments are bound as text, never as HTML. */
@Component({
  selector: 'st-hl',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `@for (x of s(); track $index) { @if (x.hit) { <mark>{{ x.text }}</mark> } @else { <ng-container>{{ x.text }}</ng-container> } }`,
  styles: `mark { background: var(--primary-tint); color: inherit; border-radius: 2px; padding: 0 1px; font-weight: 600; }`,
})
class Hl { readonly s = input.required<Segment[]>(); }

/** Help home: guides by category, or ranked full-text results while a query is typed. */
@Component({
  selector: 'st-help-index-page',
  imports: [RouterLink, Hl, Badge, Button, EmptyState, Icon, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page" style="--accent: var(--series-2)">
      <div class="page-head"><div class="stack"><h1>{{ t('help.title') }}</h1><p class="muted lede">{{ t('help.intro') }}</p></div></div>

      <div class="search" role="search">
        <st-icon [icon]="searchIcon" />
        <input type="search" [value]="query()" (input)="query.set($any($event.target).value)" [attr.aria-label]="t('help.search')" [placeholder]="t('help.search')" autocomplete="off" />
      </div>

      @if (guides.error()) {
        <st-empty-state [title]="t('help.loadError')"><button st-button type="button" (click)="guides.reload()">{{ t('ana.retry') }}</button></st-empty-state>
      } @else {
        <st-skeleton [loading]="guides.isLoading()" [lines]="8">
          @if (failed().length) {
            <div class="partial" role="alert"><span>{{ t('help.partial', { n: failed().length }) }}</span><button st-button size="sm" type="button" (click)="guides.reload()">{{ t('ana.retry') }}</button></div>
          }
          @if (hits(); as list) {
            <p class="muted small" role="status">{{ list.length === 1 ? t('help.result1') : t('help.results', { n: list.length }) }}</p>
            @if (!list.length) { <st-empty-state [title]="t('help.noResults')" [description]="t('help.noResultsText')" /> }
            <ul class="results">
              @for (h of list; track h.guide.slug) {
                <li>
                  <a class="card" [routerLink]="['/help', h.guide.slug]" [fragment]="h.sectionId ?? undefined" [queryParams]="filters.params()">
                    <span class="head"><strong><st-hl [s]="h.title" /></strong>
                      <st-badge>{{ t('help.cat.' + h.guide.category) }}</st-badge></span>
                    <span class="muted"><st-hl [s]="h.summary" /></span>
                    @if (h.excerpt) { <span class="small excerpt"><st-hl [s]="h.excerpt" /></span> }
                  </a>
                </li>
              }
            </ul>
          } @else {
            @for (g of groups(); track g.category) {
              <section [attr.aria-labelledby]="'cat-' + g.category" class="group">
                <h2 [id]="'cat-' + g.category">{{ t('help.cat.' + g.category) }}</h2>
                <ul class="grid-cards">
                  @for (x of g.guides; track x.guide.slug) {
                    <li><a class="card" [routerLink]="['/help', x.guide.slug]" [queryParams]="filters.params()">
                      <strong>{{ x.guide.title }}</strong><span class="muted small">{{ x.guide.summary }}</span></a></li>
                  }
                </ul>
              </section>
            }
          }
        </st-skeleton>
      }
    </div>
  `,
  styles: `
    .lede { max-width: 68ch; }
    .partial { display: flex; align-items: center; gap: var(--sp-3); flex-wrap: wrap; padding: var(--sp-3) var(--sp-4); border: 1px solid var(--warning); border-radius: var(--r-control); }
    .search { display: flex; align-items: center; gap: var(--sp-3); padding: 0 var(--sp-3); max-width: 560px; background: var(--surface); border: 1px solid var(--border-strong); border-radius: var(--r-control); }
    .search:focus-within { outline: 2px solid var(--focus); outline-offset: 2px; }
    .search input { flex: 1; min-width: 0; min-height: var(--hit); background: none; border: 0; outline: 0; }
    ul { list-style: none; margin: 0; padding: 0; }
    .group { display: grid; gap: var(--sp-3); } .group + .group { margin-top: var(--sp-2); }
    .results { display: grid; gap: var(--sp-3); max-width: 760px; }
    a.card { display: grid; gap: var(--sp-1); align-content: start; height: 100%; text-decoration: none; color: inherit; transition: transform var(--dur-instant) var(--ease), background-color var(--dur-instant) var(--ease); }
    a.card:hover { background: var(--surface-2); } a.card:active { transform: scale(0.985); }
    .head { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-3); }
    .excerpt { color: var(--text-2); overflow-wrap: anywhere; }
  `,
})
export class HelpIndexPage {
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly filters = inject(GlobalFilters);
  private readonly catalog = inject(HelpCatalog);
  protected readonly searchIcon = Search;
  protected readonly query = signal('');
  protected readonly guides = resource({
    params: () => this.i18n.lang(),
    loader: async ({ params }) => {
      const r = await this.catalog.loadAll(params);
      if (!r.guides.length) throw new Error('no guide could be loaded'); // nothing to show: the error state, with its retry
      return r;
    },
  });
  /** Guides that could not be loaded (some of them only): reported in a banner instead of silently missing from the list. */
  protected readonly failed = computed(() => (this.guides.hasValue() ? this.guides.value().failed : []));
  private readonly loaded = computed(() => (this.guides.hasValue() ? this.guides.value().guides : []));
  private readonly list = computed(() => this.loaded().map((l) => l.guide));
  protected readonly groups = computed(() => CATEGORIES.map((category) => ({ category, guides: this.loaded().filter((l) => l.guide.category === category) })).filter((g) => g.guides.length));
  /** null while the query is empty, so the category view shows. */
  protected readonly hits = computed(() => (this.query().trim() ? searchGuides(this.list(), this.query()) : null));
}
