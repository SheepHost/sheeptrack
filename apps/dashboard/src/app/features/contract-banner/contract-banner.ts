import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { FileText } from 'lucide-angular';
import { I18n } from '../../core/i18n';
import { store } from '../../core/storage';
import { Workspace } from '../../core/workspace';
import { Icon } from '../../ui/icon';
import { ContractStatusStore } from '../legal/contract-status';
import { dayText } from '../legal/legal.logic';

const DISMISSED = 'st.contractBanner.dismissed';

/**
 * Owners of an organization that has a contract to accept, or a newer version of it. Nothing is blocked: the banner only links to the
 * contract, and can be hidden for the browser session. Before the first project the Welcome screen asks for it, so the banner stays away.
 */
@Component({
  selector: 'st-contract-banner',
  imports: [Icon, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (shown(); as s) {
      <div class="note" role="status" data-test="contract-banner">
        <st-icon class="ic" [icon]="icon" [size]="16" />
        <span class="msg"><strong>{{ t(s.state === 'renew' ? 'contract.banner.renew' : 'contract.banner.accept') }}</strong>
          <span class="cause">{{ t(s.state === 'renew' ? 'contract.banner.renewHint' : 'contract.banner.acceptHint') }}@if (s.deadline) { {{ ' ' + t('contract.banner.deadline', { date: day(s.deadline) }) }} }</span></span>
        <a class="see" routerLink="/organization" [queryParams]="{ tab: 'privacy' }">{{ t('contract.banner.read') }}</a>
        <button type="button" class="x" (click)="dismiss()" [attr.aria-label]="t('contract.banner.dismiss')" [title]="t('contract.banner.dismiss')">×</button>
      </div>
    }
  `,
  styles: `
    /* same frame as the quota banner */
    :host { display: block; padding-inline: var(--sp-5); }
    .note { display: flex; align-items: center; gap: var(--sp-3); max-width: calc(1120px - 2 * var(--sp-5)); margin: var(--sp-2) auto 0; padding: 9px 9px 9px var(--sp-4); border-radius: 20px; background: var(--surface-2); animation: st-rise-in var(--dur-standard) var(--ease); }
    .ic { flex: none; color: var(--text-2); } strong { font-weight: 650; }
    .msg { display: flex; flex-direction: column; min-width: 0; flex: 1 1 auto; } .cause { font-size: var(--fs-13); line-height: var(--lh-13); color: var(--text-2); }
    .see { display: inline-flex; align-items: center; flex: none; min-height: var(--hit); padding: 0 13px; border-radius: var(--r-pill); background: var(--bg); color: var(--text); font-size: var(--fs-13); font-weight: 600; white-space: nowrap; text-decoration: none; transition: background-color var(--dur-instant) var(--ease); }
    .see:hover { background: var(--surface); }
    .x { flex: none; width: var(--hit); height: var(--hit); border: 0; border-radius: var(--r-pill); background: transparent; color: var(--text-2); font-size: 1.1rem; cursor: pointer; } .x:hover { background: var(--hover); }
    @media (pointer: coarse) { .see, .x { min-height: 44px; min-width: 44px; } }
    @media (max-width: 720px) { :host { padding-inline: var(--sp-4); } .note { flex-wrap: wrap; } .msg { flex-basis: calc(100% - 3rem); } }
  `,
})
export class ContractBanner {
  private readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  private readonly ws = inject(Workspace);
  private readonly contract = inject(ContractStatusStore);
  protected readonly icon = FileText;
  private readonly dismissed = signal(store.session(DISMISSED) ?? '');
  /** Changes with the organization and the version: a new version is announced again. */
  private readonly key = computed(() => { const s = this.contract.status(); return `${this.ws.org()?.id}|${s?.state}|${s?.version}`; });
  protected readonly shown = computed(() => {
    const s = this.contract.status();
    return s && (s.state === 'accept' || s.state === 'renew') && !s.firstProject && this.ws.org()?.role === 'owner' && this.key() !== this.dismissed() ? s : null;
  });
  protected day(d: string): string { return dayText(this.i18n.lang(), d); }
  protected dismiss(): void { this.dismissed.set(this.key()); store.setSession(DISMISSED, this.key()); }
}
