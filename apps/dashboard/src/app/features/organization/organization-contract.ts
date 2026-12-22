import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { Lang } from '../../core/settings';
import { Workspace } from '../../core/workspace';
import { Badge, Button, Input, SegmentedControl, Skeleton } from '../../ui';
import { Select } from '../../ui/select';
import { Markdown } from '../help/markdown-view';
import { ContractStatusStore } from '../legal/contract-status';
import { Acceptance, LegalApi, OrgContract, Subprocessor } from '../legal/legal.api';
import { acceptErrorKey, contractBody, dayText } from '../legal/legal.logic';
import { SubprocessorList } from '../legal/subprocessor-list';
import { LoadError } from '../observe/load-error';
import { countryOptions } from '../sessions/sessions.logic';

type Shown = Extract<OrgContract, { available: true }>;

/**
 * Organization > Contracts and privacy: read the data processing agreement and the sub-processors, accept it for the company (owners),
 * and find every version already accepted. Shows nothing when the instance offers no contract.
 */
@Component({
  selector: 'st-organization-contract',
  imports: [Badge, Button, Input, LoadError, Markdown, RouterLink, SegmentedControl, Select, Skeleton, SubprocessorList],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (failed() && !contract()) {
      <st-load-error (retry)="load()" />
    } @else if (loading() && !contract()) {
      <section class="card"><st-skeleton [loading]="true" [lines]="5" /></section>
    } @else if (contract(); as c) {
      <section class="card stack" aria-labelledby="dpa-title">
        <div class="row head">
          <h2 id="dpa-title">{{ t('legal.dpa') }}</h2>
          @if (c.problem === 'draft') { <st-badge tone="warning">{{ t('legal.draft') }}</st-badge> }
          @else if (c.upToDate) { <st-badge tone="success">{{ t('org.privacy.accepted') }}</st-badge> }
          @else if (!c.problem) { <st-badge tone="warning">{{ t('org.privacy.toAccept') }}</st-badge> }
        </div>
        <p class="muted small">{{ t('org.privacy.intro') }}</p>
        <div #state role="status" class="stack" tabindex="-1" data-test="dpa-state">
          @if (done(); as d) { <p class="ok">{{ d.mailedTo ? t('org.privacy.done.mailed', { email: d.mailedTo }) : t('org.privacy.done') }}</p> }
          @if (c.problem === 'draft') { <p>{{ t('org.privacy.draft') }}</p> }
          @else if (c.problem) { <p>{{ t('org.privacy.unpublished') }}</p> }
          @else if (!c.upToDate && last()) { <p>{{ t('org.privacy.renew', { version: version(), old: last()!.version }) }}</p> }
          @else if (!last()) { <p>{{ t('org.privacy.first', { version: version() }) }}</p> }
          @if (last(); as l) { <p class="muted small">{{ t(c.upToDate ? 'org.privacy.current' : 'org.privacy.bound', { version: l.version, date: i18n.date(l.acceptedAt), name: l.signatoryName }) }}</p> }
        </div>
        @if (done() && noProject()) { <div class="row"><a st-button variant="primary" routerLink="/projects" [queryParams]="filters.params()">{{ t('org.privacy.createProject') }}</a></div> }

        @if (doc(); as d) {
          <div class="row bar">
            <st-segmented [label]="t('legal.language')" [options]="languages" [value]="lang()" (valueChange)="choose($event)" />
            <span class="muted small">{{ t('legal.versionOf', { version: d.version, date: day(d.date) }) }}</span>
            <a class="small" [href]="'/legal/dpa?lang=' + lang()" target="_blank" rel="noopener">{{ t('legal.open') }}<span class="sr-only"> {{ t('help.newTab') }}</span></a>
          </div>
          <div class="reader" tabindex="0" role="region" [attr.aria-label]="t('legal.dpa')" [attr.lang]="lang()"><st-md [source]="body(d.text)" [nested]="true" /></div>
        }

        @if (canAccept()) {
          @if (!owner()) { <p class="muted" data-test="dpa-ask-owner">{{ t('org.privacy.ownerOnly') }}</p> }
          @else {
            <form class="stack" (submit)="accept($event)" novalidate aria-labelledby="dpa-form">
              <h3 id="dpa-form">{{ t('org.privacy.form') }}</h3>
              <div class="grid-2">
                <st-input [label]="t('org.privacy.legalName')" [required]="true" autocomplete="organization" [maxlength]="200" [(value)]="legalName" [error]="missing(legalName())" />
                <st-input [label]="t('org.privacy.registration')" [maxlength]="100" [(value)]="registration" />
              </div>
              <div class="grid-2">
                <label class="field"><span>{{ t('org.privacy.address') }}</span>
                  <textarea class="f" rows="3" maxlength="500" required autocomplete="street-address" [value]="address()" (input)="address.set($any($event.target).value)" [attr.aria-invalid]="missing(address()) ? true : null" [attr.aria-describedby]="missing(address()) ? 'dpa-address-err' : null"></textarea>
                  @if (missing(address()); as e) { <span class="err small" id="dpa-address-err" role="alert">{{ e }}</span> }</label>
                <div class="stack"><st-select [label]="t('org.privacy.country')" [options]="countries()" [(value)]="country" />
                  @if (missing(country()); as e) { <p class="err small" role="alert">{{ e }}</p> }</div>
              </div>
              <div class="grid-2">
                <st-input [label]="t('org.privacy.signatory')" [required]="true" autocomplete="name" [maxlength]="200" [(value)]="signatory" [error]="missing(signatory())" />
                <st-input [label]="t('org.privacy.position')" [required]="true" autocomplete="organization-title" [maxlength]="200" [(value)]="position" [error]="missing(position())" />
              </div>
              <label class="chk"><input type="checkbox" [checked]="authorized()" (change)="authorized.set($any($event.target).checked)" [attr.aria-invalid]="tried() && !authorized() ? true : null" /><span>{{ t('org.privacy.authorized', { version: version() }) }}</span></label>
              @if (tried() && !authorized()) { <p class="err small" role="alert">{{ t('org.privacy.authorizedMissing') }}</p> }
              <p class="muted small">{{ t('org.privacy.recorded') }}</p>
              @if (error(); as key) { <p class="err" role="alert">{{ t(key) }}</p> }
              <div class="row"><button st-button variant="primary" type="submit" [loading]="busy()">{{ t('org.privacy.accept') }}</button></div>
            </form>
          }
        } @else if (error(); as key) { <p class="err" role="alert">{{ t(key) }}</p> }
      </section>

      @if (c.acceptances.length) {
        <section class="card stack" aria-labelledby="dpa-history">
          <h2 id="dpa-history">{{ t('org.privacy.history') }}</h2>
          <ul class="list">
            @for (a of c.acceptances; track a.id) {
              <li class="row">
                <span class="grow"><strong>{{ t('legal.version', { version: a.version }) }}</strong><span class="muted small">{{ t('org.privacy.by', { date: i18n.date(a.acceptedAt), name: a.signatoryName, company: a.legalName }) }}</span></span>
                <a st-button size="sm" [routerLink]="['/legal/signed', orgId(), a.id]" [attr.aria-label]="t('org.privacy.signedOf', { version: a.version, date: i18n.date(a.acceptedAt) })">{{ t('org.privacy.signed') }}</a>
                <a st-button size="sm" [href]="api.textUrl(orgId(), a.id)" download [attr.aria-label]="t('org.privacy.textOf', { version: a.version, date: i18n.date(a.acceptedAt) })">{{ t('org.privacy.text') }}</a>
              </li>
            }
          </ul>
        </section>
      }

      @if (subprocessors(); as list) {
        <section class="card stack" aria-labelledby="dpa-sub">
          <h2 id="dpa-sub">{{ t('legal.sub') }}</h2>
          <p class="muted small">{{ t('legal.sub.intro') }}</p>
          <st-subprocessor-list [items]="list" [lang]="i18n.lang()" />
        </section>
      }
    }
  `,
  styles: `
    :host { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--sp-4); } :host:empty { display: none; }
    p { max-width: 72ch; } .head { gap: var(--sp-2); } .err { color: var(--danger-text); } .ok { color: var(--success-text, var(--text)); font-weight: 560; }
    .bar { gap: var(--sp-2) var(--sp-4); }
    .reader { max-height: min(28rem, 60dvh); overflow-y: auto; padding: var(--sp-4) var(--sp-5); background: var(--bg); border: 1px solid var(--border); border-radius: var(--r-control); overscroll-behavior: contain; }
    textarea[aria-invalid] { border-color: var(--danger); } .field > .err { font-weight: 400; } [tabindex='-1']:focus { outline: none; }
    .chk { align-items: start; } .chk input { margin-top: 3px; flex: none; } .chk span { max-width: 72ch; }
    .list { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--sp-3); } .grow { display: grid; flex: 1 1 18rem; min-width: 0; overflow-wrap: anywhere; }
    @media (max-width: 480px) { .reader { padding: var(--sp-3); } }
  `,
})
export class OrganizationContract {
  readonly orgId = input.required<string>();
  /** The contract itself says that an owner accepts it: an admin reads. */
  readonly owner = input(false);
  protected readonly api = inject(LegalApi);
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly filters = inject(GlobalFilters);
  private readonly ws = inject(Workspace);
  private readonly status = inject(ContractStatusStore);
  protected readonly languages = [{ value: 'fr', label: 'Français' }, { value: 'en', label: 'English' }];

  private readonly state = viewChild<ElementRef<HTMLElement>>('state');
  /** null once loaded: this instance offers no contract. */
  protected readonly contract = signal<Shown | null>(null);
  protected readonly subprocessors = signal<Subprocessor[] | null>(null);
  protected readonly loading = signal(true);
  protected readonly failed = signal(false);
  /** Language of the contract being read, and of the one that will be accepted. Follows the interface until it is chosen here. */
  private readonly chosen = signal<Lang | null>(null);
  protected readonly lang = computed<Lang>(() => this.chosen() ?? this.i18n.lang());
  protected readonly doc = computed(() => this.contract()?.documents[this.lang()] ?? null);
  protected readonly last = computed<Acceptance | null>(() => this.contract()?.acceptances[0] ?? null);
  protected readonly version = computed(() => this.doc()?.version ?? '');
  protected readonly canAccept = computed(() => { const c = this.contract(); return !!c && !c.problem && !c.upToDate; });
  protected readonly noProject = computed(() => !this.ws.projects().some((p) => p.organizationId === this.orgId()));

  protected readonly legalName = signal('');
  protected readonly address = signal('');
  protected readonly registration = signal('');
  protected readonly country = signal('');
  protected readonly signatory = signal('');
  protected readonly position = signal('');
  protected readonly authorized = signal(false);
  protected readonly tried = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly done = signal<{ mailedTo: string | null } | null>(null);
  protected readonly countries = computed(() => [{ value: '', label: this.t('org.privacy.countryPick') }, ...countryOptions(this.i18n.lang())]);

  constructor() {
    effect(() => {
      this.orgId();
      untracked(() => {
        this.contract.set(null); this.done.set(null); this.error.set(''); this.tried.set(false); this.authorized.set(false); this.chosen.set(null);
        this.fill(null); void this.load();
      });
    });
  }

  protected readonly body = contractBody;
  protected day(d: string): string { return dayText(this.i18n.lang(), d); }
  protected choose(v: string): void { this.chosen.set(v as Lang); this.authorized.set(false); } // the box is about the text on screen
  protected missing(v: string): string { return this.tried() && !v.trim() ? this.t('org.privacy.missing') : ''; }

  private fill(a: Acceptance | null): void {
    this.legalName.set(a?.legalName ?? ''); this.address.set(a?.address ?? ''); this.registration.set(a?.registrationNumber ?? '');
    this.country.set(a?.country ?? ''); this.signatory.set(a?.signatoryName ?? ''); this.position.set(a?.signatoryTitle ?? '');
  }

  protected async load(keepForm = false): Promise<void> {
    const id = this.orgId();
    this.loading.set(true); this.failed.set(false);
    try {
      const c = await firstValueFrom(this.api.contract(id));
      if (id !== this.orgId()) return;
      this.contract.set(c.available ? c : null);
      if (!c.available) return;
      if (!keepForm) this.fill(c.acceptances[0] ?? null); // a new version: the company is already known
      // The list is public and secondary: without it the contract stays usable.
      const s = await firstValueFrom(this.api.subprocessors()).catch(() => null);
      if (id === this.orgId()) this.subprocessors.set(s?.items ?? null);
    } catch { if (id === this.orgId()) this.failed.set(true); } finally { if (id === this.orgId()) this.loading.set(false); }
  }

  protected async accept(e: Event): Promise<void> {
    e.preventDefault();
    const id = this.orgId(), doc = this.doc();
    if (this.busy() || !doc) return;
    this.tried.set(true); this.error.set('');
    if (![this.legalName(), this.address(), this.country(), this.signatory(), this.position()].every((v) => v.trim()) || !this.authorized()) return;
    this.busy.set(true);
    try {
      const r = await firstValueFrom(this.api.accept(id, {
        language: doc.language, sha256: doc.sha256, previousId: this.last()?.id ?? null, legalName: this.legalName().trim(), address: this.address().trim(),
        ...(this.registration().trim() ? { registrationNumber: this.registration().trim() } : {}), country: this.country(),
        signatoryName: this.signatory().trim(), signatoryTitle: this.position().trim(), authorized: true,
      }));
      if (id !== this.orgId()) return;
      this.done.set({ mailedTo: r.mailedTo }); this.tried.set(false); this.authorized.set(false);
      await Promise.all([this.load(), this.status.load(id)]);
      this.state()?.nativeElement.focus(); // the form is gone: bring the reader back to the result, at the top
    } catch (err) {
      if (id !== this.orgId()) return;
      const key = acceptErrorKey(err);
      this.error.set(key);
      // What is on screen is out of date: show the current text (or the acceptance somebody else just made), and ask again for the agreement.
      if (['org.privacy.err.changed', 'org.privacy.err.already', 'org.privacy.err.unpublished'].includes(key)) { this.authorized.set(false); this.tried.set(false); await Promise.all([this.load(true), this.status.load(id)]); }
    } finally { this.busy.set(false); }
  }
}
