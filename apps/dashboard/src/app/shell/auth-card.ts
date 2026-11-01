import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { Logo } from '../ui/logo';

/** Centered card for the public auth screens (login, 2FA, invitation). */
@Component({
  selector: 'st-auth-card',
  imports: [Logo],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <main>
      <div class="card">
        <div class="brand"><st-logo [size]="36" /> <strong>SheepTrack</strong></div>
        <h1>{{ title() }}</h1>
        <ng-content />
      </div>
    </main>
  `,
  styles: `
    main { min-height: 100dvh; display: grid; place-items: center; padding: var(--sp-4); }
    .card { width: min(400px, 100%); display: grid; gap: var(--sp-4); padding: var(--sp-6); background: var(--surface); border: 1px solid var(--border); border-radius: var(--r-sheet);
      box-shadow: var(--elev-1); animation: st-rise-in var(--dur-standard) var(--ease); }
    .brand { display: flex; align-items: center; gap: var(--sp-2); font-size: var(--fs-17); }
    .brand strong { font-weight: 600; letter-spacing: -0.01em; } /* wordmark: Inter 600, docs/brand/BRAND.md */
    h1 { font-size: var(--fs-22); line-height: var(--lh-22); }
  `,
})
export class AuthCard { readonly title = input.required<string>(); }
