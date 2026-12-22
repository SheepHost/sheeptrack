import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { FlagRow, FlagsApi } from '../../core/api-product';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { Button, Select } from '../../ui';
import { errorMessage } from '../analytics-shared/analysis';
import { copyKey, experimentCopy, isMultivariate } from './exp.model';

export interface CopiedFlag { flag: FlagRow; from: string }

/** Why an on/off flag is not offered for an experiment, and the one-click two-version copy that can be. */
@Component({
  selector: 'st-exp-flag-copy',
  imports: [Button, Select],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <details [open]="!hasChoice()">
      <summary>{{ t('exp.copy.title') }}</summary>
      <div class="stack body">
        <p class="small">{{ t('exp.copy.why') }}</p>
        <st-select [label]="t('exp.copy.source')" [options]="options()" [value]="sourceId()" (valueChange)="pickSource($event)" />
        @if (source(); as f) {
          @if (existing(); as c) {
            <p class="small">{{ t('exp.copy.exists', { key: c.key }) }}</p>
            <div><button st-button type="button" (click)="done(c, f)">{{ t('exp.copy.use') }}</button></div>
          } @else {
            @if (plan(); as b) {
              <p class="small">{{ t('exp.copy.plan', { key: b.key, control: b.variants![0].weight, share: b.variants![1].weight }) }}</p>
            }
            <div><button st-button type="button" [loading]="saving()" [disabled]="!!blocked()" (click)="create()">{{ t('exp.copy.create') }}</button></div>
            @if (blocked(); as why) { <p class="small muted">{{ t(why) }}</p> }
          }
        }
        @if (error(); as e) { <p class="err small" role="alert">{{ e }}</p> }
      </div>
    </details>
  `,
  styles: `
    summary { cursor: pointer; font-size: var(--fs-13); font-weight: 500; min-height: var(--hit); display: flex; align-items: center; color: var(--primary-text); }
    .body { gap: var(--sp-3); padding-top: var(--sp-2); }
    p { margin: 0; overflow-wrap: anywhere; }
    .err { color: var(--danger-text); }
  `,
})
export class ExpFlagCopy {
  readonly project = input.required<string>();
  /** Every flag of the project. */
  readonly flags = input.required<FlagRow[]>();
  readonly created = output<CopiedFlag>();
  private readonly api = inject(FlagsApi);
  private readonly ws = inject(Workspace);
  protected readonly t = inject(I18n).t;
  protected readonly sourceId = signal('');
  protected readonly saving = signal(false);
  protected readonly error = signal('');
  protected readonly hasChoice = computed(() => this.flags().some((f) => isMultivariate(f.variants)));
  private readonly single = computed(() => this.flags().filter((f) => !isMultivariate(f.variants)));
  protected readonly options = computed(() => [{ value: '', label: '-' }, ...this.single().map((f) => ({ value: f.id, label: `${f.key} (${f.environment})` }))]);
  protected readonly source = computed(() => this.single().find((f) => f.id === this.sourceId()) ?? null);
  private readonly siblings = computed(() => this.flags().filter((f) => f.environment === this.source()?.environment));
  protected readonly existing = computed(() => {
    const f = this.source();
    return f ? this.siblings().find((c) => c.key === copyKey(f.key) && isMultivariate(c.variants)) ?? null : null;
  });
  protected readonly plan = computed(() => { const f = this.source(); return f ? experimentCopy(f, this.siblings().map((s) => s.key)) : null; });
  /** Same rules as the server: flags need the capability, production ones an administrator. */
  protected readonly blocked = computed(() => {
    if (!this.ws.can('manage_flags')) return 'exp.copy.noRight';
    return this.source()?.environment === 'prod' && !this.ws.isAdmin() ? 'exp.copy.adminOnly' : '';
  });

  protected pickSource(id: string): void { this.sourceId.set(id); this.error.set(''); }
  protected done(flag: FlagRow, from: FlagRow): void { this.sourceId.set(''); this.created.emit({ flag, from: from.key }); }

  protected async create(): Promise<void> {
    const from = this.source(), body = this.plan();
    if (!from || !body || this.saving() || this.blocked()) return; // a double click would create two
    this.saving.set(true); this.error.set('');
    try {
      const description = this.t('exp.copy.description', { from: from.key, key: body.key, variant: body.variants![1].key });
      this.done(await firstValueFrom(this.api.create(this.project(), { ...body, description })), from);
    } catch (e) {
      this.error.set(errorMessage(e, this.t('exp.copy.failed')));
    } finally { this.saving.set(false); }
  }
}
