import { ChangeDetectionStrategy, Component, computed, inject, input, resource } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { I18n } from '../../core/i18n';
import { Lang } from '../../core/settings';
import { Button, EmptyState, SegmentedControl, Skeleton } from '../../ui';
import { Markdown } from '../help/markdown-view';
import { httpStatus, valueOf } from '../observe/format';
import { LoadError } from '../observe/load-error';
import { LegalFrame } from './legal-frame';
import { LegalApi } from './legal.api';
import { contractBody, dayText } from './legal.logic';
import { SubprocessorList } from './subprocessor-list';

/** /legal/dpa and /legal/subprocessors, without login. `?lang=fr|en` chooses the language of the text (default: the interface). */
@Component({
  selector: 'st-legal-page',
  imports: [Button, EmptyState, LegalFrame, LoadError, Markdown, RouterLink, SegmentedControl, Skeleton, SubprocessorList],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <st-legal-frame>
      <div bar class="row tight">
        <st-segmented [label]="t('legal.language')" [options]="languages" [value]="language()" (valueChange)="choose($event)" />
        <button st-button type="button" (click)="print()">{{ t('legal.print') }}</button>
      </div>
      <nav class="row" [attr.aria-label]="t('legal.pages')">
        <a routerLink="/legal/dpa" [queryParams]="{ lang: language() }" [attr.aria-current]="doc() === 'dpa' ? 'page' : null">{{ t('legal.dpa') }}</a>
        <a routerLink="/legal/subprocessors" [queryParams]="{ lang: language() }" [attr.aria-current]="doc() === 'subprocessors' ? 'page' : null">{{ t('legal.sub') }}</a>
      </nav>
      @if (doc() === 'dpa') {
        @if (missing(text.error())) { <st-empty-state [title]="t('legal.none')" [description]="t('legal.noneHint')" /> }
        @else if (text.error()) { <st-load-error (retry)="text.reload()" /> }
        @else {
          <st-skeleton [loading]="!text.hasValue()" [lines]="12">
            @if (valueOf(text); as d) {
              @if (d.draft) { <p class="draft" role="note" data-test="legal-draft">{{ t('legal.draftNotice') }}</p> }
              <p class="muted small ver">{{ t('legal.versionOf', { version: d.version, date: day(d.date) }) }}</p>
              <article [attr.lang]="d.language"><st-md [source]="body(d.text)" /></article>
            }
          </st-skeleton>
        }
      } @else {
        <h1>{{ t('legal.sub') }}</h1>
        <p class="muted">{{ t('legal.sub.intro') }}</p>
        @if (missing(list.error())) { <st-empty-state [title]="t('legal.none')" [description]="t('legal.noneHint')" /> }
        @else if (list.error()) { <st-load-error (retry)="list.reload()" /> }
        @else { <st-skeleton [loading]="!list.hasValue()" [lines]="8">@if (valueOf(list); as l) { <st-subprocessor-list [items]="l.items" [lang]="language()" /> }</st-skeleton> }
      }
    </st-legal-frame>
  `,
  styles: `
    nav { gap: var(--sp-2) var(--sp-4); } nav a { padding-block: var(--sp-2); } nav a[aria-current] { color: var(--text); font-weight: 600; text-decoration: none; }
    p { margin: 0; max-width: 72ch; } article { line-height: 1.6; }
    .ver { margin-bottom: var(--sp-3); }
    .draft { margin-bottom: var(--sp-3); padding: var(--sp-3) var(--sp-4); border: 1px solid var(--warning); border-radius: var(--r-control); font-weight: 560; }
    @media print { nav { display: none; } }
  `,
})
export class LegalPage {
  private readonly api = inject(LegalApi);
  private readonly router = inject(Router);
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly valueOf = valueOf;
  protected readonly body = contractBody;
  protected readonly languages = [{ value: 'fr', label: 'Français' }, { value: 'en', label: 'English' }];
  /** Route data. */
  readonly doc = input<'dpa' | 'subprocessors'>('dpa');
  /** Query parameter. */
  readonly lang = input<string>();
  protected readonly language = computed<Lang>(() => { const l = this.lang(); return l === 'fr' || l === 'en' ? l : this.i18n.lang(); });

  protected readonly text = resource({ params: () => (this.doc() === 'dpa' ? this.language() : undefined), loader: ({ params }) => firstValueFrom(this.api.published(params)) });
  protected readonly list = resource({ params: () => (this.doc() === 'subprocessors' ? true : undefined), loader: () => firstValueFrom(this.api.subprocessors()) });

  protected missing(err: unknown): boolean { return httpStatus(err) === 404; }
  protected day(d: string): string { return dayText(this.i18n.lang(), d); }
  protected choose(lang: string): void { if (lang !== this.language()) void this.router.navigate([], { queryParams: { lang }, queryParamsHandling: 'merge', replaceUrl: true }); }
  protected print(): void { window.print(); }
}
