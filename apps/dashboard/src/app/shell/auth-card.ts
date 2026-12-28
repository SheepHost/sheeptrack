import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { Logo } from '../ui/logo';

/**
 * Public auth screens (login, 2FA, invitation): brand, one confident headline, the form on an opaque card.
 * The screen's one light field (--glow) sits behind the top of the card, never behind its text.
 */
@Component({
  selector: 'st-auth-card',
  imports: [Logo],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <main>
      <div class="card">
        <div class="brand"><st-logo [size]="26" /> <strong>SheepTrack</strong></div>
        <h1>{{ title() }}</h1>
        <ng-content />
      </div>
    </main>
  `,
  styles: `
    main { position: relative; isolation: isolate; min-height: 100dvh; display: grid; place-items: center; padding: var(--sp-7) var(--sp-4); overflow: hidden; background: var(--bg); }
    main::before { content: ''; position: absolute; z-index: -1; left: 50%; top: 50%; width: min(760px, 140vw); aspect-ratio: 1; translate: -50% -78%; pointer-events: none;
      background: radial-gradient(closest-side, var(--glow), transparent); }
    .card { width: min(420px, 100%); display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--sp-4); padding: var(--sp-6); background: var(--surface); border-radius: var(--r-sheet);
      animation: st-rise-in var(--dur-standard) var(--ease); }
    .brand { display: flex; align-items: center; gap: var(--sp-2); color: var(--text); }
    .brand strong { font-size: var(--fs-17); font-weight: 650; letter-spacing: -0.02em; } /* wordmark, docs/brand/BRAND.md */
    h1 { margin: var(--sp-2) 0 var(--sp-1); font-size: var(--fs-28); line-height: var(--lh-28); letter-spacing: var(--track-28); font-weight: 700; text-wrap: balance; }
    @media (prefers-contrast: more) { .card { box-shadow: inset 0 0 0 1px var(--border-strong); } }
    @media (max-width: 480px) { .card { padding: var(--sp-5); } h1 { font-size: var(--fs-22); line-height: var(--lh-22); letter-spacing: var(--track-22); } }
  `,
})
export class AuthCard { readonly title = input.required<string>(); }
