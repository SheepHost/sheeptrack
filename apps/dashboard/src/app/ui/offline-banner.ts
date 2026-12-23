import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { Connectivity } from '../core/api';
import { I18n } from '../core/i18n';
import { PageLoad } from '../core/page-load';
import { TriangleAlert, WifiOff } from 'lucide-angular';
import { Button } from './button';
import { Icon } from './icon';

/** Discreet banner at the bottom of the window, above the phone's bottom bar, shown when the network or API is unreachable, or a page's file did not load. */
@Component({
  selector: 'st-offline-banner',
  imports: [Button, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (net.offline()) {
      <div class="bar" role="status">
        <st-icon [icon]="icon" [size]="16" /> <span>{{ t('offline.message') }}</span>
        <button st-button size="sm" variant="secondary" type="button" (click)="net.retry()">{{ t('offline.retry') }}</button>
      </div>
    } @else if (page.failed()) {
      <div class="bar" role="alert">
        <st-icon [icon]="alert" [size]="16" /> <span>{{ t('pageload.message') }}</span>
        <button st-button size="sm" variant="secondary" type="button" (click)="page.retry()">{{ t('offline.retry') }}</button>
      </div>
    }
  `,
  styles: `
    /* Glass capsule (--sheet-bg, opaque under reduced transparency, more contrast or no backdrop-filter), bright top edge */
    .bar { position: fixed; z-index: 900; bottom: calc(var(--sp-4) + var(--bottom-bar) + env(safe-area-inset-bottom)); left: 50%; translate: -50% 0; display: flex; align-items: center; gap: var(--sp-3);
      padding: var(--sp-1) var(--sp-1) var(--sp-1) var(--sp-4); background: var(--sheet-bg); -webkit-backdrop-filter: var(--glass-blur); backdrop-filter: var(--glass-blur);
      border: 1px solid var(--border); border-top-color: var(--glass-edge); font-weight: 500;
      border-radius: var(--r-card); /* a full pill at one line (about 40px tall); a rounded rectangle if the message wraps on a phone */
      box-shadow: var(--elev-2); width: max-content; max-width: calc(100vw - 2 * var(--sp-4)); animation: bar-in var(--dur-standard) var(--ease); }
    .bar st-icon { color: var(--text-2); }
    @keyframes bar-in { from { opacity: 0; transform: translateY(var(--shift-md)); } }
  `,
})
export class OfflineBanner {
  protected readonly net = inject(Connectivity);
  protected readonly page = inject(PageLoad);
  protected readonly t = inject(I18n).t;
  protected readonly icon = WifiOff;
  protected readonly alert = TriangleAlert;
}
