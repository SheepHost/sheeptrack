/**
 * Scopes of a private API key (sk_…).
 *  - `read` / `write` are wildcards: every resource, as before resource scopes existed.
 *  - `<resource>:read` / `<resource>:write` grant one area only. Neither implies the other.
 *  - `export` and `sourcemaps` are standalone and exact. A route opts in to a standalone scope with @AlsoScope (cohort members CSV: `export`).
 *  - `project` is read only: the project's own settings can be changed by admins only, never by a key.
 * The resource of a route comes from @Resource(); routes without one (project settings, keys, members…) only accept the wildcards.
 */
export const RESOURCES = ['analytics', 'flags', 'experiments', 'errors', 'sessions', 'cohorts', 'dashboards', 'sharing'] as const;
/** Areas a key can only read. */
export const READ_ONLY_RESOURCES = ['project'] as const;
export type Resource = (typeof RESOURCES)[number] | (typeof READ_ONLY_RESOURCES)[number];

export const BASE_SCOPES = ['read', 'write', 'export', 'sourcemaps'] as const;
export const RESOURCE_SCOPES = [...RESOURCES.flatMap((r) => [`${r}:read`, `${r}:write`]), ...READ_ONLY_RESOURCES.map((r) => `${r}:read`)];
export const API_KEY_SCOPES: readonly string[] = [...BASE_SCOPES, ...RESOURCE_SCOPES];

/** '*' as resource: the route accepts a key holding a read or write scope for any area (the MCP endpoint, which filters tools itself). */
export const ANY_RESOURCE = '*';

/** Does a key with `scopes` hold `need` ('read', 'write', 'sourcemaps'…), for `resource` when the route has one? */
export function hasScope(scopes: readonly string[] | undefined, need: string, resource?: string): boolean {
  if (!scopes) return false;
  if (scopes.includes(need)) return true;
  if (!resource || (need !== 'read' && need !== 'write')) return false;
  // Any area: a `:write` scope (or the `write` wildcard) is enough for read (a write-only key may open /mcp), but `:read` never counts as write.
  if (resource === ANY_RESOURCE) return scopes.some((s) => s.endsWith(':write') || s === 'write' || (need === 'read' && s.endsWith(':read')));
  return scopes.includes(`${resource}:${need}`);
}

/** A key that can change anything acts as a member; read-only keys act as viewers. */
export const canWrite = (scopes: readonly string[] | undefined): boolean => !!scopes?.some((s) => s === 'write' || s.endsWith(':write'));

/** What to tell a client that lacks a scope: the narrow form and the wildcard that would also do, quoted. */
export function missingScope(need: string, resource?: string): string {
  return resource && resource !== ANY_RESOURCE && (need === 'read' || need === 'write') ? `"${resource}:${need}" (or "${need}")` : `"${need}"`;
}
