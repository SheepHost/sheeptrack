import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { apiUrl, seg } from '../../core/api';
import { Capability, Role } from '../../core/models';

/** `customRoleId`: custom role of the member on the organization (module custom_roles); absent on older servers. */
export interface Member { userId: string; email: string; name: string | null; role: Role; customRoleId?: string | null; createdAt: string }
export type CustomRoleBase = Exclude<Role, 'owner'>;
/** A custom role: a built-in base role minus some capabilities. `members` / `projects`: how many organization and project assignments use it. */
export interface CustomRole { id: string; name: string; description: string; baseRole: CustomRoleBase; removed: Capability[]; members: number; projects: number; createdAt: string; updatedAt: string }
export interface CapabilityInfo { key: Capability; minRole: Role; /** Removed from every custom role (member management). */ locked: boolean }
/** GET /organizations/:id/custom-roles. `moduleActive` false: roles can still be read, deleted and taken away, not created, edited or given. */
export interface CustomRolesInfo { moduleActive: boolean; capabilities: CapabilityInfo[]; roles: CustomRole[] }
export interface CustomRoleInput { name: string; description: string; baseRole: CustomRoleBase; removed: Capability[] }
/** 409 of a delete while the role is in use: how many assignments need a replacement. */
export interface RoleInUse { error: 'role_in_use'; members: number; projects: number }
/** Only on an instance without a mail server: nothing was sent, whoever invites passes the link on. */
export interface InvitationLink { link?: string }
export interface Invitation { id: string; email: string; role: Role; expiresAt: string; createdAt: string }
export interface AuditEntry { id: string; actor: string; action: string; target: string | null; metadata: Record<string, unknown>; ts: string }
export interface AuditFilters { actor?: string; action?: string; q?: string; from?: string; to?: string }
export interface AuditSearchPage { items: AuditEntry[]; nextCursor: string | null }
export interface AuditRetention { days: number; baseDays: number }
export type AuditExportFormat = 'csv' | 'ndjson';
export interface Limits { ingest_rps?: number; events_per_month?: number; replay_sessions_per_month?: number; replay_bytes_per_month?: number; projects?: number }
export type UsageCounters = Record<'events' | 'replay_sessions' | 'replay_bytes' | 'flag_evaluations' | 'projects', number>;
/** `daily` is optional: older servers do not return it. */
export interface Usage { period: string; usage: UsageCounters; limits: Limits; daily?: ({ day: string } & Partial<UsageCounters>)[] }
export interface OrgDetail { id: string; name: string; status?: string; deletionScheduledAt?: string | null; plan?: { name: string; limits: Limits; features?: unknown } | null }

export interface BillingPlan { id: string; name: string; monthlyPriceCents: number | null; limits: Limits }
/** Modules of the premium plans: Premium has the first three, Enterprise all five. */
export const PREMIUM_MODULES = [
  'ai_replay',
  'extended_replay',
  's3_export',
  'sso',
  'audit_log_advanced',
  'alerts',
  'scheduled_reports',
  'custom_domain',
  'custom_roles',
  'scim',
  'live_replay',
] as const;
export type PremiumModule = (typeof PREMIUM_MODULES)[number];
export type PlanKey = 'free' | 'starter' | 'premium' | 'enterprise';
export type SoldPlan = Exclude<PlanKey, 'free'>;
/** A monthly quota at 80 % or more (the rule of the quota e-mails). */
export interface QuotaAlert { metric: 'events' | 'replay_sessions' | 'replay_bytes'; level: 80 | 100 }
export interface PendingChange { plan: PlanKey; seats: number | null; effectiveAt: string }
export interface Billing {
  enabled: boolean; status: string; plan: { id: string; name: string } | null; currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean; hasCustomer: boolean; plans: BillingPlan[];
  /** Hosted plan of the subscription; absent on older servers (then: free). */
  billingPlan?: PlanKey;
  /** Paid seats (Enterprise); null = no cap. */
  seats?: number | null; members?: number; invitations?: number; minSeats?: number;
  modules?: string[]; currency?: string | null; usage?: Partial<UsageCounters>; limits?: Limits; pendingChange?: PendingChange | null;
  /** Projects the plan includes; null = no limit, absent on older servers. `usage.projects` may be above it after a move to a smaller plan. */
  projectLimit?: number | null;
  /** Its current or next plan when the public catalog no longer lists it (price withdrawn); absent on older servers. */
  unlistedPlans?: CatalogPlan[];
  /** YYYY-MM of `usage`. */
  period?: string;
  /** Quotas at 80 % or more this month; absent on older servers. */
  alerts?: QuotaAlert[];
  /** Extra usage paid with credit points; null without self-serve billing, absent on older servers. */
  credits?: CreditsView | null;
}
export interface CreditRates { events_per_1000: number; replay_session: number; replay_100mb: number }
export interface CreditsView {
  enabled: boolean; balance: number;
  /** The plan allows credits (paid Premium or Enterprise). */ available: boolean;
  /** Usage beyond the quotas is accepted right now (on, available, balance above 0). */ usable: boolean;
  currency: string | null;
  /** `amount` in the smallest unit of `currency`; null when the pack has no price in it. */
  packs: { id: string; points: number; amount: number | null }[];
  rates: CreditRates | null; lastPackPoints: number | null;
  period: string; extra: Record<'events' | 'replay_sessions' | 'replay_bytes', number>; pointsThisPeriod: number;
}
export type LedgerKind = 'purchase' | 'usage' | 'refund' | 'grant';
export interface LedgerEntry {
  id: string; kind: LedgerKind; points: number; balanceAfter: number; period: string | null; createdAt: string; actor: 'user' | 'operator' | 'system';
  details: { pack?: string; reason?: string; events?: { units: number; points: number; amount: number }; replay_sessions?: { units: number; points: number; amount: number }; replay_bytes?: { units: number; points: number; amount: number } };
}
/** Amounts are in the smallest unit of the currency (cents for EUR, yen for JPY). `projects: null` = unlimited; a missing limit = unlimited. */
export interface CatalogPlan {
  key: PlanKey; name: string; limits: Limits; modules: string[]; projects: number | null;
  /** Modules the plan is sold with that have not shipped yet: shown as "coming soon", never granted. */
  upcoming?: string[];
  prices: Record<string, { unitAmount: number; interval: 'month'; perSeat?: boolean; minSeats?: number }>;
}
export interface BillingCatalog { enabled: boolean; defaultCurrency: string; currencies: string[]; plans: CatalogPlan[]; /** Stripe Tax on the payment pages; absent on older servers. */ taxEnabled?: boolean }
/** Order sent to checkout and to the subscription change. `seats` only for Enterprise. */
export interface BillingOrder { plan: SoldPlan; currency: string; seats?: number }

