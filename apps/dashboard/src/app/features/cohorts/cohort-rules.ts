import { ChangeDetectionStrategy, Component, computed, inject, model } from '@angular/core';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { roleNotice } from '../analytics-shared/personal-data';
import { Button, IconButton, SegmentedControl, Select } from '../../ui';
import { EventInput, PropFilters } from '../analytics-shared/parts';
import { CountOp, EventRuleDraft, RulesDraft, whole } from './cohorts.logic';
import { patchAt, removeAt } from '../../core/list';

/** Dynamic cohort rule editor: person properties plus behaviour ("did X at least N times in the last D days"). */
@Component({
  selector: 'st-cohort-rules',
  imports: [Button, IconButton, SegmentedControl, Select, EventInput, PropFilters],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="field"><span>{{ t('cohorts.match') }}</span><st-segmented [options]="matches()" [value]="value().match" [label]="t('cohorts.match')" (valueChange)="patch({ match: $any($event) })" /></div>
    <fieldset><legend>{{ t('cohorts.personRules') }}</legend>
      <!-- Rules on property values read personal data: a custom role without view_personal_data cannot write them (the server refuses). -->
      @if (personal()) { <st-prop-filters [value]="value().person" (valueChange)="patch({ person: $event })" /> }
      @else { <p class="muted small" role="status" data-test="person-rules-denied">{{ personalDenied() }}</p> }
    </fieldset>
    <fieldset><legend>{{ t('cohorts.eventRules') }}</legend>
      @for (e of value().events; track $index; let i = $index) {
        <!-- Two groups: what (the event and its remove button, never apart) and how often (operator, count, days), which wraps on its own. -->
        <div class="erow">
          <div class="what">
            <st-event-input [label]="t('insights.event')" [hideLabel]="true" [placeholder]="t('funnels.eventPlaceholder')" [value]="e.event" (valueChange)="patchEvent(i, { event: $event })" />
            <st-icon-button icon="remove" [label]="t('ana.remove')" (pressed)="removeEvent(i)" />
          </div>
          <div class="count">
            <st-select [options]="ops()" [value]="e.countOp" [label]="t('cohorts.times')" [hideLabel]="true" (valueChange)="patchEvent(i, { countOp: $any($event) })" />
            <input class="f num n" type="number" min="1" [value]="e.count" [attr.aria-label]="t('cohorts.times')" (input)="patchEvent(i, { count: whole(+$any($event.target).value, 1000000) })" (change)="$any($event.target).value = e.count" />
            <span class="muted small">{{ t('cohorts.timesIn') }}</span>
            <input class="f num n" type="number" min="1" max="400" [value]="e.days" [attr.aria-label]="t('cohorts.days')" (input)="patchEvent(i, { days: whole(+$any($event.target).value, 400) })" (change)="$any($event.target).value = e.days" />
            <span class="muted small">{{ t('cohorts.days') }}</span>
          </div>
        </div>
        @if (e.properties?.length) { <p class="muted small only" data-test="event-filters">{{ t('cohorts.eventFilters', { filters: personal() ? filtersText(e) : '***' }) }}</p> }
      }
      <button st-button variant="ghost" size="sm" type="button" (click)="addEvent()">{{ t('cohorts.addEvent') }}</button>
    </fieldset>
  `,
  styles: [`:host { display: grid; gap: var(--sp-4); container-type: inline-size; } fieldset { border: 1px solid var(--border); border-radius: var(--r-control); padding: var(--sp-3); display: grid; gap: var(--sp-2); justify-items: start; margin: 0; min-width: 0; }
    legend { font-size: var(--fs-13); font-weight: 560; padding-inline: var(--sp-1); }
    /* Narrow (a phone, the creation sheet): the event and its remove button on line 1, the count on line 2 (it wraps on its own if needed). */
    .erow { display: grid; gap: var(--sp-2); width: 100%; }
    .erow + .erow { padding-top: var(--sp-2); border-top: 1px solid var(--border); }
    .what { display: flex; gap: var(--sp-2); align-items: center; min-width: 0; } .what st-event-input { flex: 1 1 auto; }
    .count { display: flex; gap: var(--sp-2); align-items: center; flex-wrap: wrap; }
    /* Wide: one line, the remove button last. */
    @container (min-width: 680px) {
      .erow { display: flex; align-items: center; } .erow + .erow { padding-top: 0; border-top: 0; }
      .what, .count { display: contents; } .erow st-icon-button { order: 10; margin-left: auto; }
    }
    .only { margin: 0; } .erow st-select { width: 90px; } .erow .n { width: 84px; text-align: center; }`],
})
export class CohortRules {
  readonly value = model.required<RulesDraft>();
  protected readonly t = inject(I18n).t;
  private readonly ws = inject(Workspace);
  protected readonly personal = computed(() => this.ws.can('view_personal_data'));
  protected readonly personalDenied = computed(() => {
    return roleNotice(this.ws, this.t, this.value().person.some((p) => p.key.trim()) ? 'cohorts.personRulesKept' : 'cohorts.personRulesDenied');
  });
  protected readonly matches = computed(() => [{ value: 'all', label: this.t('cohorts.matchAll') }, { value: 'any', label: this.t('cohorts.matchAny') }]);
  protected readonly ops = computed(() => (['gte', 'gt', 'eq', 'lte', 'lt'] as CountOp[]).map((o) => ({ value: o, label: this.t('ana.op.' + (o === 'eq' ? 'eq' : o)) })));
  protected readonly whole = whole;
  protected filtersText(e: EventRuleDraft): string {
    return (e.properties ?? []).map((f) => [f.key, this.t('ana.op.' + f.op), ...(f.value === undefined || f.op === 'set' || f.op === 'not_set' ? [] : [Array.isArray(f.value) ? f.value.join(', ') : String(f.value)])].join(' ')).join(' ; ');
  }
  protected patch(p: Partial<RulesDraft>) { this.value.update((v) => ({ ...v, ...p })); }
  protected patchEvent(i: number, p: Partial<EventRuleDraft>) { this.value.update((v) => ({ ...v, events: patchAt(v.events, i, p) })); }
  protected addEvent() { this.value.update((v) => ({ ...v, events: [...v.events, { event: '', countOp: 'gte', count: 1, days: 30 }] })); }
  protected removeEvent(i: number) { this.value.update((v) => ({ ...v, events: removeAt(v.events, i) })); }
}
