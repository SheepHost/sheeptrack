import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { Button } from '../../ui';

/** Warning banner of the help pages when some guides could not be loaded, with its retry. */
@Component({
  selector: 'st-help-partial',
  imports: [Button],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="partial" role="alert"><span>{{ message() }}</span><button st-button size="sm" type="button" (click)="retry.emit()">{{ retryLabel() }}</button></div>`,
  styles: `.partial { display: flex; align-items: center; gap: var(--sp-3); flex-wrap: wrap; padding: var(--sp-3) var(--sp-4); border: 1px solid var(--warning); border-radius: var(--r-control); }`,
})
export class HelpPartial {
  readonly message = input.required<string>();
  readonly retryLabel = input.required<string>();
  readonly retry = output<void>();
}
