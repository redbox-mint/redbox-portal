function ownField(value: unknown, key: string): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, key)) return undefined;
  return Reflect.get(value, key);
}

/** Only an explicit, exact match exempts the candidate field from restoration. */
export function hasFieldEditPermission(user: unknown, options: unknown): boolean {
  const username = ownField(options, 'userWithPermissionToEdit');
  if (typeof username === 'string' && username.trim() && ownField(user, 'username') === username) return true;

  const role = ownField(options, 'roleEditPermission');
  if (typeof role !== 'string' || !role.trim()) return false;
  const roles = ownField(user, 'roles');
  if (!Array.isArray(roles)) return false;
  for (let i = 0; i < roles.length; i++) {
    if (Object.hasOwn(roles, i) && ownField(roles[i], 'name') === role) return true;
  }
  return false;
}
