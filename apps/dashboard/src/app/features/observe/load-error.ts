import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { I18n } from '../../core/i18n';
import { Button } from '../../ui';
import { httpStatus } from './format';

/**
 * Inline error with a retry button (CDC: errors are explicit and recoverable). `message` replaces the generic text when the caller knows what failed.
 * `error` (pages opened by an id): when the server does not know that id, says so and offers no retry, which could never work.
 */
@Component({
  selector: 'st-load-error',
  imports: [Button],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div class="err" role="alert"><span>{{ gone() ? t('observe.gone') : message() || t('observe.error') }}</span>@if (!gone()) { <button st-button size="sm" type="button" (click)="retry.emit()">{{ t('offline.retry') }}</button> }</div>`,
  styles: `.err { display: flex; align-items: center; gap: var(--sp-3); flex-wrap: wrap; padding: var(--sp-3) var(--sp-4); border: 1px solid var(--danger); border-radius: var(--r-control); color: var(--danger-text); animation: st-fade-in var(--dur-fast) var(--ease); }`,
})
export class LoadError {
  protected readonly t = inject(I18n).t;
  readonly message = input('');
  readonly error = input<unknown>();
  protected readonly gone = computed(() => [400, 404].includes(httpStatus(this.error()) ?? 0));
  readonly retry = output<void>();
}
