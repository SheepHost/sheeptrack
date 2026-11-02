import { ChangeDetectionStrategy, Component, computed, inject, model } from '@angular/core';
import { I18n } from '../../core/i18n';
import { Button, IconButton, SegmentedControl, Select } from '../../ui';
import { EventInput, FORM_CSS, PropFilters } from '../analytics-shared/parts';
import { CountOp, EventRuleDraft, RulesDraft } from './cohorts.logic';

/** Dynamic cohort rule editor: person properties plus behaviour ("did X at least N times in the last D days"). */
@Component({
  selector: 'st-cohort-rules',
  imports: [Button, IconButton, SegmentedControl, Select, EventInput, PropFilters],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="field"><span>{{ t('cohorts.match') }}</span><st-segmented [options]="matches()" [value]="value().match" [label]="t('cohorts.match')" (valueChange)="patch({ match: $any($event) })" /></div>
    <fieldset><legend>{{ t('cohorts.personRules') }}</legend><st-prop-filters [value]="value().person" (valueChange)="patch({ person: $event })" /></fieldset>
    <fieldset><legend>{{ t('cohorts.eventRules') }}</legend>
      @for (e of value().events; track $index; let i = $index) {
        <div class="erow">
          <st-event-input [label]="t('insights.event')" [hideLabel]="true" [placeholder]="t('funnels.eventPlaceholder')" [value]="e.event" (valueChange)="patchEvent(i, { event: $event })" />
          <st-select [options]="ops()" [value]="e.countOp" [label]="t('cohorts.times')" [hideLabel]="true" (valueChange)="patchEvent(i, { countOp: $any($event) })" />
          <input class="f num n" type="number" min="1" [value]="e.count" [attr.aria-label]="t('cohorts.times')" (input)="patchEvent(i, { count: +$any($event.target).value || 1 })" />
          <span class="muted small">{{ t('cohorts.timesIn') }}</span>
          <input class="f num n" type="number" min="1" max="400" [value]="e.days" [attr.aria-label]="t('cohorts.days')" (input)="patchEvent(i, { days: +$any($event.target).value || 1 })" />
          <span class="muted small">{{ t('cohorts.days') }}</span>
          <st-icon-button icon="remove" [label]="t('ana.remove')" (pressed)="removeEvent(i)" />
        </div>
      }
      <button st-button variant="ghost" size="sm" type="button" (click)="addEvent()">{{ t('cohorts.addEvent') }}</button>
    </fieldset>
  `,
  styles: [`:host { display: grid; gap: var(--sp-4); } fieldset { border: 1px solid var(--border); border-radius: var(--r-control); padding: var(--sp-3); display: grid; gap: var(--sp-2); justify-items: start; margin: 0; }
    legend { font-size: var(--fs-13); font-weight: 560; padding-inline: var(--sp-1); } .erow { display: flex; gap: var(--sp-2); align-items: center; flex-wrap: wrap; width: 100%; }
    .erow st-select { width: 90px; } .erow .n { width: 84px; text-align: center; } ${FORM_CSS}`],
})
export class CohortRules {
  readonly value = model.required<RulesDraft>();
  protected readonly t = inject(I18n).t;
  protected readonly matches = computed(() => [{ value: 'all', label: this.t('cohorts.matchAll') }, { value: 'any', label: this.t('cohorts.matchAny') }]);
  protected readonly ops = computed(() => (['gte', 'gt', 'eq', 'lte', 'lt'] as CountOp[]).map((o) => ({ value: o, label: this.t('ana.op.' + (o === 'eq' ? 'eq' : o)) })));
  protected patch(p: Partial<RulesDraft>) { this.value.update((v) => ({ ...v, ...p })); }
  protected patchEvent(i: number, p: Partial<EventRuleDraft>) { this.value.update((v) => ({ ...v, events: v.events.map((e, j) => (j === i ? { ...e, ...p } : e)) })); }
  protected addEvent() { this.value.update((v) => ({ ...v, events: [...v.events, { event: '', countOp: 'gte', count: 1, days: 30 }] })); }
  protected removeEvent(i: number) { this.value.update((v) => ({ ...v, events: v.events.filter((_, j) => j !== i) })); }
}
