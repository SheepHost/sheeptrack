import { ChangeDetectionStrategy, Component, computed, inject, input, model } from '@angular/core';
import { Plus, Trash2 } from 'lucide-angular';
import { CohortLite } from '../../core/api-product';
import { I18n } from '../../core/i18n';
import { Button, Icon, Input, Select } from '../../ui';
import { COHORT_PROP, CondForm, GroupForm, NO_VALUE, OPERATORS } from './flag.model';
import { patchAt, removeAt } from '../../core/list';

/** Condition groups: conditions inside a group are AND-ed, groups are OR-ed (first matching group decides, protocol/flags.ts). */
@Component({
  selector: 'st-flag-rules',
  imports: [Button, Icon, Input, Select],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @for (g of groups(); track $index; let gi = $index) {
      @if (gi > 0) { <div class="or" aria-hidden="true">{{ t('flags.or') }}</div> }
      <fieldset class="card group">
        <legend>{{ t('flags.group', { n: gi + 1 }) }}</legend>
        @for (c of g.conditions; track $index; let ci = $index) {
          @if (ci > 0) { <span class="and mono small muted" aria-hidden="true">{{ t('flags.and') }}</span> }
          <div class="cond" role="group" [attr.aria-label]="t('flags.condition', { n: ci + 1 })">
            @if (c.property === cohort) {
              <span class="chip mono">{{ t('flags.cohort') }}</span>
            } @else {
              <st-input class="prop" [label]="t('flags.property')" placeholder="country, app_version, $platform" [value]="c.property" (valueChange)="cond(gi, ci, { property: $event })" />
            }
            <st-select class="op" [label]="t('flags.operator')" [options]="ops(c)" [value]="c.operator" (valueChange)="cond(gi, ci, { operator: $event })" />
            @if (!noValue(c)) {
              @if (c.property === cohort) {
                <st-select class="val" [label]="t('flags.cohort')" [options]="cohortOptions()" [value]="c.value" (valueChange)="cond(gi, ci, { value: $event })" />
              } @else {
                <st-input class="val" [label]="t('flags.value')" [placeholder]="c.operator === 'in' || c.operator === 'nin' ? t('flags.listHint') : ''" [value]="c.value" (valueChange)="cond(gi, ci, { value: $event })" />
              }
            }
            <button st-button variant="ghost" size="sm" type="button" [attr.aria-label]="t('flags.removeCondition')" (click)="removeCond(gi, ci)"><st-icon [icon]="trash" [size]="16" /></button>
          </div>
          @if (err('groups.' + gi + '.conditions.' + ci); as e) { <p class="err small" role="alert">{{ e }}</p> }
        }
        <div class="row">
          <button st-button size="sm" type="button" (click)="addCond(gi, false)"><st-icon [icon]="plus" [size]="16" /> {{ t('flags.addCondition') }}</button>
          <button st-button size="sm" type="button" (click)="addCond(gi, true)">{{ t('flags.addCohort') }}</button>
        </div>
        <div class="row">
          <st-input class="roll" [label]="t('flags.groupRollout')" inputmode="decimal" [placeholder]="t('flags.inherit')" [value]="g.rollout" [error]="err('groups.' + gi + '.rollout')" (valueChange)="patch(gi, { rollout: $event })" />
          @if (variantOptions().length > 1) { <st-select class="roll" [label]="t('flags.forceVariant')" [options]="variantOptions()" [value]="g.variant" (valueChange)="patch(gi, { variant: $event })" /> }
          <button st-button variant="ghost" size="sm" type="button" (click)="removeGroup(gi)"><st-icon [icon]="trash" [size]="16" /> {{ t('flags.removeGroup') }}</button>
        </div>
      </fieldset>
    }
    <button st-button type="button" (click)="addGroup()"><st-icon [icon]="plus" [size]="16" /> {{ t('flags.addGroup') }}</button>
  `,
  styles: `
    :host { display: grid; gap: var(--sp-3); justify-items: start; }
    .group { display: grid; gap: var(--sp-3); width: 100%; margin: 0; min-width: 0; }
    legend { font-weight: 600; padding: 0 var(--sp-2); }
    .cond { display: flex; gap: var(--sp-2); align-items: end; flex-wrap: wrap; }
    .prop { flex: 1 1 140px; } .op { flex: 0 1 160px; } .val { flex: 2 1 180px; } .roll { flex: 0 1 200px; }
    /* Narrow: every field takes the full width, only the remove button shares the value row */
    :host { container-type: inline-size; }
    @container (max-width: 460px) {
      .prop, .op, .roll { flex: 1 1 100%; }
      .val { flex: 1 1 0; min-width: 0; }
    }
    .chip { align-self: center; padding: 2px var(--sp-2); border-radius: 6px; background: var(--primary-tint); color: var(--primary-text); }
    .and, .or { color: var(--text-2); font: 500 var(--fs-12)/1 var(--font-mono); letter-spacing: .08em; } .or { padding-left: var(--sp-3); }
    .err { color: var(--danger-text); animation: st-fade-in var(--dur-fast) var(--ease); }
  `,
})
export class FlagRules {
  readonly groups = model.required<GroupForm[]>();
  readonly variants = input<{ key: string }[]>([]);
  readonly cohorts = input<CohortLite[]>([]);
  readonly errors = input<Record<string, string>>({});
  protected readonly t = inject(I18n).t;
  protected readonly cohort = COHORT_PROP;
  protected readonly plus = Plus;
  protected readonly trash = Trash2;
  protected readonly variantOptions = computed(() => [{ value: '', label: this.t('flags.inherit') }, ...this.variants().filter((v) => v.key).map((v) => ({ value: v.key, label: v.key }))]);
  protected readonly cohortOptions = computed(() => [{ value: '', label: '-' }, ...this.cohorts().map((c) => ({ value: c.id, label: c.name }))]);

  protected ops(c: CondForm) {
    const all = c.property === COHORT_PROP ? ['in', 'nin'] : OPERATORS;
    return all.map((o) => ({ value: o, label: this.t('flags.op.' + o) }));
  }
  protected noValue(c: CondForm) { return NO_VALUE.has(c.operator); }
  protected err(path: string): string {
    const e = this.errors()[path];
    if (!e) return '';
    const k = this.t('flags.err.' + e);
    return k === 'flags.err.' + e ? e : k;
  }

  protected patch(gi: number, p: Partial<GroupForm>) { this.groups.update((gs) => gs.map((g, i) => (i === gi ? { ...g, ...p } : g))); }
  protected cond(gi: number, ci: number, p: Partial<CondForm>) {
    this.groups.update((gs) => gs.map((g, i) => (i !== gi ? g : { ...g, conditions: patchAt(g.conditions, ci, p) })));
  }
  protected addCond(gi: number, cohort: boolean) {
    this.patch(gi, { conditions: [...this.groups()[gi].conditions, { property: cohort ? COHORT_PROP : '', operator: cohort ? 'in' : 'eq', value: '' }] });
  }
  protected removeCond(gi: number, ci: number) { this.patch(gi, { conditions: removeAt(this.groups()[gi].conditions, ci) }); }
  protected addGroup() { this.groups.update((gs) => [...gs, { conditions: [{ property: '', operator: 'eq', value: '' }], rollout: '', variant: '' }]); }
  protected removeGroup(gi: number) { this.groups.update((gs) => gs.filter((_, i) => i !== gi)); }
}
