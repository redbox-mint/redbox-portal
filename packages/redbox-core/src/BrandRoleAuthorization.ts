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

export function hasBrandRole(
  brand: BrandingModel,
  user: { roles?: unknown } | null | undefined,
  allowedRoles?: readonly string[],
  resolveRole: BrandRoleLookup = (activeBrand, name) => RolesService.getRole(activeBrand, name)
): boolean {
  if (allowedRoles == null) return true;
  if (!Array.isArray(allowedRoles) || !brand?.id || !isRoleId(brand.id) || !Array.isArray(user?.roles)) return false;
  const actorRoles: unknown[] = user.roles;
  return allowedRoles.some(name => {
    if (typeof name !== 'string' || !name.trim()) return false;
    const id = resolveRole(brand, name)?.id;
    return !!id && isRoleId(id) && actorRoles.some(role =>
      role && typeof role === 'object' && !Array.isArray(role) && 'id' in role && role.id === id
    );
  });
}
