import get from 'lodash/get';
import { hasBrandRole, type BrandRoleLookup } from '../BrandRoleAuthorization';
import type { BrandingModel } from '../model/storage/BrandingModel';
import { canonicalBrandRole, recordHasAccess } from '../reporting/authorization';

type AnyRecord = Record<string, unknown>;
export type RecordRoleLookup = BrandRoleLookup;

export function hasViewAccess(
  brand: unknown,
  user: AnyRecord,
  roles: object[],
  record: AnyRecord,
  getRole: RecordRoleLookup = canonicalBrandRole
): boolean {
  return recordHasAccess(brand as BrandingModel, user?.username, roles, record, false, getRole);
}

export function hasEditAccess(
  brand: unknown,
  user: AnyRecord,
  roles: AnyRecord[],
  record: AnyRecord,
  getRole: RecordRoleLookup = canonicalBrandRole
): boolean {
  return recordHasAccess(brand as BrandingModel, user?.username, roles, record, true, getRole);
}

export function hasTransitionRoleAuthorization(
  step: unknown,
  user: AnyRecord | null | undefined,
  brand: BrandingModel,
  getRole: RecordRoleLookup = canonicalBrandRole
): boolean {
  const configured: unknown = get(step, 'config.authorization.transitionRoles');
  if (configured == null) return true;
  if (!Array.isArray(configured)) return false;
  // Only transitions treat an empty list as unrestricted.
  if (!configured.length) return true;
  const names: string[] = [];
  for (const name of configured) {
    if (typeof name !== 'string' || !name.trim()) return false;
    names.push(name);
  }
  return hasBrandRole(brand, user, names, getRole);
}
