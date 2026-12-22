import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { I18n } from '../../core/i18n';
import { Badge, Button, Input, Skeleton, Toasts, Toggle } from '../../ui';
import { dayText } from '../legal/legal.logic';
import { LoadError } from '../observe/load-error';
import { errorText } from './admin-common';
import { AdminApi, AdminContracts } from './admin.api';

/** Administration > Contracts: offer the data processing agreement or not, announce a date to accept it, and check the published files. */
@Component({
  selector: 'st-admin-contracts',
  imports: [Badge, Button, Input, LoadError, Skeleton, Toggle],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (error() && !data()) {
      <st-load-error [message]="error()" (retry)="load()" />
    } @else if (data(); as d) {
      @if (!d.multiTenant) {
        <section class="card stack" data-test="contracts-single"><h2>{{ t('admin.tab.contracts') }}</h2><p>{{ t('admin.contracts.single') }}</p></section>
      } @else {
        <section class="card stack" aria-labelledby="ct-offer">
          <h2 id="ct-offer">{{ t('admin.contracts.offer') }}</h2>
          <div class="row"><st-toggle [label]="t('admin.contracts.enable')" [checked]="d.dpaEnabled" [intercept]="true" [busy]="saving()" (requested)="save({ dpaEnabled: $event })" /><span>{{ t('admin.contracts.enable') }}</span></div>
          <p class="muted small">{{ t('admin.contracts.enableHint') }}</p>
          <p role="status" data-test="contracts-effect">{{ t(effect(d)) }}</p>
        </section>

        <section class="card stack" aria-labelledby="ct-files">
          <div class="row head"><h2 id="ct-files">{{ t('admin.contracts.files') }}</h2>
            <st-badge [tone]="d.problem ? 'warning' : 'success'" data-test="contracts-files">{{ t('admin.contracts.state.' + (d.problem ?? 'ok')) }}</st-badge></div>
          <p class="muted small">{{ t('admin.contracts.filesHint') }}</p>
          <dl>
            @for (f of files(d); track f.name) { <dt><code>{{ f.name }}</code></dt><dd>{{ f.text }}</dd> }
          </dl>
          @if (d.dpaEnabled) { <p class="small"><a href="/legal/dpa" target="_blank" rel="noopener">{{ t('legal.dpa') }}<span class="sr-only"> {{ t('help.newTab') }}</span></a> · <a href="/legal/subprocessors" target="_blank" rel="noopener">{{ t('legal.sub') }}<span class="sr-only"> {{ t('help.newTab') }}</span></a></p> }
        </section>

        <section class="card stack" aria-labelledby="ct-deadline">
          <h2 id="ct-deadline">{{ t('admin.contracts.deadline') }}</h2>
          <p class="muted small">{{ t('admin.contracts.deadlineHint') }}</p>
          <form class="form-row" (submit)="$event.preventDefault(); save({ deadline: draft() || null })">
            <st-input [label]="t('admin.contracts.deadlineLabel')" type="date" [(value)]="draft" />
            <button st-button variant="primary" type="submit" [loading]="saving()" [disabled]="saving() || !dirty()">{{ t('admin.save') }}</button>
          </form>
          <p class="muted small">{{ d.deadline ? t('admin.contracts.deadlineSet', { date: day(d.deadline) }) : t('admin.contracts.deadlineNone') }}</p>
        </section>
      }
    } @else { <section class="card"><st-skeleton [loading]="true" [lines]="4" /></section> }
  `,
  styles: `
    :host { display: grid; gap: var(--sp-4); align-content: start; } p { margin: 0; max-width: 72ch; } h2 { margin: 0; } .head { gap: var(--sp-2); }
    dl { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: var(--sp-1) var(--sp-4); margin: 0; font-size: var(--fs-13); } dd { margin: 0; overflow-wrap: anywhere; }
    @media (max-width: 480px) { dl { grid-template-columns: minmax(0, 1fr); } dd { margin-bottom: var(--sp-2); } }
  `,
})
export class AdminContractsPage implements OnInit {
  private readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  private readonly api = inject(AdminApi);
  private readonly toasts = inject(Toasts);
  protected readonly data = signal<AdminContracts | null>(null);
  protected readonly error = signal('');
  protected readonly saving = signal(false);
  protected readonly draft = signal('');
  protected readonly dirty = computed(() => this.draft() !== (this.data()?.deadline ?? ''));

  ngOnInit(): void { void this.load(); }

  protected day(d: string): string { return dayText(this.i18n.lang(), d); }
  /** What the organizations see now. */
  protected effect(d: AdminContracts): string { return `admin.contracts.effect.${!d.dpaEnabled ? 'off' : d.problem === 'draft' ? 'draft' : d.problem ? 'broken' : 'on'}`; }
  protected files(d: AdminContracts) {
    const doc = (x: AdminContracts['fr']) => (x ? this.t('legal.versionOf', { version: x.version, date: this.day(x.date) }) : this.t('admin.contracts.unreadable'));
    return [{ name: 'dpa.fr.md', text: doc(d.fr) }, { name: 'dpa.en.md', text: doc(d.en) },
      { name: 'subprocessors.json', text: d.subprocessors === null ? this.t('admin.contracts.unreadable') : this.t('admin.contracts.entries', { n: d.subprocessors }) }];
  }

  protected async load(): Promise<void> {
    try { this.show(await firstValueFrom(this.api.contracts())); } catch (e) { this.error.set(errorText(this.t, e, 'admin.err.load')); }
  }
  private show(d: AdminContracts): void { this.data.set(d); this.draft.set(d.deadline ?? ''); this.error.set(''); }

  protected async save(body: { dpaEnabled?: boolean; deadline?: string | null }): Promise<void> {
    if (this.saving()) return;
    this.saving.set(true);
    try {
      const typed = this.draft(), d = await firstValueFrom(this.api.updateContracts(body));
      this.show(d);
      if (!('deadline' in body)) this.draft.set(typed); // the switch does not discard a date being typed
      this.toasts.show(this.t('admin.contracts.saved'), 'success');
    } catch (e) { this.toasts.show(errorText(this.t, e), 'error'); } finally { this.saving.set(false); }
  }
}
