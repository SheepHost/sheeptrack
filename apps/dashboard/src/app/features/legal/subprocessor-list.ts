import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { I18n } from '../../core/i18n';
import { Lang } from '../../core/settings';
import { Badge } from '../../ui';
import { safeLink } from '../help/markdown';
import { Subprocessor } from './legal.api';

/** The companies that handle data for the hosted offer: what for, which data, where, and what covers a transfer out of the EU. */
@Component({
  selector: 'st-subprocessor-list',
  imports: [Badge],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ul>
      @for (s of items(); track s.name) {
        <li>
          <div class="row tight"><strong>{{ s.name }}</strong>@if (s.optional) { <st-badge>{{ t('legal.sub.optional') }}</st-badge> }</div>
          <dl>
            <dt>{{ t('legal.sub.purpose') }}</dt><dd [attr.lang]="lang()">{{ s.purpose[lang()] }}</dd>
            @if (s.data; as d) { <dt>{{ t('legal.sub.data') }}</dt><dd [attr.lang]="lang()">{{ d[lang()] }}</dd> }
            <dt>{{ t('legal.sub.location') }}</dt><dd [attr.lang]="lang()">{{ s.location[lang()] }}</dd>
            <dt>{{ t('legal.sub.transfer') }}</dt><dd [attr.lang]="lang()">{{ s.transfer[lang()] }}</dd>
            @if (href(s); as h) { <dt>{{ t('legal.sub.link') }}</dt><dd><a [href]="h" target="_blank" rel="noopener noreferrer">{{ h }}</a></dd> }
          </dl>
        </li>
      }
    </ul>
  `,
  styles: `
    ul { list-style: none; margin: 0; padding: 0; display: grid; } li { display: grid; gap: var(--sp-2); padding-block: var(--sp-4); } li:first-child { padding-top: 0; } li:last-child { padding-bottom: 0; }
    li + li { border-top: 1px solid var(--border); }
    dl { display: grid; grid-template-columns: 9rem minmax(0, 1fr); gap: var(--sp-1) var(--sp-4); margin: 0; font-size: var(--fs-13); line-height: 1.5; } dt { color: var(--text-2); } dd { margin: 0; max-width: 80ch; overflow-wrap: anywhere; }
    @media (max-width: 560px) { dl { grid-template-columns: minmax(0, 1fr); } dd + dt { margin-top: var(--sp-2); } }
    @media print { li { break-inside: avoid; } }
  `,
})
export class SubprocessorList {
  readonly items = input.required<Subprocessor[]>();
  readonly lang = input.required<Lang>();
  protected readonly t = inject(I18n).t;
  /** Only an absolute https address becomes a link. */
  protected href(s: Subprocessor): string | null { const l = s.link ? safeLink(s.link) : null; return l && !l.internal ? l.href : null; }
}
