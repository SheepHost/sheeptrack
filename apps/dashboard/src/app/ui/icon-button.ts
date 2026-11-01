import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { ArrowDown, ArrowUp, MoveHorizontal, Pencil, Trash2, X } from 'lucide-angular';
import { Button } from './button';
import { Icon } from './icon';

const ICONS = { up: ArrowUp, down: ArrowDown, remove: X, delete: Trash2, edit: Pencil, wide: MoveHorizontal };

/** Icon-only button: real button shape on hover, target >= --hit (44px on touch), the label is mandatory (aria-label + tooltip). */
@Component({
  selector: 'st-icon-button',
  imports: [Button, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<button st-button variant="ghost" size="icon" type="button" [attr.aria-label]="label()" [title]="label()" [attr.aria-pressed]="toggled()" [disabled]="disabled()" (click)="pressed.emit()"><st-icon [icon]="glyph()" [size]="16" /></button>`,
  styles: `:host { display: inline-flex; flex: none; }`,
})
export class IconButton {
  readonly icon = input.required<keyof typeof ICONS>();
  readonly label = input.required<string>();
  readonly disabled = input(false);
  /** Toggle buttons only: current state (aria-pressed). */
  readonly toggled = input<boolean | null>(null);
  readonly pressed = output<void>();
  protected readonly glyph = computed(() => ICONS[this.icon()]);
}
