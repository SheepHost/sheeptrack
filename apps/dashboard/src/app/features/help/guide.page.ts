import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, computed, effect, inject, linkedSignal, resource, signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { Button, EmptyState, Skeleton } from '../../ui';
import { Guide, GuideSlug, slugsOf } from './guide.model';
import { HelpCatalog, isSlug } from './help.catalog';
import { HelpPartial } from './help-partial';
import { Markdown } from './markdown-view';
import { pickActive } from './search';

/** One guide: breadcrumb, sections with anchors, side table of contents that follows the reader, related guides, previous/next in the category. */
@Component({
  selector: 'st-guide-page',
  imports: [NgTemplateOutlet, RouterLink, Button, EmptyState, HelpPartial, Markdown, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page">
      <nav class="crumbs small" [attr.aria-label]="t('help.breadcrumb')">
        <ol>
          <li><a routerLink="/help" [queryParams]="filters.params()">{{ t('help.title') }}</a></li>
          @if (g(); as g) { <li>{{ t('help.cat.' + g.category) }}</li><li><span aria-current="page">{{ g.title }}</span></li> }
        </ol>
      </nav>

      @if (unknown() || cur.error()) {
        <st-empty-state [title]="unknown() ? t('help.notFound') : t('help.loadError')" [description]="unknown() ? t('help.notFoundText') : ''">
          <a st-button routerLink="/help" [queryParams]="filters.params()">{{ t('help.back') }}</a>
        </st-empty-state>
      } @else {
        <st-skeleton [loading]="cur.isLoading() && !g()" [lines]="10">
          @if (g(); as g) {
            <div class="layout" [attr.lang]="lang()">
              <article>
                <header>
                  <h1 #title tabindex="-1">{{ g.title }}</h1>
                  <p class="lede">{{ g.summary }}</p>
                  @if (fellBack()) { <p class="small muted" role="note" [attr.lang]="i18n.lang()">{{ t('help.fallback') }}</p> }
                </header>

                <ng-template #toc>
                  <ol>
                    @for (s of g.sections; track s.id) {
                      <li><a [href]="'#' + s.id" [class.active]="s.id === active()" [attr.aria-current]="s.id === active() ? 'location' : null" (click)="go($event, s.id)">{{ s.title }}</a></li>
                    }
                  </ol>
                </ng-template>
                <details class="toc-m">
                  <summary>{{ t('help.onThisPage') }}</summary>
                  <nav [attr.aria-label]="t('help.onThisPage')"><ng-container [ngTemplateOutlet]="toc" /></nav>
                </details>

                @for (s of g.sections; track s.id) {
                  <section [attr.aria-labelledby]="'h-' + s.id" [attr.data-sid]="s.id">
                    <h2 [id]="s.id"><span [id]="'h-' + s.id">{{ s.title }}</span>
                      <a class="anchor" [href]="'#' + s.id" [attr.aria-label]="t('help.anchor', { title: s.title })" (click)="go($event, s.id)">#</a></h2>
                    <st-md [source]="s.body" />
                  </section>
                }

                @if (related().length) {
                  <section class="related" aria-labelledby="rel">
                    <h2 id="rel">{{ t('help.related') }}</h2>
                    <ul class="grid-cards">
                      @for (r of related(); track r.slug) {
                        <li><a class="card" [routerLink]="['/help', r.slug]" [queryParams]="filters.params()"><strong>{{ r.title }}</strong><span class="muted small">{{ r.summary }}</span></a></li>
                      }
                    </ul>
                  </section>
                }

                @if (linksFailed()) {
                  <st-help-partial [message]="t('help.linksFailed')" [retryLabel]="t('ana.retry')" (retry)="links.reload()" />
                }

                <nav class="pager" [attr.aria-label]="t('help.pager')">
                  @if (prev(); as p) { <a class="card" rel="prev" [routerLink]="['/help', p.slug]" [queryParams]="filters.params()"><span class="small muted">← {{ t('help.prev') }}</span><strong>{{ p.title }}</strong></a> } @else { <span></span> }
                  @if (next(); as n) { <a class="card next" rel="next" [routerLink]="['/help', n.slug]" [queryParams]="filters.params()"><span class="small muted">{{ t('help.next') }} →</span><strong>{{ n.title }}</strong></a> }
                </nav>
              </article>

              <aside class="toc-d">
                <nav [attr.aria-label]="t('help.onThisPage')"><h2 class="small muted">{{ t('help.onThisPage') }}</h2><ng-container [ngTemplateOutlet]="toc" /></nav>
              </aside>
            </div>
          }
        </st-skeleton>
      }
    </div>
  `,
  styles: `
    ol, ul { list-style: none; margin: 0; padding: 0; }
    .crumbs ol { display: flex; flex-wrap: wrap; gap: var(--sp-1) var(--sp-2); color: var(--text-2); }
    .crumbs li + li::before { content: '/'; margin-right: var(--sp-2); }
    .layout { display: grid; grid-template-columns: minmax(0, 68ch) 15rem; gap: var(--sp-7); align-items: start; }
    /* minmax(0, 1fr): an implicit auto track would take the width of the longest pre code line */
    article { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--sp-6); min-width: 0; }
    header { display: grid; gap: var(--sp-2); } h1:focus { outline: none; }
    .lede { font-size: var(--fs-17); line-height: 1.5; color: var(--text-2); }
    section { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--sp-3); line-height: 1.65; }
    h1, h2, h3 { scroll-margin-top: calc(var(--toolbar-h) + var(--sp-4)); }
    h2 { display: flex; align-items: baseline; gap: var(--sp-2); }
    .anchor { color: var(--text-2); text-decoration: none; opacity: 0; font-weight: 400; min-width: var(--hit); text-align: center; }
    h2:hover .anchor, .anchor:focus-visible { opacity: 1; }
    @media (pointer: coarse) { .anchor { opacity: 1; } }
    .toc-d { position: sticky; top: calc(var(--toolbar-h) + var(--sp-5)); display: grid; gap: var(--sp-2); }
    .toc-d h2 { display: block; margin-bottom: var(--sp-2); font-weight: 600; text-transform: uppercase; letter-spacing: 0.06em; font-size: var(--fs-12); }
    .toc-d ol { border-left: 1px solid var(--border); }
    .toc-d a { display: block; padding: var(--sp-1) var(--sp-3); margin-left: -1px; border-left: 2px solid transparent; color: var(--text-2); text-decoration: none; font-size: var(--fs-13); line-height: 1.4; }
    .toc-d a:hover { color: var(--text); }
    a.active { color: var(--primary-text); border-left-color: var(--primary-text); font-weight: 560; }
    .toc-m { display: none; background: var(--surface); border: 1px solid var(--border); border-radius: var(--r-control); }
    .toc-m summary { cursor: pointer; display: flex; align-items: center; min-height: var(--hit); padding: 0 var(--sp-3); font-weight: 560; }
    .toc-m a { display: flex; align-items: center; min-height: var(--hit); padding: 0 var(--sp-3); color: var(--text-2); text-decoration: none; }
    .related { gap: var(--sp-3); }
    .grid-cards { display: grid; gap: var(--sp-3); grid-template-columns: repeat(auto-fill, minmax(min(100%, 200px), 1fr)); }
    a.card { display: grid; gap: var(--sp-1); align-content: start; height: 100%; text-decoration: none; color: inherit; transition: transform var(--dur-instant) var(--ease), background-color var(--dur-instant) var(--ease); }
    a.card:hover { background: var(--surface-2); } a.card:active { transform: scale(0.985); }
    .pager { display: grid; grid-template-columns: 1fr 1fr; gap: var(--sp-3); } .next { text-align: right; grid-column: 2; }
    /* 1180px: with the 280px sidebar, a narrower window would leave the text column thinner than the one-column layout */
    @media (max-width: 1180px) {
      .layout { grid-template-columns: minmax(0, 1fr); } .toc-d { display: none; } .toc-m { display: block; }
    }
    @media (max-width: 560px) { .pager { grid-template-columns: 1fr; } .next { grid-column: 1; text-align: left; } }
  `,
})
export class GuidePage {
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly filters = inject(GlobalFilters);
  private readonly catalog = inject(HelpCatalog);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  private readonly slugParam = toSignal(this.route.paramMap, { requireSync: true });
  private readonly fragment = toSignal(this.route.fragment, { initialValue: this.route.snapshot.fragment });
  private readonly slug = computed(() => this.slugParam().get('slug'));
  protected readonly unknown = computed(() => !isSlug(this.slug()));

  protected readonly cur = resource({
    params: () => { const slug = this.slug(); return isSlug(slug) ? { slug, lang: this.i18n.lang() } : undefined; },
    loader: ({ params }) => this.catalog.guide(params.slug, params.lang),
  });
  protected readonly g = computed(() => (this.cur.hasValue() ? this.cur.value().guide : null));
  protected readonly lang = computed(() => (this.cur.hasValue() ? this.cur.value().lang : this.i18n.lang()));
  protected readonly fellBack = computed(() => this.lang() !== this.i18n.lang());
  /** Slugs of the guides this one links to: its neighbours in the category (from the static category table) and its related guides. */
  private readonly prevSlug = computed(() => { const s = this.slug(), g = this.g(); if (!g || !isSlug(s)) return null; const sib = slugsOf(g.category), i = sib.indexOf(s); return i > 0 ? sib[i - 1] : null; });
  private readonly nextSlug = computed(() => { const s = this.slug(), g = this.g(); if (!g || !isSlug(s)) return null; const sib = slugsOf(g.category), i = sib.indexOf(s); return i >= 0 ? sib[i + 1] ?? null : null; });
  private readonly relatedSlugs = computed(() => (this.g()?.related ?? []).filter(isSlug));
  /** Loaded on demand (previous, next, related: a handful of guides, not the whole catalogue). */
  protected readonly links = resource({
    params: () => {
      if (!this.g()) return undefined;
      const slugs = [...new Set([this.prevSlug(), this.nextSlug(), ...this.relatedSlugs()].filter((s): s is GuideSlug => !!s))];
      return slugs.length ? { slugs, lang: this.i18n.lang() } : undefined;
    },
    loader: ({ params }) => this.catalog.load(params.slugs, params.lang),
  });
  /**
   * Guides seen so far in this language (the current one and its loaded neighbours): while the neighbours of the next guide load, the pager and
   * the related list keep showing those already known instead of disappearing and coming back.
   */
  private readonly seen = linkedSignal<{ lang: string; guides: Guide[] }, Map<string, Guide>>({
    source: () => ({ lang: this.i18n.lang(), guides: [...(this.g() ? [this.g()!] : []), ...(this.links.hasValue() ? this.links.value().guides.map((l) => l.guide) : [])] }),
    computation: (src, prev) => {
      const m = prev && prev.source.lang === src.lang ? new Map(prev.value) : new Map<string, Guide>();
      for (const g of src.guides) m.set(g.slug, g);
      return m;
    },
  });
  private readonly linked = computed(() => [...this.seen().values()]);
  /** Linked guides that could not be loaded: said in a banner rather than silently missing. */
  protected readonly linksFailed = computed(() => !!this.links.error() || (this.links.hasValue() && this.links.value().failed.length > 0));
  protected readonly related = computed(() => this.relatedSlugs().flatMap((s) => this.linked().filter((x) => x.slug === s)));
  protected readonly prev = computed(() => { const s = this.prevSlug(); return s ? this.linked().find((x) => x.slug === s) ?? null : null; });
  protected readonly next = computed(() => { const s = this.nextSlug(); return s ? this.linked().find((x) => x.slug === s) ?? null : null; });

  protected readonly active = signal('');
  private observer?: IntersectionObserver;
  private readonly visible = new Set<string>();
  private lastSlug: string | null = null;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.observer?.disconnect());
    // New guide rendered: observe its sections, then honour the #fragment or start at the top.
    effect(() => {
      const g = this.g();
      const fragment = this.fragment();
      if (!g) return;
      untracked(() => {
        const changed = this.lastSlug !== g.slug;
        this.lastSlug = g.slug;
        if (changed) { this.active.set(g.sections[0]?.id ?? ''); this.observe(g.sections.map((s) => s.id)); }
        setTimeout(() => {
          const el = fragment ? document.getElementById(fragment) : null;
          if (el) el.scrollIntoView({ behavior: this.behavior() });
          else if (changed) window.scrollTo({ top: 0 });
        });
      });
    });
  }

  /** In-page anchor: scroll and update the URL fragment without adding history entries. */
  protected go(e: Event, id: string): void {
    e.preventDefault();
    void this.router.navigate([], { relativeTo: this.route, fragment: id, replaceUrl: true, queryParamsHandling: 'preserve' });
  }

  private behavior(): ScrollBehavior {
    return matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
  }

  private observe(ids: string[]): void {
    this.observer?.disconnect();
    this.visible.clear();
    if (typeof IntersectionObserver === 'undefined') return;
    // A section counts as read once its heading is in the top third of the viewport (below the sticky toolbar).
    this.observer = new IntersectionObserver((entries) => {
      for (const e of entries) e.isIntersecting ? this.visible.add(e.target.getAttribute('data-sid') ?? '') : this.visible.delete(e.target.getAttribute('data-sid') ?? '');
      this.active.update((cur) => pickActive(ids, this.visible, cur));
    }, { rootMargin: '-72px 0px -66% 0px' });
    setTimeout(() => { this.host.nativeElement.querySelectorAll('[data-sid]').forEach((el) => this.observer?.observe(el)); });
  }
}
