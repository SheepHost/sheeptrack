import { ChangeDetectionStrategy, Component, inject, input, resource } from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { I18n } from '../../core/i18n';
import { Button, EmptyState, Skeleton } from '../../ui';
import { Markdown } from '../help/markdown-view';
import { countryName, httpStatus, valueOf } from '../observe/format';
import { LoadError } from '../observe/load-error';
import { LegalFrame } from './legal-frame';
import { LegalApi } from './legal.api';
import { contractBody, dayText, utcText } from './legal.logic';

/** Signed copy of one acceptance, to print or save as a PDF: who accepted, for whom and when, then the exact text that was accepted. */
@Component({
  selector: 'st-signed-page',
  imports: [Button, EmptyState, LegalFrame, LoadError, Markdown, RouterLink, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <st-legal-frame>
      <div bar class="row tight">
        <a st-button routerLink="/organization" [queryParams]="{ org: orgId(), tab: 'privacy' }">{{ t('legal.back') }}</a>
        @if (valueOf(copy)) {
          <a st-button [href]="api.textUrl(orgId(), acceptanceId())" download>{{ t('org.privacy.text') }}</a>
          <button st-button variant="primary" type="button" (click)="print()">{{ t('legal.printPdf') }}</button>
        }
      </div>
      @if (gone()) { <st-empty-state [title]="t('legal.signed.none')" [description]="t('legal.signed.noneHint')" /> }
      @else if (copy.error()) { <st-load-error (retry)="copy.reload()" /> }
      @else {
        <st-skeleton [loading]="!copy.hasValue()" [lines]="12">
          @if (valueOf(copy); as a) {
            <section class="stack sheet" aria-labelledby="signed-title" data-test="signed-copy">
              <h1 id="signed-title">{{ t('legal.signed') }}</h1>
              <p>{{ t('legal.signed.intro') }}</p>
              <dl>
                <dt>{{ t('org.privacy.legalName') }}</dt><dd>{{ a.legalName }}</dd>
                <dt>{{ t('org.privacy.address') }}</dt><dd class="pre">{{ a.address }}</dd>
                <dt>{{ t('org.privacy.country') }}</dt><dd>{{ country(a.country) }}</dd>
                @if (a.registrationNumber) { <dt>{{ t('org.privacy.registrationShort') }}</dt><dd>{{ a.registrationNumber }}</dd> }
                <dt>{{ t('org.privacy.signatoryShort') }}</dt><dd>{{ a.signatoryName }}, {{ a.signatoryTitle }}</dd>
                <dt>{{ t('legal.signed.organization') }}</dt><dd>{{ a.organizationName }}</dd>
                <dt>{{ t('legal.signed.account') }}</dt><dd>{{ a.userName ? a.userName + ' (' + a.userEmail + ')' : a.userEmail }}, {{ t('role.' + a.userRole) }}</dd>
                <dt>{{ t('legal.signed.at') }}</dt><dd>{{ at(a.acceptedAt) }}</dd>
                <dt>{{ t('legal.signed.version') }}</dt><dd>{{ t('legal.versionOf', { version: a.version, date: day(a.documentDate) }) }}</dd>
                <dt>{{ t('legal.signed.hash') }}</dt><dd class="mono">{{ a.textSha256 }}</dd>
              </dl>
            </section>
            <article [attr.lang]="a.language"><st-md [source]="body(a.text)" [nested]="true" /></article>
          }
        </st-skeleton>
      }
    </st-legal-frame>
  `,
  styles: `
    p { margin: 0; max-width: 72ch; } article { line-height: 1.6; margin-top: var(--sp-6); padding-top: var(--sp-6); border-top: 1px solid var(--border); }
    dl { display: grid; grid-template-columns: 14rem minmax(0, 1fr); gap: var(--sp-2) var(--sp-4); margin: 0; } dt { color: var(--text-2); } dd { margin: 0; overflow-wrap: anywhere; } .pre { white-space: pre-line; } .mono { font-family: var(--font-mono); font-size: var(--fs-13); }
    @media (max-width: 560px) { dl { grid-template-columns: minmax(0, 1fr); gap: 0; } dd { margin-bottom: var(--sp-2); } }
    @media print { article { break-before: page; margin: 0; padding: 0; border: 0; } }
  `,
})
export class SignedPage {
  protected readonly api = inject(LegalApi);
  private readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly valueOf = valueOf;
  protected readonly body = contractBody;
  /** Route params. */
  readonly orgId = input.required<string>();
  readonly acceptanceId = input.required<string>();
  protected readonly copy = resource({ params: () => ({ org: this.orgId(), id: this.acceptanceId() }), loader: ({ params }) => firstValueFrom(this.api.acceptance(params.org, params.id)) });
  /** Not this person's organization, not an administrator any more, or a mistyped link. */
  protected gone(): boolean { return [400, 403, 404].includes(httpStatus(this.copy.error()) ?? 0); }
  protected at(iso: string): string { return utcText(this.i18n.lang(), iso); }
  protected day(d: string): string { return dayText(this.i18n.lang(), d); }
  protected country(code: string): string { return countryName(code, this.i18n.lang()); }
  protected print(): void { window.print(); }
}
