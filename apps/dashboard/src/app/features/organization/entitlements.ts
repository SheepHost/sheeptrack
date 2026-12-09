import { Injectable, effect, inject, signal, untracked } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { Connectivity } from '../../core/api';
import { Workspace } from '../../core/workspace';
import { ModulesInfo, OrganizationApi } from './organization.api';

/**
 * Premium modules the current organization can use, from GET /organizations/:id/modules: the hosted plan, or the instance licence when
 * self-hosted. A 402 `module_required` seen on any call locks that module as well, whatever this list said. While the list loads, or when
 * it cannot be read, nothing is locked: the server stays the one that enforces, the dashboard only explains.
 */
@Injectable({ providedIn: 'root' })
export class Entitlements {
  private readonly api = inject(OrganizationApi);
  private readonly ws = inject(Workspace);
  private readonly net = inject(Connectivity);
  readonly state = signal<'loading' | 'ready' | 'error'>('loading');
  /** Hosted offer (billing on): a locked module is bought in Organization > Plan. Otherwise it comes with the instance licence. */
  readonly hosted = signal(false);
  readonly license = signal<ModulesInfo['license']>(null);
  private readonly owned = signal<Record<string, boolean>>({});
  private readonly refused = signal<ReadonlySet<string>>(new Set());
  private loadedFor: string | null = null;

  constructor() {
    effect(() => {
      const id = this.ws.org()?.id ?? null;
      untracked(() => {
        // No organization yet: nothing to lock. A passing null (the workspace reloads on navigation) must not wipe what is known.
        if (!id) { if (!this.loadedFor) { this.owned.set({}); this.state.set('ready'); } }
        else if (id !== this.loadedFor) void this.refresh(id);
      });
    });
    // A request answered 402 module_required: that module is not available here, even if the list said otherwise (licence changed meanwhile).
    effect(() => {
      const hit = this.net.moduleRequired();
      if (hit) untracked(() => this.refused.update((s) => new Set(s).add(hit.module)));
    });
  }

  /** True when the organization cannot use the module. While loading, or when the check failed, only a 402 seen on a call locks it. */
  locked(module: string): boolean {
    return this.refused().has(module) || (this.state() === 'ready' && this.owned()[module] === false);
  }

  async refresh(id = this.ws.org()?.id): Promise<void> {
    if (!id) return;
    this.loadedFor = id;
    this.state.set('loading'); this.refused.set(new Set());
    // Only to word the lock (plan or licence): a failure here changes nothing else.
    const billing = Promise.resolve().then(() => firstValueFrom(this.api.billing(id))).then((b) => !!b.enabled, () => false);
    try {
      const m = await firstValueFrom(this.api.modules(id));
      const hosted = await billing;
      if (this.loadedFor !== id) return;
      this.hosted.set(hosted); this.license.set(m.license ?? null);
      this.owned.set(m.modules ?? {});
      this.state.set('ready');
    } catch {
      const hosted = await billing;
      if (this.loadedFor === id) { this.hosted.set(hosted); this.state.set('error'); this.loadedFor = null; }
    }
  }
}
