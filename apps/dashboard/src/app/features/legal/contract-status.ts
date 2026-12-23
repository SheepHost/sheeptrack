import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { Auth } from '../../core/auth';
import { Workspace } from '../../core/workspace';
import { ContractStatus, LegalApi } from './legal.api';

/**
 * What the current organization has to do about the contract, shared by the banner, the first project and the organization page.
 * Read again on an organization switch and after an acceptance. Nothing is asked to a self-hosted (single-tenant) instance.
 */
@Injectable({ providedIn: 'root' })
export class ContractStatusStore {
  private readonly api = inject(LegalApi);
  private readonly ws = inject(Workspace);
  private readonly auth = inject(Auth);
  /** `status: null`: the request failed. The server refuses a project it should not create, so nothing is blocked here. */
  private readonly read = signal<{ org: string; status: ContractStatus | null } | null>(null);
  private readonly here = computed(() => { const r = this.read(); return r && r.org === this.ws.org()?.id ? r : null; });
  /** null: no contract on this instance, or not known. */
  readonly status = computed(() => { const s = this.here()?.status; return s?.available === true ? s : null; });
  /** The answer for this organization is still on its way. */
  readonly pending = computed(() => this.auth.tenancy() === 'multi' && !!this.ws.org() && !this.here());
  readonly beforeFirstProject = computed(() => !!this.status()?.firstProject);

  constructor() {
    effect(() => { const id = this.ws.org()?.id, multi = this.auth.tenancy() === 'multi'; untracked(() => { if (id && multi) void this.load(id); }); });
  }

  async load(org = this.ws.org()?.id): Promise<ContractStatus | null> {
    if (!org || this.auth.tenancy() !== 'multi') return null;
    const status = await firstValueFrom(this.api.status(org)).catch(() => null);
    if (this.ws.org()?.id === org) this.read.set({ org, status });
    return status;
  }
}
