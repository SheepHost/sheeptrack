import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { apiUrl, seg } from '../../core/api';
import { Role } from '../../core/models';

export interface Member { userId: string; email: string; name: string | null; role: Role; createdAt: string }
export interface Invitation { id: string; email: string; role: Role; expiresAt: string; createdAt: string }
export interface AuditEntry { id: string; actor: string; action: string; target: string | null; metadata: Record<string, unknown>; ts: string }
export interface Limits { ingest_rps?: number; events_per_month?: number; replay_sessions_per_month?: number; replay_bytes_per_month?: number; projects?: number }
export type UsageCounters = Record<'events' | 'replay_sessions' | 'replay_bytes' | 'flag_evaluations' | 'projects', number>;
/** `daily` is optional: older servers do not return it. */
export interface Usage { period: string; usage: UsageCounters; limits: Limits; daily?: ({ day: string } & Partial<UsageCounters>)[] }
export interface OrgDetail { id: string; name: string; status?: string; plan?: { name: string; limits: Limits; features?: unknown } | null }

export interface BillingPlan { id: string; name: string; monthlyPriceCents: number | null; limits: Limits }
/** Premium modules sold on top of the projects. */
export const PREMIUM_MODULES = ['ai_replay', 'extended_replay', 's3_export', 'sso', 'audit_log_advanced'] as const;
export type PremiumModule = (typeof PREMIUM_MODULES)[number];
export interface Billing {
  enabled: boolean; status: string; plan: { id: string; name: string } | null; currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean; hasCustomer: boolean; plans: BillingPlan[];
  /** Per-project billing; absent on older servers. */
  paidProjects?: number; modules?: string[]; currency?: string | null; usage?: Partial<UsageCounters>; limits?: Limits;
}
/** Amounts are in the smallest unit of the currency (cents for EUR, yen for JPY). */
export interface BillingCatalog {
  enabled: boolean; defaultCurrency: string; currencies: string[];
  free: { projects: number; limits?: Limits };
  project: { prices: Record<string, { unitAmount: number; interval: 'month' }>; limitsPerProject: Limits };
  modules: { key: string; name: string; description: string; prices: Record<string, { unitAmount: number }> }[];
}
export interface BillingSelection { currency: string; paidProjects: number; modules: string[] }

/** Organization > AI: where the replay AI summaries get their Anthropic key. The key itself is never sent back. */
export interface AiSettings { source: 'organization' | 'instance' | null; keyHint: string | null; setAt: string | null; model: string; checked?: boolean }

@Injectable({ providedIn: 'root' })
export class OrganizationApi {
  private readonly http = inject(HttpClient);
  private readonly u = (id: string, path = '') => apiUrl(`/organizations/${seg(id)}${path}`);
  get(id: string) { return this.http.get<OrgDetail>(this.u(id)); }
  create(name: string) { return this.http.post<{ id: string; name: string }>(apiUrl('/organizations'), { name }); }
  rename(id: string, name: string) { return this.http.patch(this.u(id), { name }); }
  members(id: string) { return this.http.get<Member[]>(this.u(id, '/members')); }
  setRole(id: string, userId: string, role: Role) { return this.http.patch(this.u(id, `/members/${seg(userId)}`), { role }); }
  removeMember(id: string, userId: string) { return this.http.delete<void>(this.u(id, `/members/${seg(userId)}`)); }
  invitations(id: string) { return this.http.get<Invitation[]>(this.u(id, '/invitations')); }
  invite(id: string, email: string, role: Role) { return this.http.post<Invitation>(this.u(id, '/invitations'), { email, role }); }
  revokeInvitation(id: string, invId: string) { return this.http.delete<void>(this.u(id, `/invitations/${seg(invId)}`)); }
  resendInvitation(id: string, invId: string) { return this.http.post<void>(this.u(id, `/invitations/${seg(invId)}/resend`), {}); }
  usage(id: string) { return this.http.get<Usage>(this.u(id, '/usage')); }
  billing(id: string) { return this.http.get<Billing>(this.u(id, '/billing')); }
  billingCatalog() { return this.http.get<BillingCatalog>(apiUrl('/billing/catalog')); }
  checkout(id: string, sel: BillingSelection) { return this.http.post<{ url: string }>(this.u(id, '/billing/checkout'), sel); }
  updateSubscription(id: string, sel: BillingSelection) { return this.http.patch<{ url?: string }>(this.u(id, '/billing/subscription'), sel); }
  billingPortal(id: string) { return this.http.post<{ url: string }>(this.u(id, '/billing/portal'), {}); }
  ai(id: string) { return this.http.get<AiSettings>(this.u(id, '/ai')); }
  setAiKey(id: string, apiKey: string) { return this.http.put<AiSettings>(this.u(id, '/ai/key'), { apiKey }); }
  removeAiKey(id: string) { return this.http.delete<AiSettings>(this.u(id, '/ai/key')); }
  audit(id: string, limit = 200, before?: string) { return this.http.get<AuditEntry[]>(this.u(id, '/audit'), { params: { limit, ...(before ? { before } : {}) } }); }
}
