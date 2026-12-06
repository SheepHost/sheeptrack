import { Injectable, effect, inject, signal, untracked } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { Workspace } from '../../core/workspace';
import { OrganizationApi } from './organization.api';

/**
 * Premium modules the current organization has bought. Billing off (self-hosted) or unreachable means nothing is locked:
 * the server stays the one that enforces, the dashboard only explains.
 */
@Injectable({ providedIn: 'root' })
export class Entitlements {
  private readonly api = inject(OrganizationApi);
  private readonly ws = inject(Workspace);
  readonly state = signal<'loading' | 'ready' | 'error'>('loading');
  private readonly billingOn = signal(false);
  private readonly owned = signal<string[]>([]);
  private loadedFor: string | null = null;

  constructor() {
    effect(() => {
      const id = this.ws.org()?.id ?? null;
      untracked(() => {
        // No organization yet: nothing to lock. A passing null (the workspace reloads on navigation) must not wipe what is known.
        if (!id) { if (!this.loadedFor) { this.billingOn.set(false); this.state.set('ready'); } }
        else if (id !== this.loadedFor) void this.refresh(id);
      });
    });
  }

  /** True when billing is on and the module was not bought. While loading, or when the check failed, nothing is locked. */
  locked(module: string): boolean {
    return this.state() === 'ready' && this.billingOn() && !this.owned().includes(module);
  }

  async refresh(id = this.ws.org()?.id): Promise<void> {
    if (!id) return;
    this.loadedFor = id;
    this.state.set('loading');
    try {
      const b = await firstValueFrom(this.api.billing(id));
      if (this.loadedFor !== id) return;
      this.billingOn.set(!!b.enabled);
      this.owned.set(b.modules ?? []);
      this.state.set('ready');
    } catch {
      if (this.loadedFor === id) { this.state.set('error'); this.loadedFor = null; }
    }
  }
}
