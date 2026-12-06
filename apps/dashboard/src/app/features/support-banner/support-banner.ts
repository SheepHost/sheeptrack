import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { ProductAuthApi } from '../../core/api-product';
import { Auth } from '../../core/auth';
import { I18n } from '../../core/i18n';

/** FR-ORG-13: visible while a SheepTrack operator acts as this user (`/me.support`). Mount once, at the top of the shell. */
@Component({
  selector: 'st-support-banner',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (expiresAt(); as at) {
      <div class="banner" role="status">
        <strong>{{ t('support.title') }}</strong>
        <span>{{ t('support.text', { date: i18n.date(at), min: minutes() }) }}</span>
        <button type="button" class="leave" (click)="auth.logout()">{{ t('support.leave') }}</button>
      </div>
    }
  `,
  styles: `
    :host { grid-column: 1 / -1; display: block; } /* spans the shell grid */
    .banner { display: flex; flex-wrap: wrap; gap: var(--sp-2) var(--sp-3); align-items: center; padding: var(--sp-2) var(--sp-4); background: var(--warning); color: var(--bg);
      font-size: var(--fs-13); animation: st-rise-in var(--dur-standard) var(--ease); }
    .leave { margin-inline-start: auto; min-height: var(--hit); padding-inline: var(--sp-3); background: transparent; color: inherit; border: 1px solid currentColor; border-radius: var(--r-control); font: inherit; cursor: pointer; }
    .leave:focus-visible { outline: 2px solid var(--bg); outline-offset: 2px; }
    @media (max-width: 720px) { .banner { padding-inline: var(--sp-3); } }
  `,
})
export class SupportBanner {
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  private readonly api = inject(ProductAuthApi);
  protected readonly auth = inject(Auth);
  protected readonly expiresAt = signal<string | null>(null);
  private readonly now = signal(Date.now());
  protected readonly minutes = computed(() => Math.max(0, Math.ceil((new Date(this.expiresAt() ?? 0).getTime() - this.now()) / 60_000)));

  constructor() {
    // Re-read /me when the signed-in user changes; a failure just hides the banner.
    effect(() => {
      if (!this.auth.user()) return;
      untracked(() => void firstValueFrom(this.api.me()).then((m) => this.expiresAt.set(m.support?.expiresAt ?? null), () => this.expiresAt.set(null)));
    });
    const timer = setInterval(() => this.now.set(Date.now()), 30_000);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }
}
