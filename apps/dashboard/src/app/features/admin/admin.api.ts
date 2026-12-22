import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { apiUrl, seg } from '../../core/api';
import { Me } from '../../core/models';

/** Quotas of the month; absent = unlimited. */
export interface AdminLimits { events_per_month?: number; replay_sessions_per_month?: number; replay_bytes_per_month?: number; projects?: number; ingest_rps?: number }
export interface AdminUsage { events: number; replay_sessions: number; replay_bytes: number }
export interface AdminPlanRef { id: string; name: string }

export interface AdminOverview {
  organizations: { total: number; active: number; suspended: number; deleting: number };
  plans: { planId: string | null; name: string | null; organizations: number }[];
  subscriptions: { active: number; trialing: number; past_due: number; canceled: number; none: number; other: number };
  mrr: { byCurrency: { currency: string; amountCents: number; subscriptions: number }[]; unpriced: number; estimate: true };
  usage: AdminUsage & { period: string };
  audit: AdminJournalEntry[];
}

export interface AdminJournalEntry {
  id: string; actor: string; actorEmail: string | null; action: string; target: string | null; organizationId: string | null;
  metadata: Record<string, unknown>; ts: string;
}
export interface AdminJournalPage { items: AdminJournalEntry[]; nextBefore: string | null }

export type OrgSort = 'name' | 'createdAt' | 'status' | 'billingStatus' | 'plan' | 'members' | 'projects';
export interface OrgListQuery { q: string; sort: OrgSort; dir: 'asc' | 'desc'; page: number; pageSize: number; status: string; planId: string; billingStatus: string }
export interface AdminOrgRow {
  id: string; name: string; status: 'active' | 'suspended'; plan: AdminPlanRef | null; billingStatus: string; cancelAtPeriodEnd: boolean;
  billingPlan: string; seats: number | null; modules: string[]; members: number; projects: number; usage: AdminUsage; limits: AdminLimits;
  createdAt: string; deletionScheduledAt: string | null;
}
export interface AdminOrgPage { items: AdminOrgRow[]; total: number; page: number; pageSize: number; period: string }

export interface AdminOrgDetail {
  id: string; name: string; status: 'active' | 'suspended'; createdAt: string; deletionRequestedAt: string | null; deletionScheduledAt: string | null;
  plan: AdminPlanRef | null;
  billing: {
    status: string; currency: string | null; currentPeriodEnd: string | null; cancelAtPeriodEnd: boolean; billingPlan: string; seats: number | null; modules: string[];
    hasCustomer: boolean; hasSubscription: boolean; mode: 'test' | 'live' | 'unknown' | null; customerUrl: string | null; subscriptionUrl: string | null;
  };
  projects: number;
  /** Absent on older servers. */
  credits?: { enabled: boolean; balance: number };
  members: { userId: string; email: string; name: string | null; role: string }[];
  usage: AdminUsage; limits: AdminLimits; period: string;
  supportGrant: { expiresAt: string } | null;
  audit: { id: string; actor: string; action: string; target: string | null; metadata: Record<string, unknown>; ts: string }[];
  operatorJournal: AdminJournalEntry[];
}

export interface AdminPlan {
  id: string; name: string; limits: Record<string, number | null>; features: Record<string, boolean>;
  stripePriceId: string | null; monthlyPriceCents: number | null; _count: { organizations: number };
}
export interface AdminPlanInput {
  name: string; limits: Record<string, number | null>; features: Record<string, boolean>; stripePriceId: string | null; monthlyPriceCents: number | null;
}

export interface AdminBillingStatus {
  multiTenant: boolean; hosted: boolean; secretKey: boolean; webhookSecret: boolean; mode: 'test' | 'live' | 'unknown' | null; apiBase: string | null;
  prices: { total: number; active: number; unread: number; lastRefresh: string | null }; defaultCurrency: string;
}
export interface AdminPrice { stripePriceId: string; productKey: string; currency: string | null; unitAmount: number | null; active: boolean; removedAt?: string | null; refreshedAt: string | null; createdAt: string }
export interface AdminProduct { key: string; kind: 'plan' | 'project' | 'module'; name: string; description: string; active: boolean; sortOrder: number; prices: AdminPrice[] }
export interface AdminCreditPack { id: string; points: number; prices: Record<string, number> }
export interface AdminBillingSettings {
  defaultCurrency: string; freeLimits: AdminLimits; /** Absent on older servers. */ starterLimits?: AdminLimits; premiumLimits: AdminLimits; enterpriseLimits: AdminLimits; /** Stripe Tax on Checkout; absent on older servers. */ taxEnabled?: boolean;
  /** Credit packs and the points per unit of extra usage; absent on older servers. */
  creditPacks?: AdminCreditPack[]; creditRates?: { events_per_1000: number; replay_session: number; replay_100mb: number } | Record<string, never>; creditTaxBehavior?: 'exclusive' | 'inclusive';
}
export interface AdminBilling { settings: AdminBillingSettings | null; products: AdminProduct[] }

