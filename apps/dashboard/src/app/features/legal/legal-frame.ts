import { ChangeDetectionStrategy, Component } from '@angular/core';
import { Logo } from '../../ui';

/** Frame of the contract pages: a bar with the brand and the actions of the page (`[bar]`), then a sheet of text. Only the sheet is printed. */
@Component({
  selector: 'st-legal-frame',
  imports: [Logo],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="bar"><a class="brand" href="/"><st-logo [size]="24" /> <strong>SheepTrack</strong></a><ng-content select="[bar]" /></header>
    <main class="page"><ng-content /></main>
  `,
  styles: `
    :host { display: block; min-height: 100dvh; background: var(--bg); color: var(--text); }
    .bar { position: sticky; top: 0; z-index: 10; display: flex; align-items: center; flex-wrap: wrap; gap: var(--sp-2) var(--sp-3); padding: var(--sp-3) max(var(--sp-5), calc((100% - 860px) / 2));
      background: var(--glass-bg); -webkit-backdrop-filter: var(--glass-blur); backdrop-filter: var(--glass-blur); box-shadow: inset 0 -1px 0 var(--border), inset 0 1px 0 var(--glass-edge); }
    .brand { display: inline-flex; align-items: center; gap: var(--sp-2); color: var(--text); text-decoration: none; margin-right: auto; } .brand strong { font-weight: 600; letter-spacing: -0.01em; }
    .page { max-width: 860px; }
    @media (max-width: 720px) { .bar { position: static; padding-inline: var(--sp-4); } }
    /* paper: light colours whatever the theme on screen, no chrome, no screen margins */
    @media print { :host { color-scheme: light; min-height: 0; background: none; } .bar { display: none; } .page { max-width: none; padding: 0; } }
  `,
})
export class LegalFrame {}
