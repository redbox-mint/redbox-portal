import { createHash } from 'node:crypto';
import { hash } from 'bcryptjs';
import _ from 'lodash';
import { defer, firstValueFrom, from, map, Observable, of } from 'rxjs';
import type { ILogger } from '@researchdatabox/sails-ng-common';
import type { AuthenticationAccounts } from '../authentication/Accounts';
import type { BrandingModel } from '../model/storage/BrandingModel';
import type { IdentityRepositories, IdentityRows, Values } from '../persistence/identity/IdentityRepositories';
import type { StorageRepositories } from '../persistence/storage/StorageRepositories';
import type { RecordsService } from '../RecordsService';
import type { RecordSaveResponse } from '../RecordSaveResponse';
import { safeIdentityValue } from '../persistence/identity/safety';
import type { RoleAttributes, UserAttributes, UserLinkAttributes } from '../persistence/rows';
import { recordServiceChronicle } from '../utilities/serviceChronicle';
import { prepareLinkedRecords } from './linkedRecords';
import { auditHistory, auditSnapshot } from './userAudit';
import type { Services as RoleServices } from './Roles';

type User = IdentityRows['user'];
type SafeUser = Omit<UserAttributes, 'password' | 'token'> & { hasApiKey?: boolean };
type WithLinkMetadata = SafeUser &
  Required<Pick<UserAttributes, 'accountLinkState' | 'linkedAccountCount' | 'effectivePrimaryUsername'>>;
type WithDisabledState = SafeUser & { effectiveLoginDisabled: boolean };
type Primary = Pick<UserAttributes, 'id' | 'username' | 'loginDisabled'>;
type ModelId = string | number;
type Membership = Pick<UserAttributes, 'roles'>;

export interface UserAdministrationInput {
  readonly repository: Pick<IdentityRepositories, 'list' | 'one' | 'memberships' | 'create' | 'update'> &
    Partial<
      Pick<
        IdentityRepositories,
        'markLinkedAlias' | 'replaceMemberships' | 'removeMemberships' | 'addMemberships' | 'changeMembership'
      >
    >;
  readonly roles?: Pick<RoleServices.Roles, 'getRolesWithBrand' | 'getDefUnathenticatedRole'>;
  readonly accounts: AuthenticationAccounts;
  readonly recordAccess?: {
    readonly storage: { readonly records: Pick<StorageRepositories['records'], 'find'> };
    readonly records: Pick<RecordsService, 'mutateMetaInternal'> & {
      provideUserAccessAndRemovePendingAccess(
        oid: string,
        userid: unknown,
        pendingValue: unknown
      ): Promise<Pick<RecordSaveResponse, 'requestId' | 'wasPersisted'>>;
    };
  };
  readonly log: ILogger;
  emitSecurityEvent?(actor: Values, action: string, context: Values): Promise<unknown>;
  defaultBrand(): BrandingModel;
}

export class UserAccountLinkError extends Error {}

export function unlinked(user: Pick<UserAttributes, 'accountLinkState' | 'linkedPrimaryUserId'>) {
  const state: unknown = user.accountLinkState;
  return (
    (state == null || state === '' || state === 'active') &&
    (user.linkedPrimaryUserId == null || user.linkedPrimaryUserId === '')
  );
}

function linkGrants(user: User, brandId: string, side: 'Primary' | 'Secondary') {
  if (!Array.isArray(user.roles)) throw new Error('Missing populated memberships');
  for (const role of user.roles) {
    const brand = field(role, 'branding');
    const id = isRecord(brand) ? brand.id : brand;
    if (!validId(id) || String(id) !== brandId)
      throw new UserAccountLinkError(side + ' user belongs to a different brand and cannot be linked here');
    if (!validId(field(role, 'id'))) throw new Error('Invalid role membership');
  }
  return brandMembershipIds(user, brandId);
}

function nonblank(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim();
}

function validId(value: unknown): value is ModelId {
  return typeof value === 'string' ? !!value.trim() : typeof value === 'number' && Number.isFinite(value);
}

function field(value: unknown, key: string): unknown {
  return isRecord(value) ? value[key] : undefined;
}

function inBrand(role: unknown, brandId: string): boolean {
  const brand = field(role, 'branding');
  return !!brandId && String((typeof brand === 'object' ? field(brand, 'id') : brand) ?? '') === brandId;
}

function brandMembershipIds(user: Membership, brandId: string): ModelId[] {
  return ids(
    (user.roles ?? [])
      .filter(role => inBrand(role, brandId))
      .map(role => field(role, 'id'))
      .filter(validId)
  );
}

function checkCurrentGrants(current: ModelId[], allowed: Set<string>) {
  if (!current.every(id => allowed.has(String(id)))) throw new Error('Membership changed; reload before retrying');
}

function active(link: UserLinkAttributes, brandId?: string): boolean {
  return link.status === 'active' && (!brandId || String(link.brandId) === brandId);
}