/** Administration > AI summaries: instance key status (never the key), model, monthly cap per organization, use of the month. */
export interface AdminAiStatus {
  configured: boolean; model: string | null; summariesPerMonth: number; updatedAt: string | null;
  period: string; usedThisMonth: number; organizationsThisMonth: number;
}
/** Administration > Contracts. `problem`: why nothing can be accepted (null: a final version is published); a null file is missing or unreadable. */
export interface AdminContracts {
  multiTenant: boolean; dpaEnabled: boolean; deadline: string | null; problem: 'draft' | 'missing' | 'mismatch' | null;
  fr: { version: string; date: string; sha256: string } | null; en: { version: string; date: string; sha256: string } | null; subprocessors: number | null;
}
/** GET /operator/custom-domains: every customer tracking domain of the instance (paid module custom_domain). */
export interface AdminCustomDomain {
  id: string; hostname: string; displayName: string; status: 'pending_dns' | 'waiting_operator' | 'cert_pending' | 'active' | 'error' | 'removed';
  lastError: string | null; lastErrorDetail: string | null; verifiedAt: string | null; activatedAt: string | null; removedAt: string | null; createdAt: string;
  moduleLostAt: string | null; inDokploy: boolean; organizationId: string; organizationName: string; projectName: string | null;
}
export interface AdminCustomDomains { mode: 'dokploy' | 'manual'; needsRedeploy: boolean; target: string; domains: AdminCustomDomain[] }

@Injectable({ providedIn: 'root' })
export class AdminApi {
  private readonly http = inject(HttpClient);
  private readonly op = (p: string) => apiUrl(`/operator${p}`);

  overview() { return this.http.get<AdminOverview>(this.op('/overview')); }
  customDomains() { return this.http.get<AdminCustomDomains>(this.op('/custom-domains')); }
  activateCustomDomain(id: string) { return this.http.post<{ id: string; status: 'active' }>(this.op(`/custom-domains/${seg(id)}/activate`), {}); }
  forgetCustomDomain(id: string) { return this.http.post<{ forgotten: boolean }>(this.op(`/custom-domains/${seg(id)}/forget`), {}); }
  redeployForDomains() { return this.http.post<{ requested: boolean }>(this.op('/custom-domains/redeploy'), {}); }
  journal(before?: string) { return this.http.get<AdminJournalPage>(this.op('/audit'), { params: before ? new HttpParams().set('before', before).set('limit', 25) : new HttpParams().set('limit', 25) }); }

  orgs(q: OrgListQuery) {
    let params = new HttpParams().set('sort', q.sort).set('dir', q.dir).set('page', q.page).set('pageSize', q.pageSize);
    for (const k of ['q', 'status', 'planId', 'billingStatus'] as const) if (q[k]) params = params.set(k, q[k]);
    return this.http.get<AdminOrgPage>(this.op('/organizations'), { params });
  }
  org(id: string) { return this.http.get<AdminOrgDetail>(this.op(`/organizations/${seg(id)}`)); }
  updateOrg(id: string, body: { planId?: string | null; status?: 'active' | 'suspended' }) { return this.http.patch<unknown>(this.op(`/organizations/${seg(id)}`), body); }
  scheduleDeletion(id: string, graceDays?: number) { return this.http.post<{ pending: boolean; scheduledAt: string }>(this.op(`/organizations/${seg(id)}/deletion`), graceDays === undefined ? {} : { graceDays }); }
  cancelDeletion(id: string) { return this.http.delete<void>(this.op(`/organizations/${seg(id)}/deletion`)); }
  impersonate(organizationId: string, userId: string) { return this.http.post<Me>(this.op('/support/impersonate'), { organizationId, userId }); }

  plans() { return this.http.get<AdminPlan[]>(this.op('/plans')); }
  createPlan(b: AdminPlanInput) { return this.http.post<AdminPlan>(this.op('/plans'), b); }
  updatePlan(id: string, b: Partial<AdminPlanInput>) { return this.http.patch<AdminPlan>(this.op(`/plans/${seg(id)}`), b); }
  deletePlan(id: string) { return this.http.delete<void>(this.op(`/plans/${seg(id)}`)); }

  billingStatus() { return this.http.get<AdminBillingStatus>(this.op('/billing/status')); }
  billing() { return this.http.get<AdminBilling>(this.op('/billing')); }
  updateSettings(b: Partial<AdminBillingSettings>) { return this.http.patch<AdminBillingSettings>(this.op('/billing/settings'), b); }
  updateProduct(key: string, b: { active?: boolean; name?: string; description?: string }) { return this.http.patch<AdminProduct>(this.op(`/billing/products/${seg(key)}`), b); }
  addPrice(productKey: string, stripePriceId: string) { return this.http.post<AdminPrice>(this.op('/billing/prices'), { productKey, stripePriceId }); }
  aiSummaries() { return this.http.get<AdminAiStatus>(this.op('/ai-summaries')); }
  updateAiSummaries(summariesPerMonth: number) { return this.http.patch<AdminAiStatus>(this.op('/ai-summaries'), { summariesPerMonth }); }
  contracts() { return this.http.get<AdminContracts>(this.op('/legal')); }
  updateContracts(b: { dpaEnabled?: boolean; deadline?: string | null }) { return this.http.patch<AdminContracts>(this.op('/legal'), b); }
  removePrice(id: string) { return this.http.delete<void>(this.op(`/billing/prices/${seg(id)}`)); }
  grantCredits(id: string, points: number, reason: string) { return this.http.post<{ balance: number }>(this.op(`/organizations/${seg(id)}/credits`), { points, reason }); }
}
