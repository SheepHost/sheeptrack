import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { LucideAngularModule, LucideIconData } from 'lucide-angular';

/** Lucide icon, 1.5px stroke. Decorative by default (aria-hidden); pass `label` when the icon stands alone. */
@Component({
  selector: 'st-icon',
  imports: [LucideAngularModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[attr.aria-hidden]': 'label() ? null : true', '[attr.role]': 'label() ? "img" : null', '[attr.aria-label]': 'label() || null' },
  template: `<lucide-icon [img]="icon()" [size]="size()" [strokeWidth]="1.5" />`,
  styles: `:host { display: inline-flex; align-items: center; justify-content: center; flex: none; line-height: 0; } lucide-icon { display: inline-flex; line-height: 0; }`,
})
export class Icon {
  readonly icon = input.required<LucideIconData>();
  readonly size = input(18);
  readonly label = input('');
}
