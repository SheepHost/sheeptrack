import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { DropErrors } from '../../core/api-analytics';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';

/** Why people may have stopped at a funnel step: how many met an error, a failed request or a rage click in that session, and the three most frequent. Counts only, no names. */
@Component({
  selector: 'st-drop-errors',
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (data(); as d) {
      @if (d.examined > 0) {
        <div class="box" data-test="drop-errors">
          <h3>{{ t('funnels.trouble') }}</h3>
          <p>{{ lead() }}</p>
          @if (d.affected) {
            <ul class="counts">
              @for (c of counts(); track c.key) { <li class="num">{{ t('funnels.trouble.' + c.key, { n: n(c.users) }) }}</li> }
            </ul>
            @if (d.topErrors.length || d.topRequests.length) {
              <div class="tops">
                @if (d.topErrors.length) {
                  <section><h4>{{ t('funnels.trouble.topErrors') }}</h4>
                    <ol>@for (e of d.topErrors; track $index) {
                      <li>@if (e.issueId) { <a [routerLink]="['/errors', e.issueId]" [queryParams]="filters.params()">{{ e.title }}</a> } @else { <span>{{ e.title }}</span> } <span class="muted small num who">{{ users(e.users) }}</span></li>
                    }</ol></section>
                }
                @if (d.topRequests.length) {
                  <section><h4>{{ t('funnels.trouble.topRequests') }}</h4>
                    <ol>@for (r of d.topRequests; track $index) {
                      <li><span><code>{{ r.method }} {{ r.host ?? '' }}{{ r.path }}</code> {{ r.status ? t('funnels.trouble.answered', { s: r.status }) : t('funnels.trouble.noAnswer') }}</span> <span class="muted small num who">{{ users(r.users) }}</span></li>
                    }</ol></section>
                }
              </div>
            }
          }
          @for (x of notes(); track x) { <p class="muted small">{{ x }}</p> }
        </div>
      }
    }
  `,
  styles: `
    .box { display: grid; gap: var(--sp-3); margin-block: var(--sp-3) var(--sp-5); } p { margin: 0; }
    h3 { font-size: var(--fs-15); line-height: var(--lh-15); font-weight: 600; } h4 { font-size: var(--fs-13); line-height: var(--lh-13); font-weight: 600; color: var(--text-2); margin: 0 0 var(--sp-2); }
    ul, ol { list-style: none; margin: 0; padding: 0; } .counts { display: flex; flex-wrap: wrap; gap: var(--sp-1) var(--sp-5); }
    .tops { display: grid; gap: var(--sp-4) var(--sp-6); grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr)); }
    ol { display: grid; gap: var(--sp-2); } ol li { display: flex; justify-content: space-between; align-items: baseline; gap: var(--sp-3); } ol li > :first-child { min-width: 0; overflow-wrap: anywhere; } .who { white-space: nowrap; }
  `,
})
export class DropErrorsView {
  readonly data = input.required<DropErrors | null | undefined>();
  protected readonly filters = inject(GlobalFilters);
  private readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly n = (v: number) => this.i18n.number(v);
  protected readonly users = (v: number) => (v === 1 ? this.t('funnels.trouble.users.one') : this.t('funnels.trouble.users', { n: this.n(v) }));
  protected readonly lead = computed(() => {
    const d = this.data()!;
    if (!d.affected) return this.t(d.withoutSession === d.examined ? 'funnels.trouble.unknown' : 'funnels.trouble.none');
    return this.t(d.affected === 1 ? 'funnels.trouble.lead.one' : 'funnels.trouble.lead', { a: this.n(d.affected), n: this.n(d.examined), p: this.i18n.pct(d.affected / d.examined, 0) });
  });
  protected readonly counts = computed(() => { const d = this.data()!; return [{ key: 'errors', users: d.errors }, { key: 'requests', users: d.failedRequests }, { key: 'rage', users: d.rageClicks }].filter((c) => c.users > 0); });
  protected readonly notes = computed(() => {
    const d = this.data()!;
    return [
      ...(d.examined < d.total ? [this.t('funnels.trouble.latest', { n: this.n(d.examined) })] : []),
      ...(d.withoutSession && d.withoutSession < d.examined ? [this.t(d.withoutSession === 1 ? 'funnels.trouble.noSession.one' : 'funnels.trouble.noSession', { n: this.n(d.withoutSession) })] : []),
    ];
  });
}
