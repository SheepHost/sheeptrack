import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { apiUrl, seg } from '../../core/api';
import { Role } from '../../core/models';

/** Mirrors apps/server/src/auth/scopes.ts: `read`/`write` cover every area, `<area>:read|write` one area only. */
export const SCOPE_AREAS = ['analytics', 'flags', 'experiments', 'errors', 'sessions', 'cohorts', 'dashboards', 'sharing', 'project'] as const;
/** Areas a key can only read (the project's settings change through an admin session, never through a key). */
export const READ_ONLY_AREAS: readonly (typeof SCOPE_AREAS)[number][] = ['project'];
export type Scope = 'read' | 'write' | 'export' | 'sourcemaps' | `${Exclude<(typeof SCOPE_AREAS)[number], 'project'>}:${'read' | 'write'}` | 'project:read';
export const SCOPES: Scope[] = ['read', 'write', 'export', 'sourcemaps'];
export interface ApiKey { id: string; name: string; prefix: string; scopes: Scope[]; createdAt: string; lastUsedAt: string | null; revokedAt: string | null }
export type NewApiKey = ApiKey & { secret: string };
export interface McpSettings { mcpEnabled: boolean; mcpTools: string[]; mcpWrite: boolean; url: string; catalog: { name: string; write: boolean; optIn?: boolean }[] }
export type McpPatch = Partial<Pick<McpSettings, 'mcpEnabled' | 'mcpTools' | 'mcpWrite'>>;
/** GET/PUT /projects/:id/github (admin): never the token, only its last 4 characters; the webhook secret is for the admin to paste in GitHub. */
export interface GithubSettings {
  repo: string | null; htmlUrl: string | null; private: boolean | null; tokenHint: string | null; webhookUrl: string; webhookSecret: string | null;
  sourceRoot: string; tagPrefix: string; autoIssues: boolean; autoThreshold: number; autoSince: string | null;
  lastError: string | null; pausedUntil: string | null; lastWebhookAt: string | null;
}
export interface GithubSettingsInput { repo: string; token?: string; sourceRoot?: string; tagPrefix?: string; autoIssues?: boolean; autoThreshold?: number }
/** GET /projects/:id/share-links: never the token (it is shown once, at creation). `mine`: created by the caller. */
export interface ShareLink {
  id: string; targetKind: 'replay' | 'project'; targetId: string | null; createdAt: string; expiresAt: string | null; revokedAt: string | null;
  status: 'active' | 'expired' | 'revoked'; mine: boolean;
  /** Asks for a password before showing anything (absent from older servers). */
  hasPassword?: boolean;
}
export interface PersonHit { distinctId: string; email: string | null; firstSeen: string; lastSeen: string }
export interface PersonSearch { items: PersonHit[]; truncated: boolean }
export interface PersonErasure { identities: number; events: number; sessions: number; replayChunks: number; persons: number; identityLinks: number; cohortMembers: number; blobs: number }
export interface PublicKeyRotation { publicKey: string; previousPublicKey: string | null; previousKeyExpiresAt: string | null }
export interface ProjectMember { userId: string; email: string; name: string | null; role: Exclude<Role, 'owner'>; /** Custom role on this project (module custom_roles). */ customRoleId?: string | null }

export type CustomDomainStatus = 'pending_dns' | 'waiting_operator' | 'cert_pending' | 'active' | 'error';
export interface DnsRecord { type: 'CNAME' | 'TXT'; name: string; value: string }
export interface CustomDomain {
  id: string; hostname: string; displayName: string; status: CustomDomainStatus; lastError: string | null; lastErrorDetail: string | null;
  verifiedAt: string | null; activatedAt: string | null; lastCheckedAt: string | null; nextCheckAt: string; createdAt: string; url: string; records: DnsRecord[];
}
/** GET /projects/:id/custom-domains (paid module custom_domain). `mode`: whether the instance registers hostnames in its proxy itself. */
export interface CustomDomainView {
  tenancy: 'single' | 'multi'; mode: 'dokploy' | 'manual'; needsRedeploy: boolean; target: string; moduleActive: boolean;
  graceEndsAt: string | null; max: number; domains: CustomDomain[];
}

