import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { apiUrl, seg } from '../../core/api';
import { Role } from '../../core/models';

/** Mirrors apps/server/src/auth/scopes.ts: `read`/`write` cover every area, `<area>:read|write` one area only. */
export const SCOPE_AREAS = ['analytics', 'flags', 'experiments', 'errors', 'sessions', 'cohorts', 'dashboards'] as const;
export type Scope = 'read' | 'write' | 'export' | 'sourcemaps' | `${(typeof SCOPE_AREAS)[number]}:${'read' | 'write'}`;
export const SCOPES: Scope[] = ['read', 'write', 'export', 'sourcemaps'];
export interface ApiKey { id: string; name: string; prefix: string; scopes: Scope[]; createdAt: string; lastUsedAt: string | null; revokedAt: string | null }
export type NewApiKey = ApiKey & { secret: string };
export interface McpSettings { mcpEnabled: boolean; mcpTools: string[]; mcpWrite: boolean; url: string; catalog: { name: string; write: boolean; optIn?: boolean }[] }
export type McpPatch = Partial<Pick<McpSettings, 'mcpEnabled' | 'mcpTools' | 'mcpWrite'>>;
export interface ProjectMember { userId: string; email: string; name: string | null; role: Exclude<Role, 'owner'> }

@Injectable({ providedIn: 'root' })
export class SettingsApi {
  private readonly http = inject(HttpClient);
  private readonly p = (id: string, path: string) => apiUrl(`/projects/${seg(id)}${path}`);
  snippet(id: string) { return this.http.get<{ publicKey: string; host: string }>(this.p(id, '/snippet')); }
  events(id: string) { return this.http.get<unknown>(this.p(id, '/events'), { params: { limit: 1 } }); }
  keys(id: string) { return this.http.get<ApiKey[]>(this.p(id, '/api-keys')); }
  createKey(id: string, name: string, scopes: Scope[]) { return this.http.post<NewApiKey>(this.p(id, '/api-keys'), { name, scopes }); }
  rotateKey(id: string, keyId: string) { return this.http.post<NewApiKey>(this.p(id, `/api-keys/${seg(keyId)}/rotate`), {}); }
  revokeKey(id: string, keyId: string) { return this.http.delete<void>(this.p(id, `/api-keys/${seg(keyId)}`)); }
  members(id: string) { return this.http.get<ProjectMember[]>(this.p(id, '/members')); }
  setMember(id: string, userId: string, role: ProjectMember['role']) { return this.http.put<void>(this.p(id, `/members/${seg(userId)}`), { role }); }
  removeMember(id: string, userId: string) { return this.http.delete<void>(this.p(id, `/members/${seg(userId)}`)); }
  mcp(id: string) { return this.http.get<McpSettings>(this.p(id, '/mcp')); }
  setMcp(id: string, patch: McpPatch) { return this.http.put<McpSettings>(this.p(id, '/mcp'), patch); }
  deleteProject(id: string) { return this.http.delete<void>(this.p(id, '')); }
}
