import type { BrandingModel } from './model/storage/BrandingModel.js';
import type { RecordRoleLookup } from './records/access.js';

/** Names of the user's roles that belong to `brand`; roles held in other brands are ignored. */
export function brandRoleNames(
  brand: { id?: unknown; roles?: readonly { id: string; name: string }[] } | null | undefined,
  user: { roles?: unknown } | null | undefined
): string[] {
  const brandId = typeof brand?.id === 'string' || typeof brand?.id === 'number' ? String(brand.id) : '';
  if (!brandId || !Array.isArray(user?.roles)) return [];
  return (user.roles as unknown[]).flatMap(role => {
    if (!role || typeof role !== 'object') return [];
    const {
      branding,
      brandId: scope,
      name,
      id,
    } = role as { branding?: unknown; brandId?: unknown; name?: unknown; id?: unknown };
    // Native HTTP actors carry brandId. Schema callers can carry just a canonical role ID.
    if (branding == null && scope == null && id && brand?.roles?.some(r => r.id === id && r.name === name))
      return typeof name === 'string' && name ? [name] : [];
    const roleBrandId =
      branding && typeof branding === 'object' ? (branding as { id?: unknown }).id : (branding ?? scope);
    const sameBrand =
      (typeof roleBrandId === 'string' || typeof roleBrandId === 'number') && String(roleBrandId) === brandId;
    return sameBrand && typeof name === 'string' && name ? [name] : [];
  });
}

export function hasBrandRole(
  brand: BrandingModel,
  user: { roles?: unknown } | null | undefined,
  allowedRoles?: readonly string[],
  lookup: RecordRoleLookup = (active, name) => active.roles?.find(role => role.name === name)
): boolean {
  if (allowedRoles == null) return true;
  if (!Array.isArray(allowedRoles) || !brand?.id || !Array.isArray(user?.roles)) return false;
  const actorRoles: unknown[] = user.roles;
  return allowedRoles.some(name => {
    const id = lookup(brand, name)?.id;
    return !!id && actorRoles.some(role => role && typeof role === 'object' && 'id' in role && role.id === id);
  });
}
