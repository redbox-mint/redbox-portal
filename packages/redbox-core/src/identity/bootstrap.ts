import { createHash } from 'node:crypto';
import { missingLibrarianMetadata } from '../authorization/librarianMetadata';
import type { IdentityRepositories, IdentityRows } from '../persistence/identity/IdentityRepositories';

interface BootstrapAuth {
  readonly local?: {
    readonly usernameField?: string;
    readonly passwordField?: string;
    readonly default?: {
      readonly adminUser?: string;
      readonly adminPw?: string;
      readonly email?: string;
      readonly token?: string;
    };
  };
}

export interface BootstrapRole {
  readonly id: string;
  readonly name: string;
}

function validRoleId(id: unknown): id is string {
  return typeof id === 'string' && /^[a-f\d]{24}$/i.test(id);
}

/**
 * Seed once, after the selected roles are loaded. Existing credentials and role
 * assignments belong to the operator; startup never resets or expands them.
 * The repository hashes credentials and owns the single membership relation.
 */
export async function bootstrapDefaultAdministrator(input: {
  readonly repository: IdentityRepositories;
  readonly auth: BootstrapAuth;
  readonly roles: readonly BootstrapRole[];
  readonly administrator: BootstrapRole;
}): Promise<IdentityRows['user']> {
  const config = input.auth.local;
  const username = config?.default?.adminUser;
  if (!username?.trim()) throw new Error('Default administrator username is required for identity bootstrap.');
  // Array.from visits sparse slots so missing entries fail before the first write.
  const roleIds = Array.from(input.roles, role => {
    if (!validRoleId(role?.id)) throw new Error('Selected bootstrap roles require valid role IDs.');
    return role.id;
  });
  if (!roleIds.includes(input.administrator.id))
    throw new Error('Default administrator role must belong to the selected bootstrap roles.');
  // Form field names describe incoming requests. Prisma identifies and hashes
  // only canonical fields, so never use form keys as persistence keys.
  const existing = await input.repository.one('user', { username });
  if (existing) {
    // A matching name alone must never turn an unrelated account into an admin.
    const member = await input.repository.one('role', { id: input.administrator.id }, { populate: ['users'] });
    if (
      !member?.users?.some(user => typeof user === 'object' && user !== null && 'id' in user && user.id === existing.id)
    )
      throw new Error('Default administrator account exists without its administrator role; reconcile before startup.');
    return existing;
  }
  if (!config?.default?.adminPw)
    throw new Error('Default administrator password is required when creating a new account.');
  if (!config.default.email?.trim())
    throw new Error('Default administrator email is required when creating a new account.');
  const user = await input.repository.create('user', {
    type: 'local',
    name: 'Local Admin',
    username,
    password: config.default.adminPw,
    email: config.default.email,
    ...(config.default.token ? { token: createHash('sha256').update(config.default.token).digest('base64') } : {}),
  });
  // addMemberships writes both sides through the canonical repository relation.
  // Await it: readiness must not race a returned/unsubscribed Observable.
  await input.repository.addMemberships('user', user.id, [...new Set(roleIds.map(id => id.toLowerCase()))]);
  return user;
}

export interface BootstrapPathRule {
  readonly path: string;
  readonly role: string;
  readonly can_read?: boolean;
  readonly can_update?: boolean;
}

/** Preserve stored policy. Configuration is a seed, never a mutable role-ID cache. */
export async function bootstrapPathRules(input: {
  readonly repository: Pick<IdentityRepositories, 'create'>;
  readonly brandId: string;
  readonly rules: readonly BootstrapPathRule[];
  readRules(): Promise<readonly unknown[]>;
  roleId(name: string): string | undefined;
}): Promise<void> {
  const stored = await input.readRules();
  if (!Array.isArray(stored)) throw new Error('Expected an array of path rules.');
  if (stored.length) {
    const grant = missingLibrarianMetadata(stored, input.rules, input.brandId, name => input.roleId(name), validRoleId);
    if (grant) await input.repository.create('pathrule', grant);
    return;
  }
  const rules = Array.from(input.rules, rule => {
    const role = rule && input.roleId(rule.role);
    if (!validRoleId(role)) throw new Error('Path rule bootstrap references an unavailable role.');
    return { ...rule, role, branding: input.brandId };
  });
  // Resolve every role before the first write. Like the existing bootstrap,
  // this is not transactional: a database failure requires checkpoint recovery.
  for (const rule of rules) await input.repository.create('pathrule', rule);
}