@Injectable({ providedIn: 'root' })
export class SettingsApi {
  private readonly http = inject(HttpClient);
  private readonly p = (id: string, path: string) => apiUrl(`/projects/${seg(id)}${path}`);
  /** `host`: where the SDK sends (the custom tracking domain when one is active); `instanceHost`: this instance (llms.txt, dashboard). */
  snippet(id: string) { return this.http.get<{ publicKey: string; host: string; instanceHost?: string }>(this.p(id, '/snippet')); }
  customDomains(id: string) { return this.http.get<CustomDomainView>(this.p(id, '/custom-domains')); }
  addCustomDomain(id: string, hostname: string) { return this.http.post<CustomDomain>(this.p(id, '/custom-domains'), { hostname }); }
  checkCustomDomain(id: string, domainId: string) { return this.http.post<CustomDomain>(this.p(id, `/custom-domains/${seg(domainId)}/check`), {}); }
  removeCustomDomain(id: string, domainId: string) { return this.http.delete<{ removed: boolean }>(this.p(id, `/custom-domains/${seg(domainId)}`)); }
  /** Did anything arrive in the last 30 days (the default period of `events`)? Readable without view_personal_data, unlike the events themselves. */
  eventNames(id: string) { return this.http.get<unknown>(this.p(id, '/events/names'), { params: { dateFrom: new Date(Date.now() - 30 * 86_400_000).toISOString() } }); }
  events(id: string) { return this.http.get<unknown>(this.p(id, '/events'), { params: { limit: 1 } }); }
  keys(id: string) { return this.http.get<ApiKey[]>(this.p(id, '/api-keys')); }
  createKey(id: string, name: string, scopes: Scope[]) { return this.http.post<NewApiKey>(this.p(id, '/api-keys'), { name, scopes }); }
  rotateKey(id: string, keyId: string) { return this.http.post<NewApiKey>(this.p(id, `/api-keys/${seg(keyId)}/rotate`), {}); }
  revokeKey(id: string, keyId: string) { return this.http.delete<void>(this.p(id, `/api-keys/${seg(keyId)}`)); }
  shareLinks(id: string) { return this.http.get<ShareLink[]>(this.p(id, '/share-links')); }
  revokeShareLink(id: string, linkId: string) { return this.http.delete<void>(this.p(id, `/share-links/${seg(linkId)}`)); }
  rotatePublicKey(id: string, overlapDays: number) { return this.http.post<PublicKeyRotation>(this.p(id, '/rotate-public-key'), { overlapDays }); }
  dropPreviousPublicKey(id: string) { return this.http.delete<void>(this.p(id, '/previous-public-key')); }
  searchPersons(id: string, q: string) { return this.http.get<PersonSearch>(this.p(id, '/persons'), { params: { q } }); }
  exportPerson(id: string, distinctId: string) { return this.http.get<unknown>(this.p(id, '/persons/' + seg(distinctId) + '/export')); }
  erasePerson(id: string, distinctId: string) { return this.http.delete<PersonErasure>(this.p(id, '/persons/' + seg(distinctId))); }
  members(id: string) { return this.http.get<ProjectMember[]>(this.p(id, '/members')); }
  setMember(id: string, userId: string, role: ProjectMember['role']) { return this.http.put<void>(this.p(id, `/members/${seg(userId)}`), { role }); }
  removeMember(id: string, userId: string) { return this.http.delete<void>(this.p(id, `/members/${seg(userId)}`)); }
  /** A custom role on this project: replaces the organization role there (module custom_roles). */
  setMemberCustomRole(id: string, userId: string, customRoleId: string) { return this.http.put<unknown>(this.p(id, `/members/${seg(userId)}/custom-role`), { customRoleId }); }
  mcp(id: string) { return this.http.get<McpSettings>(this.p(id, '/mcp')); }
  setMcp(id: string, patch: McpPatch) { return this.http.put<McpSettings>(this.p(id, '/mcp'), patch); }
  deleteProject(id: string) { return this.http.delete<void>(this.p(id, '')); }
  github(id: string) { return this.http.get<GithubSettings>(this.p(id, '/github')); }
  setGithub(id: string, body: GithubSettingsInput) { return this.http.put<GithubSettings>(this.p(id, '/github'), body); }
  deleteGithub(id: string) { return this.http.delete<void>(this.p(id, '/github')); }
}