export async function requireUserInBrand(
  userId: string,
  brandId: string,
  input: {
    getUserWithId(id: string): Observable<UserAttributes | null>;
    repository: Pick<IdentityRepositories, 'one'>;
  }
): Promise<SafeUser | null> {
  if (!brandId || !userId) return null;
  const user = await firstValueFrom(input.getUserWithId(userId));
  if (!user) return null;
  if (user.roles?.some(role => inBrand(role, brandId))) return copyUser(user);
  // Unlike listing, a targeted read permits either endpoint of an active link.
  const link = await input.repository.one('userlink', {
    brandId,
    status: 'active',
    or: [{ primaryUserId: userId }, { secondaryUserId: userId }],
  });
  return link &&
    active(link, brandId) &&
    (String(link.primaryUserId) === userId || String(link.secondaryUserId) === userId)
    ? copyUser(user)
    : null;
}

function ids(values: readonly unknown[]): ModelId[] {
  const unique = new Map<string, ModelId>();
  for (const id of values) {
    if ((typeof id === 'string' && id !== '') || (typeof id === 'number' && Number.isFinite(id))) {
      if (!unique.has(String(id))) unique.set(String(id), id);
    }
  }
  return [...unique.values()];
}

async function batches<T>(values: readonly unknown[], read: (batch: ModelId[]) => Promise<T[]>): Promise<T[]> {
  const result: T[] = [];
  for (const batch of _.chunk(ids(values), 5000)) {
    for (const row of await read(batch)) result.push(row);
  }
  return result;
}

export function mergeBrandRoleIds(user: Membership, brandId: string, brandRoleIds: readonly ModelId[]): ModelId[] {
  const foreign = (user.roles ?? []).filter(role => !inBrand(role, brandId));
  return ids([...foreign.map(role => field(role, 'id')), ...brandRoleIds]);
}

export function hasForeignBrandRoles(user: Membership, brandId: string): boolean {
  return !!user.roles?.some(role => !inBrand(role, brandId));
}

// These historical list queries start on first subscription and share the pending read.
function readOnce<T>(read: () => Promise<T>): Observable<T> {
  let pending: Promise<T> | undefined;
  return defer(() => (pending ??= Promise.resolve().then(read)));
}

