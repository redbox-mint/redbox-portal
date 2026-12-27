import { PersistenceError } from '../../persistence/errors';
import { adminUserListQuery, roleDescriptionBody } from '../../api-routes/groups/admin-users';
import { validateApiRouteRequest } from '../../api-routes/validation';
import type { PathRules } from '../../authorization/PathRules';
import type { Services as Roles } from '../../identity/Roles';
import { unlinked, type Services as Users } from '../../identity/Users';
import type { BrandingModel } from '../../model/storage/BrandingModel';
import { RoleModel } from '../../model/storage/RoleModel';
import type { IdentityRepositories } from '../../persistence/identity/IdentityRepositories';
import type { ApiRouteDefinition } from '../../api-routes/types';
import { referenceData, referenceErrors, referenceValue, type ReferenceRequest } from './reference';

export interface AdminUserInput {
  users: Pick<Users.Users, 'getUsersForBrand' | 'enrichUsersWithEffectiveDisabledState' | 'enrichUsersWithLinkMetadata' |
    'removeRoleForBrand' | 'updateUserRolesForBrand' | 'addUserAuditEvent'>;
  roles: Pick<Roles.Roles, 'getAdmin' | 'getSignInMethods' | 'adminRoleSummary' | 'updateDescription'>;
  repository: Pick<IdentityRepositories, 'list'>;
  brandById(id: string): BrandingModel | undefined;
  hiddenUsers: readonly string[];
  hiddenRoles: readonly string[];
  pathRules: Pick<PathRules, 'getRulesFromPath' | 'canWrite' | 'canRead'>;
}

function scopedRoles(roles: unknown[] | undefined, brandId: string) {
  return (roles ?? []).flatMap(role => {
    if (!role || typeof role !== 'object') return [];
    const id = Reflect.get(role, 'id'), name = Reflect.get(role, 'name'), branding = Reflect.get(role, 'branding');
    const scope = branding && typeof branding === 'object' ? Reflect.get(branding, 'id') : branding;
    return scope === brandId && typeof name === 'string' && typeof id === 'string' ? [{ id, name }] : [];
  });
}

async function listUsers(input: AdminUserInput, brand: BrandingModel, options: ReturnType<typeof adminUserListQuery.parse>) {
  const links = await input.repository.list('userlink', { brandId: brand.id, status: 'active' });
  const users = await referenceValue(input.users.getUsersForBrand(brand, options.signIn, links));
  const primaries = new Map(users.map(user => [String(user.id), user]));
  const missing = [...new Set(users.map(user => String(user.linkedPrimaryUserId ?? ''))
    .filter(id => id !== '' && !primaries.has(id)))];
  for (let index = 0; index < missing.length; index += 5000) {
    const batch = await input.repository.list('user', { id: missing.slice(index, index + 5000) });
    for (const row of batch) primaries.set(String(row.id), row);
  }
  const disabled = await input.users.enrichUsersWithEffectiveDisabledState(users, primaries);
  const linked = await input.users.enrichUsersWithLinkMetadata(disabled, brand.id, links, primaries);
  const visible = linked.filter(user => !input.hiddenUsers.includes(user.name) && !input.hiddenUsers.includes(user.username))
    .map(user => ({
      id: user.id, username: user.username, name: user.name, email: user.email, type: user.type, lastLogin: user.lastLogin,
      roles: scopedRoles(user.roles, brand.id), token: user.hasApiKey ? 'user-has-token-but-is-suppressed' : null,
      loginDisabled: user.loginDisabled, effectiveLoginDisabled: user.effectiveLoginDisabled,
      disabledByPrimaryUserId: user.disabledByPrimaryUserId, disabledByPrimaryUsername: user.disabledByPrimaryUsername,
      accountLinkState: unlinked(user) ? 'active' : 'linked-alias', linkedAccountCount: user.linkedAccountCount,
      linkedPrimaryUserId: user.linkedPrimaryUserId, effectivePrimaryUsername: user.effectivePrimaryUsername,
    }));
  const included = visible.filter(user => options.includeDisabled === 'true' || !user.effectiveLoginDisabled);
  if (options.page === undefined && options.pageSize === undefined) return included;

  // As in AdminController, sign-in selects the persisted population. Other filters affect records only.
  const roleCounts: Record<string, { active: number; disabled: number; removableActive: number }> = Object.create(null);
  for (const user of visible) {
    for (const role of user.roles) {
      const count = roleCounts[role.name] ??= { active: 0, disabled: 0, removableActive: 0 };
      if (user.effectiveLoginDisabled) count.disabled++;
      else {
        count.active++;
        if (user.accountLinkState !== 'linked-alias') count.removableActive++;
      }
    }
  }
  const query = options.query?.toLowerCase();
  const records = included.filter(user =>
    (!options.role || user.roles.some(role => role.name === options.role)) &&
    (!options.excludeRole || !user.roles.some(role => role.name === options.excludeRole)) &&
    (options.candidates !== 'true' || (!user.effectiveLoginDisabled && user.accountLinkState !== 'linked-alias')) &&
    (!query || [user.name, user.username, user.email].some(value => value?.toLowerCase().includes(query))));
  const field = options.sort ?? 'name';
  const direction = options.order === 'desc' ? -1 : 1;
  const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
  records.sort((a, b) => direction * (collator.compare(String(a[field] ?? ''), String(b[field] ?? '')) ||
    String(a.id).localeCompare(String(b.id))));
  const size = options.pageSize ?? 25;
  const page = Math.min(options.page ?? 1, Math.max(1, Math.ceil(records.length / size)));
  const start = (page - 1) * size;
  return { records: records.slice(start, start + size), summary: { numFound: records.length, page, start }, roleCounts };
}

