import type { BrandingModel } from './model/storage/BrandingModel';

/** Names of the user's roles that belong to `brand`; roles held in other brands are ignored. */
export function brandRoleNames(brand: { id?: unknown } | null | undefined, user: { roles?: unknown } | null | undefined): string[] {
  const brandId = typeof brand?.id === 'string' || typeof brand?.id === 'number' ? String(brand.id) : '';
  if (!brandId || !Array.isArray(user?.roles)) return [];
  return (user.roles as unknown[]).flatMap(role => {
    if (!role || typeof role !== 'object') return [];
    const { branding, name } = role as { branding?: unknown; name?: unknown };
    const roleBrandId = branding && typeof branding === 'object' ? (branding as { id?: unknown }).id : branding;
    const sameBrand = (typeof roleBrandId === 'string' || typeof roleBrandId === 'number') && String(roleBrandId) === brandId;
    return sameBrand && typeof name === 'string' && name ? [name] : [];
  });
}

export type BrandRoleLookup = (brand: BrandingModel, name: string) => { id?: string | number } | null | undefined;

export function isRoleId(value: unknown): value is string | number {
  return typeof value === 'string' ? value.trim().length > 0 : typeof value === 'number' && Number.isFinite(value);
}

/** Keep getter-backed memberships stable across grant names without reading unused rows. */
export function actorRoleIdReader() {
  const ids = new Map<object, unknown>();
  return (role: unknown): unknown => {
    if (!role || typeof role !== 'object' || Array.isArray(role) || !('id' in role)) return undefined;
    if (!ids.has(role)) ids.set(role, role.id);
    return ids.get(role);
  };
}

export function hasBrandRole(
  brand: BrandingModel,
  user: { roles?: unknown } | null | undefined,
  allowedRoles?: readonly string[],
  resolveRole: BrandRoleLookup = (activeBrand, name) => RolesService.getRole(activeBrand, name)
): boolean {
  if (allowedRoles == null) return true;
  const brandId = brand?.id;
  if (!Array.isArray(allowedRoles) || !brandId || !isRoleId(brandId)) return false;
  const actorRoles = user?.roles;
  if (!Array.isArray(actorRoles)) return false;
  const actorRoleId = actorRoleIdReader();
  return allowedRoles.some(name => {
    if (typeof name !== 'string' || !name.trim()) return false;
    const id = resolveRole(brand, name)?.id;
    return !!id && isRoleId(id) && actorRoles.some(role => actorRoleId(role) === id);
  });
}
