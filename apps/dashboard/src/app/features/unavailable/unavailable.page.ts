import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import { Auth } from '../../core/auth';
import { I18n } from '../../core/i18n';
import { Button } from '../../ui/button';
import { EmptyState } from '../../ui/empty-state';
import { safeRedirect } from '../login/login.page';

/**
 * Shown by the auth guard when the server could not say whether the session is valid (network error, 5xx on /me): the user is not
 * signed out, so the login form would be wrong. Retry asks again, and goes where the user was heading once the answer is known.
 */
@Component({
  selector: 'st-unavailable-page',
  imports: [EmptyState, Button],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="wrap">
      <st-empty-state [title]="t('unavailable.title')" [description]="t('unavailable.text')">
        <button st-button variant="primary" type="button" [loading]="busy()" (click)="retry()">{{ t('offline.retry') }}</button>
      </st-empty-state>
    </div>`,
  styles: `.wrap { min-height: 100dvh; display: grid; place-items: center; padding: var(--sp-4); }`,
})
export class UnavailablePage {
  protected readonly t = inject(I18n).t;
  private readonly auth = inject(Auth);
  private readonly router = inject(Router);
  /** `?redirect=`: where the user was going (bound by withComponentInputBinding). */
  readonly redirect = input<string>();
  protected readonly busy = signal(false);

  protected async retry(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      const user = await this.auth.ensure();
      if (user) await this.router.navigateByUrl(safeRedirect(this.redirect()), { replaceUrl: true });
      else if (!this.auth.unavailable()) await this.router.navigate(['/login'], { queryParams: { redirect: safeRedirect(this.redirect()) }, replaceUrl: true }); // answered 401: really signed out
    } finally { this.busy.set(false); }
  }
}
