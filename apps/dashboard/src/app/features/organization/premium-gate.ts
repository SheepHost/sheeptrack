import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { I18n } from '../../core/i18n';
import { Badge } from '../../ui';
import { Entitlements } from './entitlements';
import { PremiumModule } from './organization.api';

/**
 * Wraps a screen that needs a premium module. Bought (or billing off, or check unavailable): the content shows as is.
 * Not bought: a "premium module" card that links to Organization > Plan, where the module is switched on.
 */
@Component({
  selector: 'st-premium-gate',
  imports: [Badge, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (locked()) {
      <section class="card gate stack" role="region" [attr.aria-label]="name()">
        <div class="row"><st-badge tone="primary">{{ t('premium.badge') }}</st-badge><h2>{{ name() }}</h2></div>
        <p class="muted">{{ t('premium.module.' + module() + '.hint') }}</p>
        <p><a class="cta" [routerLink]="['/organization']" [queryParams]="{ tab: 'plan' }">{{ t('premium.cta') }}</a></p>
      </section>
    } @else if (!pending()) {
      <ng-content />
    }
  `,
  styles: `
    .gate { max-width: 40rem; } .row { display: flex; gap: var(--sp-3); align-items: center; flex-wrap: wrap; }
  `,
})
export class PremiumGate {
  readonly module = input.required<PremiumModule>();
  private readonly ent = inject(Entitlements);
  protected readonly t = inject(I18n).t;
  protected readonly locked = () => this.ent.locked(this.module());
  /** The first check is still running: show nothing rather than flash content that then locks. */
  protected readonly pending = () => this.ent.state() === 'loading';
  protected readonly name = () => this.t('premium.module.' + this.module());
}
