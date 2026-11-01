import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { I18n } from '../../core/i18n';
import { GuideSlug } from './guide.model';
import { HelpView, VIEW_GUIDE } from './help.links';

/** Small "?" button to the guide of a view: `<st-help-link view="funnels" />` (table in help.links.ts) or `<st-help-link slug="..." />`. */
@Component({
  selector: 'st-help-link',
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<a [routerLink]="['/help', target()]" [attr.aria-label]="t('help.about')" [attr.title]="t('help.about')">?</a>`,
  styles: `
    :host { display: inline-flex; vertical-align: middle; }
    a { display: inline-grid; place-items: center; width: var(--hit); height: var(--hit); border-radius: 50%; color: var(--text-2); text-decoration: none;
      font: 600 var(--fs-13)/1 var(--font-ui); transition: background-color var(--dur-instant) var(--ease), color var(--dur-instant) var(--ease); }
    a::before { content: ''; position: absolute; width: 22px; height: 22px; border-radius: 50%; border: 1px solid var(--border-strong); }
    a { position: relative; }
    a:hover { background: var(--surface-2); color: var(--text); }
  `,
})
export class HelpLink {
  readonly view = input<HelpView>();
  readonly slug = input<GuideSlug>();
  protected readonly t = inject(I18n).t;
  protected readonly target = computed(() => this.slug() ?? (this.view() ? VIEW_GUIDE[this.view()!] : ''));
}
