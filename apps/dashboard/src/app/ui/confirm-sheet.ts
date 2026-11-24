import { ChangeDetectionStrategy, Component, computed, inject, input, model, output, signal, effect } from '@angular/core';
import { I18n } from '../core/i18n';
import { Button } from './button';
import { Input } from './input';
import { Sheet } from './sheet';

/** Confirmation sheet for production changes. With `requireText`, the confirm button stays disabled until it is typed. */
@Component({
  selector: 'st-confirm-sheet',
  imports: [Sheet, Button, Input],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <st-sheet [(open)]="open" [title]="title()">
      <p>{{ message() }}</p>
      @if (requireText()) {
        <st-input [label]="t('confirm.type', { text: requireText() })" [(value)]="typed" />
      }
      <ng-container sheet-actions>
        <button st-button type="button" (click)="open.set(false)">{{ t('common.cancel') }}</button>
        <button st-button type="button" [variant]="danger() ? 'danger' : 'primary'" [disabled]="!ok()" (click)="confirm()">{{ confirmLabel() || t('common.confirm') }}</button>
      </ng-container>
    </st-sheet>
  `,
})
export class ConfirmSheet {
  readonly open = model(false);
  readonly title = input.required<string>();
  readonly message = input.required<string>();
  readonly confirmLabel = input('');
  readonly danger = input(false);
  readonly requireText = input('');
  readonly confirmed = output<void>();
  protected readonly t = inject(I18n).t;
  protected readonly typed = signal('');
  protected readonly ok = computed(() => !this.requireText() || this.typed() === this.requireText());
  constructor() { effect(() => { if (this.open()) this.typed.set(''); }); }
  /**
   * Once: the dialog stays in the DOM for its closing animation, so a double click would emit twice (two deletions, a toggle undone).
   * Emit BEFORE closing: `open.set(false)` fires `openChange` synchronously, and consumers write `(openChange)="$event || x.set(null)"`,
   * which would clear the value the `(confirmed)` handler is about to read. The second click lands after `set(false)`, so the guard still holds.
   */
  protected confirm(): void {
    if (!this.open()) return;
    this.confirmed.emit();
    this.open.set(false);
  }
}
