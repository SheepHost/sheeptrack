import { HttpErrorResponse } from '@angular/common/http';
import { Capability, ROLE_RANK, Role } from '../../core/models';
import { CapabilityInfo, CustomRole, CustomRoleBase, RoleInUse } from './organization.api';

export const CUSTOM_ROLE_BASES: CustomRoleBase[] = ['viewer', 'member', 'admin'];
export const BUILT_IN_ROLES: Role[] = ['owner', 'admin', 'member', 'viewer'];
export const isBuiltIn = (v: string): v is Role => (BUILT_IN_ROLES as string[]).includes(v);

/** Capabilities the base role reaches: only those can be kept or removed (the others are out of the base role already). */
export const capsOfBase = (catalog: CapabilityInfo[], base: CustomRoleBase): CapabilityInfo[] =>
  catalog.filter((c) => ROLE_RANK[base] >= ROLE_RANK[c.minRole]);

/**
 * What to send as `removed`: the unticked capabilities of the base, plus the locked ones. Capabilities above the base are left out: the
 * server ignores them, and a later change of base then starts from "kept", as the editor shows.
 */
export function removedFor(catalog: CapabilityInfo[], base: CustomRoleBase, unticked: ReadonlySet<Capability>): Capability[] {
  return capsOfBase(catalog, base).filter((c) => c.locked || unticked.has(c.key)).map((c) => c.key);
}

/** Capabilities of its base that a role really takes away (the locked ones included), in catalogue order. */
export const removedOf = (catalog: CapabilityInfo[], r: Pick<CustomRole, 'baseRole' | 'removed'>): Capability[] =>
  capsOfBase(catalog, r.baseRole).filter((c) => c.locked || r.removed.includes(c.key)).map((c) => c.key);

/** Message key for a refused create, edit, delete or assignment. */
export function roleErrorKey(e: unknown): string {
  if (!(e instanceof HttpErrorResponse)) return 'roles.failed';
  const msg = String(e.error?.message ?? '');
  if (e.status === 402) return 'roles.moduleOff';
  if (e.status === 409 && e.error?.error === 'role_in_use') return 'roles.inUseNow';
  if (e.status === 409 && /name/i.test(msg)) return 'roles.nameTaken';
  if (e.status === 409 && /at most/i.test(msg)) return 'roles.tooMany';
  if (e.status === 409 && /owner/i.test(msg)) return 'roles.ownerNever';
  if (e.status === 400 && /built-in/i.test(msg)) return 'roles.nameBuiltIn';
  if (e.status === 400) return 'roles.invalid';
  if (e.status === 403) return 'roles.forbidden';
  if (e.status === 404) return 'roles.gone';
  return 'roles.failed';
}

/** The 409 body of a delete while the role is in use, else null. */
export const inUse = (e: unknown): RoleInUse | null =>
  e instanceof HttpErrorResponse && e.status === 409 && e.error?.error === 'role_in_use' ? (e.error as RoleInUse) : null;
