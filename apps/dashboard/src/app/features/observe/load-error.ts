import { ChangeDetectionStrategy, Component, inject, input, output } from '@angular/core';
import { I18n } from '../../core/i18n';
import { Button } from '../../ui';

/** Inline error with a retry button (CDC: errors are explicit and recoverable). `message` replaces the generic text when the caller knows what failed. */
@Component({
  selector: 'st-load-error',
  imports: [Button],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="err" role="alert"><span>{{ message() || t('observe.error') }}</span><button st-button size="sm" type="button" (click)="retry.emit()">{{ t('offline.retry') }}</button></div>`,
  styles: `.err { display: flex; align-items: center; gap: var(--sp-3); flex-wrap: wrap; padding: var(--sp-3) var(--sp-4); border: 1px solid var(--danger); border-radius: var(--r-control); color: var(--danger-text); animation: st-fade-in var(--dur-fast) var(--ease); }`,
})
export class LoadError {
  protected readonly t = inject(I18n).t;
  readonly message = input('');
  readonly retry = output<void>();
}