export interface AdminUserScope {
  browser: boolean;
  branding: unknown;
  portal: unknown;
  roles: unknown;
  path: string;
  json: boolean;
}
export async function administerUsers(input: AdminUserInput, req: ReferenceRequest, scope: AdminUserScope,
  route: Pick<ApiRouteDefinition, 'request'>, action: string, method: 'get' | 'post') {
  const { actor, brand: snapshot, portal } = req.context;
  const fail = (status: number, detail: string) => referenceErrors(req, status, [{ detail }]);
  try {
    const brand = input.brandById(snapshot.id);
    if (!actor || !brand?.id || brand.id !== snapshot.id || brand.name !== snapshot.name ||
        brand.name !== req.params.branding || portal !== req.params.portal || !scope.browser ||
        scope.branding !== brand.name || scope.portal !== portal) return fail(403, 'Access denied');
    const admin = input.roles.getAdmin(brand)?.id;
    const sessionRoles = scope.roles;
    if (!Array.isArray(sessionRoles) || !sessionRoles.some(role =>
      role?.brandId === brand.id && role.id === admin)) return fail(403, 'Access denied');
    const rules = input.pathRules.getRulesFromPath(scope.path, snapshot);
    if (!admin || !actor.roles.some(role => role.brandId === brand.id && role.id === admin) || !rules?.length ||
        !(method === 'post' ? input.pathRules.canWrite(rules, actor.roles, brand.name)
          : input.pathRules.canRead(rules, actor.roles, brand.name))) return fail(403, 'Access denied');

    // Validate raw JSON before legacy extraction can project away unknown fields.
    if (method === 'post') {
      // The shared parsers skip unsupported media types. An unread payload is not an empty removal.
      const length = req.headers?.['content-length'];
      const framed = req.headers?.['transfer-encoding'] !== undefined ||
        (length !== undefined && !/^0+$/.test(String(length)));
      if ((framed && req.body == null) || (req.body != null && !scope.json))
        return fail(400, 'Expected JSON');
    }
    const request = route.request;
    if (method === 'post' && !request?.body && req.body != null &&
        (typeof req.body !== 'object' || Array.isArray(req.body) || Object.keys(req.body).length))
      return fail(400, 'Unexpected body');
    const validated = validateApiRouteRequest(req, request?.body
      ? { ...route, request: { ...request, strictInput: true } } : route);
    if (!validated.valid) return fail(400, 'Invalid administration request');
    const body = validated.body;
    const id = String(validated.params?.id ?? '').trim();
    const userId = String(validated.params?.userId ?? '').trim();
    let data: unknown;
    let audit: { action: string; userId?: string; roleId?: string } | undefined;
    try {
      switch (action) {
        case 'getUsers': {
          const parsed = adminUserListQuery.safeParse(req.query);
          if (!parsed.success) return fail(400, 'Invalid user list query');
          if (parsed.data.signIn && !input.roles.getSignInMethods(brand).includes(parsed.data.signIn))
            return fail(400, 'Invalid sign-in method');
          data = await listUsers(input, brand, parsed.data);
          break;
        }
        case 'getUserOptions':
          data = { signInMethods: input.roles.getSignInMethods(brand) };
          break;
        case 'getBrandRoles': {
          const rows = await input.repository.list('role', { branding: brand.id });
          const visible = rows.filter(role => !input.hiddenRoles.includes(role.name))
            .map(role => Object.assign(new RoleModel(), { id: String(role.id), name: role.name, description: role.description }));
          data = input.roles.adminRoleSummary(brand, visible);
          break;
        }
        case 'updateRoleDescription':
          await input.roles.updateDescription(brand, id, roleDescriptionBody.parse(body).description);
          audit = { action: 'update-role-description', roleId: id };
          data = { status: true, message: 'Save OK.' };
          break;
        case 'removeRoleMember': {
          const roles = await input.users.removeRoleForBrand(brand, userId, id);
          audit = { action: 'remove-role-member', roleId: id, userId };
          data = { status: true, roles: roles.map(role => ({ id: role.id, name: role.name })) };
          break;
        }
        case 'updateUserRoles':
          if (!body || typeof body !== 'object' || !('userid' in body) || typeof body.userid !== 'string' ||
              !('roles' in body) || !Array.isArray(body.roles) || !body.roles.every((role: unknown) => typeof role === 'string'))
            return fail(400, 'Invalid administration request');
          await input.users.updateUserRolesForBrand(brand, body.userid, body.roles);
          audit = { action: 'update-user-roles', userId: body.userid };
          data = { status: true, message: 'Save OK.' };
          break;
        default:
          return fail(404, 'Unknown administration operation');
      }
    } catch (error) {
      if (method !== 'post' || error instanceof PersistenceError) throw error;
      if (action === 'updateUserRoles') {
        return referenceData(req, { status: false, message: 'Role assignment rejected' });
      }
      return fail(400, 'Role change rejected');
    }
    if (audit) {
      const { action, ...context } = audit;
      await input.users.addUserAuditEvent(actor, action, { brandId: brand.id, ...context });
    }
    return referenceData(req, data);
  } catch {
    return fail(500, 'Administration request failed');
  }
}