/** GET /organizations/:id/modules: which premium modules the organization can use (hosted plan or instance licence) and the licence state. */
export interface ModulesInfo { modules: Record<string, boolean>; license: { status: 'not_yet_valid' | 'active' | 'grace' | 'expired'; expiresAt: string | null } | null }


/** Organization > Export (module `s3_export`): the daily files sent to the organization's own bucket. The secret key is never sent back. */
export interface S3ExportView {
  configured: boolean; enabled?: boolean; endpoint?: string | null; region?: string; bucket?: string; prefix?: string; accessKeyHint?: string;
  includeSessions?: boolean; startDate?: string; cursorDate?: string | null; lastRunAt?: string | null; lastSuccessAt?: string | null;
  /** Short reason code of the last failure (endpoint_rejected, unreachable, access_denied, invalid_credentials, no_such_bucket, module_required, failed). */
  lastError?: string | null; running?: boolean;
}
export interface S3ExportInput {
  endpoint?: string; region: string; bucket: string; prefix?: string; accessKeyId?: string; secretAccessKey?: string;
  includeSessions?: boolean; enabled?: boolean; backfillDays?: number;
}
export type S3TestResult = { ok: true } | { ok: false; reason: string; field?: string };
/** Organization > SSO (admins read, owners change). The client secret is never sent back: only `hasSecret`. */
export interface SsoDnsRecord { type: 'TXT'; name: string; value: string }
export interface SsoDomain { domain: string; verified: boolean; ssoEnforced: boolean; dnsRecord: SsoDnsRecord | null }
export interface SsoConnection { issuer: string; clientId: string; enabled: boolean; hasSecret: boolean }
export interface SsoState { /** False: the module is not available; SSO still works as configured but its setup cannot be changed. Absent on an older server. */ moduleActive?: boolean; redirectUri?: string; connection: SsoConnection | null; domains: SsoDomain[] }
export interface SsoConnectionInput { issuer: string; clientId: string; clientSecret?: string; enabled: boolean }
/** SCIM provisioning (module `scim`). Group roles never include owner. */
export type ScimRole = 'viewer' | 'member' | 'admin';
export interface ScimToken { id: string; name: string; prefix: string; createdAt: string; lastUsedAt: string | null }
export interface ScimGroup { id: string; displayName: string; role: ScimRole | null; members: number }
export interface ScimActivity { id: string; ts: string; action: string; by: { kind: 'token' | 'user' | 'system'; name: string | null }; subject: string | null; detail?: { from: string | null; to: string | null } }
export interface ScimState {
  moduleActive: boolean; baseUrl: string; defaultRole: ScimRole; tokens: ScimToken[]; groups: ScimGroup[];
  users: { active: number; inactive: number }; activity: ScimActivity[];
}
/** Only the filters that are set: an empty field must not become `actor=`. */
export function auditParams(f: AuditFilters, extra: Record<string, string | number> = {}): URLSearchParams {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries({ ...f, ...extra })) if (v !== undefined && v !== '') p.set(k, String(v));
  return p;
}