function isRecord(value: unknown): value is Values {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// The shared redactor serializes dates for storage. Restore only surviving values
// on its fresh copy so that callers still receive dates in populated associations.
function restoreDates(source: unknown, safe: unknown): unknown {
  if (source instanceof Date && safe === source.toISOString()) return new Date(source.getTime());
  if (Array.isArray(safe) && Array.isArray(source)) {
    return safe.map((item, index) => restoreDates(source[index], item));
  }
  if (isRecord(safe) && isRecord(source)) {
    for (const key of Object.keys(safe)) safe[key] = restoreDates(source[key], safe[key]);
  }
  return safe;
}

function safeAccount(user: unknown): Values | null {
  const safe = restoreDates(user, safeIdentityValue(user));
  return isRecord(safe) ? safe : null;
}

function copyUser(user: UserAttributes): SafeUser {
  const { id, username, name, email, type } = user;
  return { id, username, name, email, type, ...safeAccount(user) };
}

function summary(user: Values, linkedAt?: string | Date) {
  return {
    id: String(user.id ?? ''),
    username: String(user.username ?? ''),
    name: String(user.name ?? ''),
    email: String(user.email ?? ''),
    type: String(user.type ?? ''),
    accountLinkState: String(user.accountLinkState || 'active'),
    linkedAt,
  };
}

export namespace Services {
  export class Users {
    public constructor(protected readonly input: UserAdministrationInput) {}

    public addUserAuditEvent = async (user: unknown, action: string, additionalContext: unknown) => {
      const { repository, log } = this.input;
      if (!isRecord(user) || !Object.keys(user).length) {
        recordServiceChronicle(log, { usersAuditAction: action, usersAuditOutcome: 'no-user' });
        return null;
      }
      const { actor, event, ...snapshot } = auditSnapshot(user, additionalContext);
      recordServiceChronicle(log, {
        usersAuditAction: action,
        usersAuditUserId: validId(actor.id) ? actor.id : undefined,
        usersAuditOutcome: 'submitted',
      });
      const result = await repository.create('useraudit', { ...snapshot, action });
      try {
        await this.input.emitSecurityEvent?.(actor, action, event);
      } catch {
        try {
          await log.error('Failed to emit user audit security event');
        } catch {
          // A failed diagnostic cannot undo the persisted audit event.
        }
      }
      return result;
    };

    private async pendingAccessUsername(userid: string): Promise<string> {
      // Portal callbacks supply Mongo IDs. A missing ID must never fall back to a same-named account.
      const key = /^[a-f\d]{24}$/i.test(userid) ? 'id' : 'username';
      const { repository } = this.input;
      const user = await repository.one('user', { [key]: userid });
      if (!user || user[key] !== userid || !nonblank(user.username)) throw new Error('User not found');

      const primaryId = user.linkedPrimaryUserId;
      // Active rows can store an empty string for an unset primary.
      if ((primaryId == null || primaryId === '') && user.accountLinkState !== 'linked-alias') return user.username;
      if (!nonblank(primaryId) || primaryId === user.id) throw new Error('Invalid linked account');
      const primary = await repository.one('user', { id: primaryId });
      if (
        primary?.id !== primaryId ||
        primary.accountLinkState === 'linked-alias' ||
        (primary.linkedPrimaryUserId != null && primary.linkedPrimaryUserId !== '') ||
        !nonblank(primary.username)
      )
        throw new Error('Invalid linked account');
      return primary.username;
    }

    public async findAndAssignAccessToRecords(pendingValue: string, userid: string): Promise<number> {
      if (!nonblank(pendingValue) || !nonblank(userid)) throw new Error('Invalid pending access input');
      const access = this.input.recordAccess;
      if (
        typeof access?.storage?.records?.find !== 'function' ||
        typeof access.records?.provideUserAccessAndRemovePendingAccess !== 'function'
      )
        throw new Error('Pending record access requires record storage and a mutation provider.');

      const username = await this.pendingAccessUsername(userid);
      const records = await access.storage.records.find({
        $or: [{ 'authorization.editPending': pendingValue }, { 'authorization.viewPending': pendingValue }],
      });
      if (!records.length) return 0;
      // The writer trims usernames, which could grant access to a different account.
      if (username !== username.trim()) throw new Error('Invalid pending access username');

      // Array.from visits sparse slots too. Validate and snapshot the whole batch before writing.
      const oids = Array.from(records, record => {
        const oid = record?.redboxOid;
        if (!nonblank(oid)) throw new Error('Invalid pending record oid');
        return oid;
      });
      for (const oid of oids) {
        const response = await access.records.provideUserAccessAndRemovePendingAccess(oid, username, pendingValue);
        if (!response.wasPersisted()) {
          throw new Error(`Pending record access mutation failed (request ${response.requestId}).`);
        }
      }
      return oids.length;
    }

    public disableUser(userId: string, actor: string, brandId: string): Promise<void> {
      return this.setLoginDisabled(userId, actor, brandId, true);
    }

    public enableUser(userId: string, actor: string, brandId: string): Promise<void> {
      return this.setLoginDisabled(userId, actor, brandId, false);
    }

    private async setLoginDisabled(userId: string, actor: string, brandId: string, loginDisabled: boolean) {
      if (typeof userId !== 'string' || !userId.trim()) throw new Error('User not found');
      if (typeof actor !== 'string' || !actor.trim()) throw new Error('Invalid audit actor');
      if (typeof brandId !== 'string' || !brandId.trim()) throw new Error('Invalid audit brand');

      const { repository } = this.input;
      const user = await repository.one('user', { id: userId });
      if (!user || user.id !== userId) throw new Error('User not found');
      if (user.accountLinkState === 'linked-alias') {
        throw new Error(
          loginDisabled
            ? 'Cannot disable a linked alias user. Disable the primary account instead.'
            : 'Cannot enable a linked alias user. Enable the primary account instead.'
        );
      }

      // Recheck at write time while allowing legacy accounts without a link state.
      const updated = await repository.update(
        'user',
        { id: userId, accountLinkState: { '!=': 'linked-alias' } },
        { loginDisabled }
      );
      const [target] = updated;
      if (
        updated.length !== 1 ||
        target?.id !== userId ||
        target.accountLinkState === 'linked-alias' ||
        target.loginDisabled !== loginDisabled
      ) {
        throw new Error('User not found');
      }
      await this.addUserAuditEvent({ username: actor }, loginDisabled ? 'disable-user' : 'enable-user', {
        userId,
        brandId,
      });
    }

    public async getUserAudit(userId: string, brandId?: string) {
      if (typeof userId !== 'string' || !userId.trim()) throw new Error('User not found');
      if (brandId !== undefined && (typeof brandId !== 'string' || !brandId.trim()))
        throw new Error('Invalid audit brand');
      const { repository, log } = this.input;
      const selected = await repository.one('user', { id: userId });
      if (!selected || selected.id !== userId) throw new Error('User not found');
      const username = typeof selected.username === 'string' ? selected.username : '';
      const or: Values[] = [{ 'user.id': userId }];
      if (username.trim()) or.push({ 'user.username': username });
      const direct = await repository.list('useraudit', { action: ['login', 'logout'], or }).catch(() => {
        recordServiceChronicle(log, { usersOperation: 'fetchDirectUserAuditRows', usersOutcome: 'failed' });
        throw new Error('Unable to fetch direct audit records without an unbounded fallback query.');
      });
      const keys = ['userId', 'primaryUserId', 'secondaryUserId'];
      const admin = await repository.list('useraudit', {
        action: ['disable-user', 'enable-user', 'link-accounts'],
        or: [
          ...keys.map(key => ({ additionalContext: { contains: JSON.stringify(key) + ':' + JSON.stringify(userId) } })),
          ...keys.map(key => ({ ['additionalContext.' + key]: userId })),
        ],
      });
      return auditHistory(direct, admin, userId, username, brandId);
    }

    public getUserWithUsername = (username: string) => this.input.accounts.getUserWithUsername(username);
    public getUserWithId = (id: ModelId) => this.input.accounts.getUserWithId(id);
    public getEffectiveUser = (userOrId: unknown) =>
      this.input.accounts.getEffectiveUser(userOrId).pipe(map(safeAccount));

    public addLocalUser = (username: string, name: string, email: string, password: string): Observable<SafeUser> =>
      defer(async () => {
        if (await firstValueFrom(this.getUserWithUsername(username))) throw new Error('Username already exists');
        if (email && (await firstValueFrom(this.findUsersWithEmail(email, null))).length) {
          throw new Error('Email already exists, it must be unique');
        }
        // The repository hashes new passwords. Form field aliases never select storage fields.
        const created = await this.input.repository.create('user', {
          type: 'local',
          username,
          name,
          ...(email ? { email } : {}),
          password,
        });
        return copyUser(created);
      });

    private async requireExistingUser(id: ModelId): Promise<void> {
      // An omitted or multi-value predicate can select more than one account.
      if (typeof id === 'string' ? !id.trim() : !Number.isFinite(id)) {
        throw new Error('No such user with id: invalid');
      }
      if (!(await firstValueFrom(this.getUserWithId(id)))) throw new Error('No such user with id:' + id);
    }

    public updateUserDetails = (id: ModelId, name: string, email: string, password: string): Observable<SafeUser[]> =>
      defer(async () => {
        await this.requireExistingUser(id);
        const patch: Values = { name };
        if (email) patch.email = email;
        if (password) patch.password = await hash(password, 10);
        const users = await this.input.repository.update('user', { id }, patch);
        return users.map(copyUser);
      });

    public setUserKey = (id: ModelId, uuid: string | null): Observable<SafeUser> =>
      defer(async () => {
        await this.requireExistingUser(id);
        const token = uuid ? createHash('sha256').update(uuid).digest('base64') : null;
        const [user] = await this.input.repository.update('user', { id }, { token });
        if (!user) throw new Error('No such user with id:' + id);
        return copyUser(user);
      });

    private async roleTarget(id: ModelId) {
      if (!validId(id)) throw new Error('No such user with id: invalid');
      const user = await firstValueFrom(this.getUserWithId(id));
      if (!user || !validId(user.id) || String(user.id) !== String(id)) throw new Error('No such user with id:' + id);
      return user;
    }

    private async assertAdminRoleRetained(
      user: User,
      selected: ModelId[],
      scope?: string,
      Failure: ErrorConstructor | typeof UserAccountLinkError = Error
    ) {
      const retained = new Set(selected.map(String));
      for (const role of user.roles ?? []) {
        if (field(role, 'name') !== 'Admin' || (scope !== undefined && !inBrand(role, scope))) continue;
        const id = field(role, 'id');
        const brand = field(role, 'branding');
        const brandId = isRecord(brand) ? brand.id : brand;
        if (!validId(id) || !validId(brandId)) throw new Error('Invalid Admin membership');
        if (retained.has(String(id))) continue;
        const members = await firstValueFrom(this.getUsersForBrand(String(brandId)));
        const enriched = await this.enrichUsersWithEffectiveDisabledState(members);
        if (
          !enriched.some(
            member =>
              validId(member.id) &&
              String(member.id) !== String(user.id) &&
              unlinked(member) &&
              !member.effectiveLoginDisabled &&
              member.roles?.some(item => inBrand(item, String(brandId)) && String(field(item, 'id')) === String(id))
          )
        ) {
          throw new Failure('The last active Admin cannot be removed');
        }
      }
    }

    public updateUserRoles = (
      userId: ModelId,
      newRoleIds: readonly ModelId[],
      brandId?: ModelId
    ): Observable<SafeUser> =>
      defer(async () => {
        const user = await this.roleTarget(userId);
        if (!Array.isArray(newRoleIds) || !newRoleIds.length || !Array.from(newRoleIds).every(validId)) {
          throw new Error('Please assign at least one role');
        }
        const selected = ids(newRoleIds);
        const { repository } = this.input;
        if (brandId === undefined) {
          if (!repository.replaceMemberships) throw new Error('Missing replaceMemberships');
          await this.assertAdminRoleRetained(user, selected);
          await repository.replaceMemberships('user', user.id, selected);
        } else {
          await this.replaceBrandRoles(user, selected, brandId);
        }
        return copyUser(await this.roleTarget(userId));
      });

    private async replaceBrandRoles(user: User, selected: ModelId[], brandId: ModelId) {
      const { repository } = this.input;
      if (!validId(brandId)) throw new Error('Invalid brand');
      if (!repository.removeMemberships || !repository.addMemberships)
        throw new Error('Missing removeMemberships or addMemberships');
      const roles = await repository.list('role', { branding: brandId });
      const scope = String(brandId);
      const allowed = new Set(
        roles.filter(role => inBrand(role, scope) && validId(role.id)).map(role => String(role.id))
      );
      if (!selected.every(id => allowed.has(String(id)))) throw new Error('Unknown role for brand');
      const current = brandMembershipIds(user, scope);
      checkCurrentGrants(current, allowed);
      const held = new Set(current.map(String));
      const requested = new Set(selected.map(String));
      const additions = selected.filter(id => !held.has(String(id)));
      const removals = current.filter(id => !requested.has(String(id)));
      await this.assertAdminRoleRetained(user, selected, scope);
      // Keep retained grants in place. These writes can race other editors and partially
      // succeed, but a failed addition must never trigger removal of an existing grant.
      if (additions.length) await repository.addMemberships('user', user.id, additions);
      if (removals.length) await repository.removeMemberships('user', user.id, removals);
    }

    private async brandMembership(brand: BrandingModel, userId: ModelId, message: string) {
      if (!validId(brand?.id)) throw new Error('Invalid brand');
      if (!validId(userId)) throw new Error(message);
      const user = await firstValueFrom(this.getUserWithId(userId));
      const current = user ? brandMembershipIds(user, String(brand.id)) : [];
      if (
        !user ||
        !validId(user.id) ||
        String(user.id) !== String(userId) ||
        !unlinked(user) ||
        !current.length
      ) {
        throw new Error(message);
      }
      return { user, current };
    }

    private async brandRoles(brand: BrandingModel) {
      if (!this.input.roles?.getRolesWithBrand) throw new Error('Missing getRolesWithBrand');
      const roles = await firstValueFrom(this.input.roles.getRolesWithBrand(brand));
      return roles.filter(role => inBrand(role, String(brand.id)) && validId(role.id));
    }

    public async updateUserRolesForBrand(
      brand: BrandingModel,
      userId: ModelId,
      names: readonly string[]
    ): Promise<void> {
      const { user } = await this.brandMembership(brand, userId, 'User not found in this brand or is a linked account');
      const roles = await this.brandRoles(brand);
      const invalid = 'Please assign at least one valid role for this brand';
      if (!Array.isArray(names) || !names.length) throw new Error(invalid);
      const selected = Array.from(names, name => {
        const matches = roles.filter(role => role.name === name);
        if (typeof name !== 'string' || !name.trim() || matches.length !== 1) throw new Error(invalid);
        return matches[0].id;
      });
      await this.replaceBrandRoles(user, ids(selected), brand.id);
    }

    public async removeRoleForBrand(brand: BrandingModel, userId: ModelId, roleId: ModelId): Promise<RoleAttributes[]> {
      const missing = 'User membership not found in this brand';
      const { user, current } = await this.brandMembership(brand, userId, missing);
      if (!validId(roleId) || !current.some(id => String(id) === String(roleId))) throw new Error(missing);
      const roles = await this.brandRoles(brand);
      checkCurrentGrants(current, new Set(roles.map(role => String(role.id))));
      const remaining = current.filter(id => String(id) !== String(roleId));
      const { repository, roles: operations } = this.input;
      if (!repository.changeMembership) throw new Error('Missing changeMembership');
      if (!remaining.length) {
        if (!operations?.getDefUnathenticatedRole) throw new Error('Missing getDefUnathenticatedRole');
        const fallback = operations.getDefUnathenticatedRole({ ...brand, roles });
        if (
          !fallback ||
          !validId(fallback.id) ||
          String(fallback.id) === String(roleId) ||
          !roles.some(role => String(role.id) === String(fallback.id))
        ) {
          throw new Error(
            'Assign another role first; the only role is already the default role or the default is unavailable'
          );
        }
        remaining.push(fallback.id);
      }
      await this.assertAdminRoleRetained(user, remaining, String(brand.id));
      const changed = await repository.changeMembership(
        String(user.id),
        String(roleId),
        current.length === 1 ? String(remaining[0]) : undefined
      );
      if (!changed) throw new Error('Membership changed; reload before retrying');
      return roles
        .filter(role => remaining.some(id => String(id) === String(role.id)))
        .map(role => ({ id: role.id, name: role.name, ...safeAccount(role) }));
    }

    public checkAuthorizedEmail(email: string, branding: string, authType: string): boolean {
      return this.input.accounts.checkAuthorizedEmail(email, branding, authType);
    }

    public requireUserInBrand(userId: string, brandId: string) {
      return requireUserInBrand(userId, brandId, {
        getUserWithId: this.getUserWithId,
        repository: this.input.repository,
      });
    }

    public mergeBrandRoleIds(user: Membership, brandId: string, brandRoleIds: readonly ModelId[]) {
      return mergeBrandRoleIds(user, brandId, brandRoleIds);
    }

    public getUsers = () => readOnce(() => this.input.repository.list('user', {}, { populate: ['roles'] }));

    private async hydrate(users: User[]): Promise<User[]> {
      const repository = this.input.repository;
      const byId = new Map<string, User>();
      for (const user of users) {
        const key = String(user.id ?? '');
        if (key && !byId.has(key)) byId.set(key, { ...user, roles: [] });
      }
      const rows = [...byId.values()];
      const memberships = await batches(
        rows.map(user => user.id),
        batch => repository.memberships('user_roles', batch)
      );
      const members = new Map<string, Set<User>>();
      const roleIds: ModelId[] = [];
      for (const { user_roles, role_users } of memberships) {
        const user = byId.get(String(user_roles));
        const key = String(role_users ?? '');
        if (!user || !key) continue;
        if (!members.has(key)) roleIds.push(role_users);
        const group = members.get(key) ?? new Set<User>();
        group.add(user);
        members.set(key, group);
      }
      const roles = await batches(roleIds, id => repository.list('role', { id }));
      roles.sort((a, b) => String(a.id).localeCompare(String(b.id)));
      for (const role of roles) {
        for (const user of members.get(String(role.id)) ?? []) user.roles?.push(role);
      }
      return rows;
    }

    public getUsersForBrand = (
      brand: Pick<BrandingModel, 'id'> | string,
      signIn?: string,
      activeLinks?: readonly UserLinkAttributes[]
    ): Observable<User[]> => {
      const brandId = typeof brand === 'string' ? brand : String(brand?.id ?? '');
      if (!brandId) return of([]);
      const repository = this.input.repository;
      return defer(async () => {
        const [matching, roles, links] = await Promise.all([
          signIn ? repository.list('user', { type: signIn }) : null,
          signIn ? [] : repository.list('role', { branding: brandId }),
          activeLinks ?? repository.list('userlink', { brandId, status: 'active' }),
        ]);
        const aliases = ids(links.filter(link => active(link, brandId)).map(link => link.secondaryUserId));
        const secondary = new Set(aliases.map(String));
        let users = matching;
        if (!users) {
          const memberships = await batches(
            roles.map(role => role.id),
            batch => repository.memberships('role_users', batch)
          );
          // An IN query need not return rows in request order. Keep the first grant
          // for each member, followed by link-only aliases, before pagination.
          const ordered = ids([...memberships.map(row => row.user_roles), ...aliases]);
          const rows = await batches(ordered, id => repository.list('user', { id }));
          const byId = new Map<string, User>();
          for (const row of rows) if (!byId.has(String(row.id))) byId.set(String(row.id), row);
          users = [];
          for (const id of ordered) {
            const row = byId.get(String(id));
            if (row) users.push(row);
          }
        }
        // A role or association can disappear between the two membership reads.
        return (await this.hydrate(users)).filter(
          user => secondary.has(String(user.id)) || user.roles?.some(role => inBrand(role, brandId))
        );
      });
    };

    private async primaries(keys: readonly unknown[]): Promise<ReadonlyMap<string, Primary>> {
      const rows = await batches(keys, id => this.input.repository.list('user', { id }));
      return new Map(rows.map(row => [String(row.id), row]));
    }

    public async enrichUsersWithLinkMetadata(
      users: readonly UserAttributes[],
      brandId?: string,
      activeLinks?: readonly UserLinkAttributes[],
      primaryUsersById?: ReadonlyMap<string, Primary>
    ): Promise<WithLinkMetadata[]> {
      const links =
        activeLinks ??
        (await this.input.repository.list('userlink', {
          status: 'active',
          ...(brandId ? { brandId } : {}),
        }));
      const counts = new Map<string, number>();
      for (const link of links) {
        const key = String(link.primaryUserId ?? '');
        if (key && active(link, brandId)) counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      const primaries = primaryUsersById ?? (await this.primaries([...counts.keys()]));
      return users.map(user => {
        const key = String(user.linkedPrimaryUserId ?? '');
        return {
          ...copyUser(user),
          accountLinkState: user.accountLinkState || 'active',
          linkedAccountCount: counts.get(String(user.id)) ?? 0,
          effectivePrimaryUsername: (counts.has(key) && primaries.get(key)?.username) || user.username,
        };
      });
    }

    public async enrichUsersWithEffectiveDisabledState(
      users: readonly UserAttributes[],
      primaryUsersById?: ReadonlyMap<string, Primary>
    ): Promise<WithDisabledState[]> {
      const primaries = primaryUsersById ?? (await this.primaries(users.map(user => user.linkedPrimaryUserId)));
      return users.map(user => {
        const row = { ...copyUser(user), effectiveLoginDisabled: user.loginDisabled === true };
        delete row.disabledByPrimaryUserId;
        delete row.disabledByPrimaryUsername;
        const key = String(user.linkedPrimaryUserId ?? '');
        const primary = key ? primaries.get(key) : undefined;
        if (!row.effectiveLoginDisabled && primary?.loginDisabled === true) {
          row.effectiveLoginDisabled = true;
          row.disabledByPrimaryUserId = String(primary.id);
          row.disabledByPrimaryUsername = primary.username;
        }
        return row;
      });
    }

    public linkAccounts = (primaryUserId: string, secondaryUserId: string, actor: string, brandId: string) =>
      readOnce(async () => {
        const { repository } = this.input;
        if (!nonblank(primaryUserId) || !nonblank(secondaryUserId))
          throw new UserAccountLinkError('Both primary and secondary users are required');
        if (!nonblank(actor) || !nonblank(brandId)) throw new UserAccountLinkError('Invalid account link scope');
        if (primaryUserId === secondaryUserId) throw new UserAccountLinkError('Cannot link a user to itself');
        const primary = await repository.one('user', { id: primaryUserId }, { populate: ['roles'] });
        const secondary = await repository.one('user', { id: secondaryUserId }, { populate: ['roles'] });
        if (primary?.id !== primaryUserId || secondary?.id !== secondaryUserId)
          throw new UserAccountLinkError('Both users must exist before linking');
        if (!unlinked(primary)) throw new UserAccountLinkError('Primary user cannot be a linked alias');
        if (primary.loginDisabled != null && primary.loginDisabled !== false)
          throw new UserAccountLinkError('Cannot link accounts: primary user is disabled');
        if (secondary.loginDisabled != null && secondary.loginDisabled !== false)
          throw new UserAccountLinkError('Cannot link accounts: secondary user is disabled');
        if (!unlinked(secondary)) {
          if (secondary.linkedPrimaryUserId && secondary.linkedPrimaryUserId !== primaryUserId)
            throw new UserAccountLinkError('Secondary user is already linked to another primary account');
          throw new UserAccountLinkError('Secondary user is already linked');
        }
        const local = linkGrants(primary, brandId, 'Primary');
        if (!local.length) throw new UserAccountLinkError('Primary user must already belong to the current brand');
        const transfer = linkGrants(secondary, brandId, 'Secondary');
        if (await repository.one('userlink', { secondaryUserId, status: 'active' }))
          throw new UserAccountLinkError('Secondary user is already linked');
        // Effective identity follows the user reference even if the alias claim outlived a failed history write.
        if (
          (await repository.one('userlink', { primaryUserId: secondaryUserId, status: 'active' })) ||
          (await repository.one('user', { linkedPrimaryUserId: secondaryUserId }))
        )
          throw new UserAccountLinkError('Secondary user already has linked accounts');
        if (await repository.one('userlink', { secondaryUserId: primaryUserId, status: 'active' }))
          throw new UserAccountLinkError('Primary user cannot be a linked alias');
        const { username: primaryUsername } = primary;
        const { username: secondaryUsername, email } = secondary;
        if (
          !nonblank(primaryUsername) ||
          !nonblank(secondaryUsername) ||
          !nonblank(email) ||
          primaryUsername === secondaryUsername
        )
          throw new UserAccountLinkError('Invalid account identity');
        const catalogue = await repository.list('role', { branding: brandId });
        const allowed = catalogue.filter(role => {
          const brand = isRecord(role.branding) ? role.branding.id : role.branding;
          return validId(brand) && String(brand) === brandId && validId(role.id);
        });
        checkCurrentGrants([...local, ...transfer], new Set(allowed.map(role => String(role.id))));
        const retained = new Set(local.map(String));
        const missing = transfer.filter(id => !retained.has(String(id)));
        if (
          typeof this.input.accounts?.getEffectiveUser !== 'function' ||
          typeof repository.markLinkedAlias !== 'function' ||
          typeof repository.create !== 'function' ||
          typeof repository.addMemberships !== 'function' ||
          typeof repository.removeMemberships !== 'function'
        )
          throw new Error('Missing account linking repository operations');
        // Claiming the alias immediately disables independent Admin access, even if the next write fails.
        const moving = new Set(transfer.map(String));
        await this.assertAdminRoleRetained(
          { ...secondary, roles: allowed.filter(role => moving.has(String(role.id))) },
          [],
          brandId,
          UserAccountLinkError
        );
        const rewrite = await prepareLinkedRecords(
          this.input,
          brandId,
          actor,
          primaryUsername,
          secondaryUsername,
          email
        );

        // Only the secondary transition is atomic. Concurrent edits to the primary or grants can race
        // these reads. Later failures leave partial effects and must not replay the whole operation.
        const alias = await repository.markLinkedAlias(
          { id: secondaryUserId, username: secondaryUsername, email },
          primaryUserId
        );
        if (
          alias?.id !== secondaryUserId ||
          alias.username !== secondaryUsername ||
          alias.email !== email ||
          (alias.loginDisabled != null && alias.loginDisabled !== false) ||
          alias.accountLinkState !== 'linked-alias' ||
          alias.linkedPrimaryUserId !== primaryUserId ||
          (alias.hasApiKey !== undefined && alias.hasApiKey !== false)
        )
          throw new Error('Secondary account changed during linking');
        const link = { primaryUserId, primaryUsername, secondaryUserId, secondaryUsername, brandId };
        await repository.create('userlink', { ...link, status: 'active', createdBy: actor });
        if (missing.length) await repository.addMemberships('user', primaryUserId, missing);
        if (transfer.length) await repository.removeMemberships('user', secondaryUserId, transfer);
        const impact = { rolesMerged: missing.length, recordsRewritten: await rewrite() };
        await this.addUserAuditEvent({ username: actor }, 'link-accounts', { ...link, ...impact });
        const summary = await firstValueFrom(this.getLinkedAccounts(primary, brandId));
        return { ...summary, impact };
      });

    public getLinkedAccounts = (primaryUserId: string | UserAttributes, brandId?: string) =>
      from(
        (async () => {
          const primary = await firstValueFrom(this.getEffectiveUser(primaryUserId));
          if (!primary)
            throw new Error(
              `No such user with id:${typeof primaryUserId === 'string' ? primaryUserId : primaryUserId.id}`
            );
          const primaryId = String(primary.id ?? '');
          const links = (
            await this.input.repository.list('userlink', {
              primaryUserId: primaryId,
              ...(brandId ? { brandId } : {}),
              status: 'active',
            })
          ).filter(link => active(link, brandId) && String(link.primaryUserId) === primaryId);
          const users = await batches(
            links.map(link => link.secondaryUserId),
            id => this.input.repository.list('user', { id })
          );
          const byId = new Map(users.map(user => [String(user.id), user]));
          return {
            primary: summary(primary),
            linkedAccounts: links.flatMap(link => {
              const user = byId.get(String(link.secondaryUserId));
              return user ? [summary(user, link.createdAt)] : [];
            }),
          };
        })()
      );

    public searchLinkCandidates = (query: string, brandId: string, excludeUserId?: string) =>
      from(
        (async () => {
          const contains = _.trim(query);
          const where: Values = { accountLinkState: 'active', loginDisabled: { '!=': true } };
          if (excludeUserId) where.id = { '!=': excludeUserId };
          if (contains) where.or = [{ username: { contains } }, { name: { contains } }, { email: { contains } }];
          const repository = this.input.repository;
          const users = await this.hydrate(await repository.list('user', where));
          const enriched = await this.enrichUsersWithEffectiveDisabledState(users);
          // A primary in any brand cannot become a secondary.
          const links = await batches(
            users.map(user => user.id),
            primaryUserId => repository.list('userlink', { status: 'active', primaryUserId })
          );
          const primaries = new Set(links.filter(link => active(link)).map(link => String(link.primaryUserId)));
          const candidates = enriched.filter(
            user =>
              !user.effectiveLoginDisabled &&
              String(user.id) !== excludeUserId &&
              (!user.accountLinkState || user.accountLinkState === 'active') &&
              !primaries.has(String(user.id)) &&
              (!user.roles?.length || user.roles.some(role => inBrand(role, brandId)))
          );
          return _.sortBy(
            candidates.map(user => summary(user)),
            ['name', 'username']
          );
        })()
      );

    public hasRole(user: unknown, targetRole: unknown): unknown {
      const roles = field(user, 'roles');
      const id = field(targetRole, 'id');
      if (Array.isArray(roles) && id != null) return roles.find(role => String(field(role, 'id')) === String(id));
      return undefined;
    }

    public findUsersWithName(name: string, brandId: string, source: unknown = null) {
      return this.findUsersWithQuery({ name: { contains: name } }, brandId, source);
    }

    public findUsersWithEmail(email: string, brandId: string | null, source: unknown = null) {
      return this.findUsersWithQuery({ email: { contains: email } }, brandId, source);
    }

    public findUsersWithQuery(query: unknown, brandId: string | null, source: unknown = null) {
      const where: Values = query && typeof query === 'object' ? { ...query } : {};
      if (!_.isEmpty(source)) where.type = source;
      return readOnce(async () => {
        const users = await this.input.repository.list('user', where, { populate: ['roles'] });
        return brandId ? users.filter(user => user.roles?.some(role => inBrand(role, brandId))) : users;
      });
    }
  }
}