/** An archive of the whole organization, ready to download. */
export interface OrgExport { id: string; bytes: number; createdAt: string }
/** `graceDays`: how long a deletion requested now would wait on this instance. */
export interface DeletionStatus { pending: boolean; requestedAt: string | null; scheduledAt: string | null; graceDays: number }

export interface AiUsageInfo { used: number; cap: number; period: string; resetsAt: string; configured: boolean }

@Injectable({ providedIn: 'root' })
export class OrganizationApi {
  private readonly http = inject(HttpClient);
  private readonly u = (id: string, path = '') => apiUrl(`/organizations/${seg(id)}${path}`);
  get(id: string) { return this.http.get<OrgDetail>(this.u(id)); }
  /** Module ai_replay: AI summaries used this month against the operator's monthly cap (402 without the module). */
  aiUsage(id: string) { return this.http.get<AiUsageInfo>(this.u(id, '/ai-summaries')); }
  create(name: string) { return this.http.post<{ id: string; name: string }>(apiUrl('/organizations'), { name }); }
  rename(id: string, name: string) { return this.http.patch(this.u(id), { name }); }
  members(id: string) { return this.http.get<Member[]>(this.u(id, '/members')); }
  setRole(id: string, userId: string, role: Role) { return this.http.patch(this.u(id, `/members/${seg(userId)}`), { role }); }
  leave(id: string) { return this.http.post<void>(this.u(id, '/leave'), {}); }
  removeMember(id: string, userId: string) { return this.http.delete<void>(this.u(id, `/members/${seg(userId)}`)); }
  invitations(id: string) { return this.http.get<Invitation[]>(this.u(id, '/invitations')); }
  customRoles(id: string) { return this.http.get<CustomRolesInfo>(this.u(id, '/custom-roles')); }
  createCustomRole(id: string, body: CustomRoleInput) { return this.http.post<CustomRole>(this.u(id, '/custom-roles'), body); }
  updateCustomRole(id: string, roleId: string, body: Partial<CustomRoleInput>) { return this.http.patch<CustomRole>(this.u(id, `/custom-roles/${seg(roleId)}`), body); }
  /** `replaceWith`: a built-in role (viewer, member, admin) or the id of another custom role; required when the role is in use (409 otherwise). */
  deleteCustomRole(id: string, roleId: string, replaceWith?: string) { return this.http.delete<void>(this.u(id, `/custom-roles/${seg(roleId)}`), { params: replaceWith ? { replaceWith } : {} }); }
  /** null takes the custom role away: the member keeps its base as a built-in role. */
  assignCustomRole(id: string, userId: string, customRoleId: string | null) { return this.http.put<unknown>(this.u(id, `/members/${seg(userId)}/custom-role`), { customRoleId }); }
  invite(id: string, email: string, role: Role) { return this.http.post<Invitation & InvitationLink>(this.u(id, '/invitations'), { email, role }); }
  revokeInvitation(id: string, invId: string) { return this.http.delete<void>(this.u(id, `/invitations/${seg(invId)}`)); }
  resendInvitation(id: string, invId: string) { return this.http.post<InvitationLink>(this.u(id, `/invitations/${seg(invId)}/resend`), {}); }
  usage(id: string) { return this.http.get<Usage>(this.u(id, '/usage')); }
  /** Which premium modules this organization has (the same answer the server's guards use), and the licence state. */
  modules(id: string) { return this.http.get<ModulesInfo>(this.u(id, '/modules')); }
  billing(id: string) { return this.http.get<Billing>(this.u(id, '/billing')); }
  billingCatalog() { return this.http.get<BillingCatalog>(apiUrl('/billing/catalog')); }
  checkout(id: string, order: BillingOrder) { return this.http.post<{ url: string }>(this.u(id, '/billing/checkout'), order); }
  updateSubscription(id: string, order: BillingOrder) { return this.http.patch<{ url?: string }>(this.u(id, '/billing/subscription'), order); }
  billingPortal(id: string) { return this.http.post<{ url: string }>(this.u(id, '/billing/portal'), {}); }
  setCredits(id: string, enabled: boolean) { return this.http.put<CreditsView>(this.u(id, '/billing/credits'), { enabled }); }
  buyCredits(id: string, pack: string) { return this.http.post<{ url: string }>(this.u(id, '/billing/credits/checkout'), { pack }); }
  creditLedger(id: string, cursor?: string | null) { return this.http.get<{ items: LedgerEntry[]; nextCursor: string | null }>(this.u(id, '/billing/credits/ledger'), { params: cursor ? { cursor } : {} }); }
  /** Answers once the archive is written: minutes for a large organization. */
  createExport(id: string) { return this.http.post<{ id: string; bytes: number; eventsTruncated?: boolean }>(this.u(id, '/export'), {}); }
  exports(id: string) { return this.http.get<OrgExport[]>(this.u(id, '/exports')); }
  /** A plain link: the browser downloads the stream with the session cookie. */
  exportUrl(id: string, exportId: string) { return this.u(id, `/exports/${seg(exportId)}`); }
  deletion(id: string) { return this.http.get<DeletionStatus>(this.u(id, '/deletion')); }
  requestDeletion(id: string) { return this.http.post<Omit<DeletionStatus, 'graceDays'>>(this.u(id, '/deletion'), {}); }
  cancelDeletion(id: string) { return this.http.delete<void>(this.u(id, '/deletion')); }
  s3Export(id: string) { return this.http.get<S3ExportView>(this.u(id, '/s3-export')); }
  saveS3Export(id: string, body: S3ExportInput) { return this.http.put<S3ExportView>(this.u(id, '/s3-export'), body); }
  testS3Export(id: string, body: S3ExportInput) { return this.http.post<S3TestResult>(this.u(id, '/s3-export/test'), body); }
  runS3Export(id: string) { return this.http.post<{ started: boolean }>(this.u(id, '/s3-export/run'), {}); }
  removeS3Export(id: string) { return this.http.delete<S3ExportView>(this.u(id, '/s3-export')); }
  sso(id: string) { return this.http.get<SsoState>(this.u(id, '/sso')); }
  setSso(id: string, body: SsoConnectionInput) { return this.http.put<SsoConnection>(this.u(id, '/sso'), body); }
  removeSso(id: string) { return this.http.delete<void>(this.u(id, '/sso')); }
  addSsoDomain(id: string, domain: string) { return this.http.post<{ domain: string; verified: boolean; dnsRecord: SsoDnsRecord }>(this.u(id, '/sso/domains'), { domain }); }
  verifySsoDomain(id: string, domain: string) { return this.http.post<{ domain: string; verified: boolean }>(this.u(id, `/sso/domains/${seg(domain)}/verify`), {}); }
  enforceSsoDomain(id: string, domain: string, ssoEnforced: boolean) { return this.http.patch<{ domain: string; ssoEnforced: boolean }>(this.u(id, `/sso/domains/${seg(domain)}`), { ssoEnforced }); }
  removeSsoDomain(id: string, domain: string) { return this.http.delete<void>(this.u(id, `/sso/domains/${seg(domain)}`)); }
  scim(id: string) { return this.http.get<ScimState>(this.u(id, '/scim')); }
  createScimToken(id: string, name: string) { return this.http.post<ScimToken & { token: string }>(this.u(id, '/scim/tokens'), { name }); }
  revokeScimToken(id: string, tokenId: string) { return this.http.delete<void>(this.u(id, `/scim/tokens/${seg(tokenId)}`)); }
  setScimDefaultRole(id: string, defaultRole: ScimRole) { return this.http.patch<{ defaultRole: ScimRole }>(this.u(id, '/scim/settings'), { defaultRole }); }
  setScimGroupRole(id: string, groupId: string, role: ScimRole | null) { return this.http.patch<{ id: string; role: ScimRole | null }>(this.u(id, `/scim/groups/${seg(groupId)}`), { role }); }
  /** Advanced audit log (module `audit_log_advanced`). */
  auditSearch(id: string, f: AuditFilters, cursor?: string, limit = 100) { return this.http.get<AuditSearchPage>(this.u(id, '/audit/search'), { params: Object.fromEntries(auditParams(f, { limit, ...(cursor ? { cursor } : {}) })) }); }
  auditRetention(id: string) { return this.http.get<AuditRetention>(this.u(id, '/audit/retention')); }
  /** A plain link: the browser downloads the stream with the session cookie. */
  auditExportUrl(id: string, f: AuditFilters, format: AuditExportFormat) { return this.u(id, `/audit/export?${auditParams(f, { format }).toString()}`); }
  /** One page of the audit log; `nextCursor` (the X-Next-Cursor header) is null on the last page. */
  async audit(id: string, limit = 200, cursor?: string | null): Promise<{ items: AuditEntry[]; nextCursor: string | null }> {
    const res = await firstValueFrom(this.http.get<AuditEntry[]>(this.u(id, '/audit'), { params: { limit, ...(cursor ? { cursor } : {}) }, observe: 'response' }));
    return { items: res.body ?? [], nextCursor: res.headers.get('X-Next-Cursor') };
  }
}
