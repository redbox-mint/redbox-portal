import type {} from '../waterline-models/types'; // Declares the Waterline Record model global.
// Copyright (c) 2017 Queensland Cyber Infrastructure Foundation (http://www.qcif.edu.au/)
//
// GNU GENERAL PUBLIC LICENSE
//    Version 2, June 1991
//
// This program is free software; you can redistribute it and/or modify
// it under the terms of the GNU General Public License as published by
// the Free Software Foundation; either version 2 of the License, or
// (at your option) any later version.
//
// This program is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU General Public License for more details.
//
// You should have received a copy of the GNU General Public License along
// with this program; if not, write to the Free Software Foundation, Inc.,
// 51 Franklin Street, Fifth Floor, Boston, MA 02110-1301 USA.

import { Observable, defer, of, from, throwError, firstValueFrom, Subscription } from 'rxjs';
import { mergeMap as flatMap, map, last } from 'rxjs/operators';

import { isObservable } from 'rxjs';

import { BrandingModel } from '../model/storage/BrandingModel';
import { AuthorizedDomainsEmails } from '../configmodels/AuthorizedDomainsEmails';
import { evaluateAuthorizedEmail } from '../utilities/AuthorizedEmailAccess';
import { RoleModel } from '../model/storage/RoleModel';
import { SearchService } from '../SearchService';
import { UserModel } from '../model/storage/UserModel';
import { UserAttributes } from '../waterline-models/User';
import { UserLinkAttributes } from '../waterline-models/UserLink';
import { Services as services } from '../CoreService';

import * as crypto from 'crypto';

declare const Buffer: typeof globalThis.Buffer;

export namespace Services {
  type AnyRecord = Record<string, unknown>;
  type DoneCallback = (err: unknown, user?: unknown, info?: unknown) => void;
  const DEFAULT_AAF_ATTRIBUTES_FIELD = 'https://aaf.edu.au/attributes';
  const DEFAULT_AAF_USERNAME_FIELD = 'sub';
  const ID_BATCH_SIZE = 5000;
  type ModelId = string | number;
  type RoleMembershipRow = Record<string, ModelId>;
  type UserPrimary = Pick<UserAttributes, 'id' | 'username' | 'loginDisabled'>;
  type RoleJunction = {
    schema: Record<string, { columnName?: string; references?: string }>;
    find: (where: object) => PromiseLike<RoleMembershipRow[]>;
    updateOne: (where: object) => { set: (values: object) => PromiseLike<unknown> };
    destroyOne: (where: object) => PromiseLike<unknown>;
  };
  type BcryptLike = {
    compare: (password: string, hash: string, cb: (err: unknown, res: boolean) => void) => void;
    hash: (password: string, saltRounds: number, cb: (err: unknown, hash: string) => void) => void;
    genSaltSync: (rounds: number) => string;
    hashSync: (password: string, salt: string) => string;
  };

  type PassportLike = {
    serializeUser: (fn: (user: AnyRecord, done: DoneCallback) => void) => void;
    deserializeUser: (fn: (id: string, done: DoneCallback) => void) => void;
    use: (name: string, strategy: unknown) => void;
    authenticate: (strategy: string, options?: unknown) => unknown;
  };

  interface AuthBrandConfig {
    active?: string[];
    local?: {
      usernameField?: string;
      passwordField?: string;
      default?: {
        adminUser?: string;
        adminPw?: string;
        email?: string;
        token?: string;
      };
    };
    aaf?: {
      defaultRole?: string;
      usernameField?: string;
      attributesField?: string;
      opts?: Record<string, unknown>;
    };
    oidc?: OidcAuthConfig | OidcAuthConfig[];
  }

  interface OidcAuthConfig {
    identifier?: string;
    opts: {
      issuer: unknown;
      client: unknown;
      params?: Record<string, unknown>;
    };
    discoverAttemptsMax: number;
    discoverFailureSleep?: number;
    userInfoSource?: string;
  }

  interface LinkedUserSummary {
    id: string;
    username: string;
    name: string;
    email: string;
    type: string;
    accountLinkState: string;
    linkedAt?: string | Date;
  }

  interface UserLinkResponse {
    primary: LinkedUserSummary;
    linkedAccounts: LinkedUserSummary[];
    impact?: {
      recordsRewritten: number;
      rolesMerged: number;
    };
  }

  interface UserAuditActor {
    username: string;
    name?: string;
    email?: string;
  }

  interface UserAuditRecord {
    id: string;
    timestamp: string | null;
    action: string;
    actor: UserAuditActor;
    details: string;
    parsedAdditionalContext: unknown;
    rawAdditionalContext: string | null;
    parseError: boolean;
  }

  interface UserAuditSummary {
    returnedCount: number;
    truncated: boolean;
  }

  interface ParsedUserAuditContext {
    parsedAdditionalContext: unknown;
    rawAdditionalContext: string | null;
    parseError: boolean;
  }

  interface UserAuditResponse {
    records: UserAuditRecord[];
    summary: UserAuditSummary;
  }

  interface UserAuditRow extends AnyRecord {
    id?: string;
    action?: string;
    createdAt?: string | Date;
    updatedAt?: string | Date;
    user?: AnyRecord;
    additionalContext?: unknown;
    auditContext?: ParsedUserAuditContext;
  }

  /**
   * Use services...
   *
   *
   * Author: <a href='https://github.com/shilob' target='_blank'>Shilo Banihit</a>
   *
   */
  export class Users extends services.Core.Service {
    protected override _exportedMethods: string[] = [
      'bootstrap',
      'updateUserRoles',
      'recordSuccessfulLogin',
      'removeRoleForBrand',
      'updateUserRolesForBrand',
      'updateUserDetails',
      'getUserWithId',
      'getUserWithUsername',
      'addLocalUser',
      'setUserKey',
      'hasRole',
      'findUsersWithName',
      'findUsersWithEmail',
      'findUsersWithQuery',
      'findAndAssignAccessToRecords',
      'getUsers',
      'getUsersForBrand',
      'getEffectiveUser',
      'getLinkedAccounts',
      'searchLinkCandidates',
      'linkAccounts',
      'addUserAuditEvent',
      'checkAuthorizedEmail',
      'enrichUsersWithEffectiveDisabledState',
      'disableUser',
      'enableUser',
      'getUserAudit',
    ];

    searchService!: SearchService;

    private getAuthConfig(brandName: string): AuthBrandConfig {
      return (ConfigService.getBrand(brandName, 'auth') as AuthBrandConfig) ?? {};
    }

    private normalizeAccountLinkState(user: UserAttributes | null | undefined): void {
      if (user != null && _.isEmpty(user.accountLinkState)) {
        user.accountLinkState = 'active';
      }
    }

    private hasRoleInBrand(user: UserAttributes | null | undefined, brandId: string): boolean {
      if (user == null || _.isEmpty(brandId)) {
        return false;
      }
      return _.some((user.roles as AnyRecord[]) ?? [], (role: unknown) => {
        const roleObj = role as AnyRecord;
        const branding = roleObj.branding as string | AnyRecord | undefined;
        const roleBrandId = _.isObject(branding) ? String((branding as AnyRecord).id ?? '') : String(branding ?? '');
        return roleBrandId === brandId;
      });
    }

    private getRolesForBrand(user: UserAttributes | null | undefined, brandId: string): AnyRecord[] {
      if (user == null || _.isEmpty(brandId)) {
        return [];
      }
      return _.filter((user.roles as AnyRecord[]) ?? [], (role: unknown) => {
        const roleObj = role as AnyRecord;
        const branding = roleObj.branding as string | AnyRecord | undefined;
        const roleBrandId = _.isObject(branding) ? String((branding as AnyRecord).id ?? '') : String(branding ?? '');
        return roleBrandId === brandId;
      }) as AnyRecord[];
    }

    private toLinkedUserSummary(user: UserAttributes, linkedAt?: string | Date): LinkedUserSummary {
      this.normalizeAccountLinkState(user);
      return {
        id: String(user.id ?? ''),
        username: String(user.username ?? ''),
        name: String(user.name ?? ''),
        email: String(user.email ?? ''),
        type: String(user.type ?? ''),
        accountLinkState: String(user.accountLinkState ?? 'active'),
        linkedAt,
      };
    }

    private readonly signInIdentities = new WeakMap<object, string>();

    private async resolveLinkedUserCandidate(user: unknown): Promise<AnyRecord | null> {
      if (_.isEmpty(user)) {
        return null;
      }
      const resolved = await firstValueFrom(this.getEffectiveUser(user));
      const candidate = (resolved as AnyRecord | null) ?? (user as AnyRecord);
      this.signInIdentities.set(candidate, String((user as AnyRecord).id));
      return candidate;
    }

    private rewriteLinkedAuthorization(
      current: AnyRecord,
      primaryUsername: string,
      secondaryUsername: string,
      secondaryEmail: string
    ): AnyRecord {
      const editPending = ((current.editPending ?? []) as string[]).map(email => String(email).toLowerCase());
      const viewPending = ((current.viewPending ?? []) as string[]).map(email => String(email).toLowerCase());
      const replaceUsername = (username: string) => (username === secondaryUsername ? primaryUsername : username);
      return {
        ...current,
        edit: _.uniq([
          ..._.uniq((current.edit ?? []) as string[]).map(replaceUsername),
          ...(editPending.includes(secondaryEmail) ? [primaryUsername] : []),
        ]),
        view: _.uniq([
          ..._.uniq((current.view ?? []) as string[]).map(replaceUsername),
          ...(viewPending.includes(secondaryEmail) ? [primaryUsername] : []),
        ]),
        editPending: editPending.filter(email => email !== secondaryEmail),
        viewPending: viewPending.filter(email => email !== secondaryEmail),
      };
    }

    private async rewriteLinkedRecordAuthorizations(
      primaryUser: AnyRecord,
      secondaryUser: AnyRecord,
      actor: string
    ): Promise<number> {
      const secondaryUsername = String(secondaryUser.username ?? '');
      const secondaryEmail = String(secondaryUser.email ?? '').toLowerCase();
      const primaryUsername = String(primaryUser.username ?? '');
      const records = await Record.find({
        or: [
          { 'authorization.edit': secondaryUsername },
          { 'authorization.view': secondaryUsername },
          { 'authorization.editPending': secondaryEmail },
          { 'authorization.viewPending': secondaryEmail },
        ],
      }).meta({
        enableExperimentalDeepTargets: true,
      });

      let rewrittenCount = 0;
      for (const record of records as unknown[]) {
        const recordObj = record as AnyRecord;
        const currentAuthorization = (recordObj.authorization ?? {}) as AnyRecord;
        if (
          !_.isEqual(
            this.rewriteLinkedAuthorization(currentAuthorization, primaryUsername, secondaryUsername, secondaryEmail),
            currentAuthorization
          )
        ) {
          const oid = String(recordObj.redboxOid ?? '');
          const response = await RecordsService.mutateMetaInternal({
            actor: { kind: 'service', id: 'UsersService.rewriteLinkedRecordAuthorizations' },
            authorization: { kind: 'service' },
            oid,
            user: { username: actor },
            triggerPreSaveTriggers: false,
            triggerPostSaveTriggers: false,
            mutate: snapshot => {
              const candidate = snapshot as unknown as AnyRecord;
              const current = (candidate.authorization ?? {}) as AnyRecord;
              candidate.authorization = this.rewriteLinkedAuthorization(
                current,
                primaryUsername,
                secondaryUsername,
                secondaryEmail
              );
              return candidate;
            },
            retry: { idempotent: true, recomputable: true, maxAttempts: 3 },
          });
          if (!response.wasPersisted()) {
            throw new Error(String(response.message ?? response.outcome));
          }
          if (response.outcome === 'saved-with-warnings') {
            sails.log.warn(`User permission rewrite persisted with warnings for ${String(recordObj.redboxOid ?? '')}`, {
              requestId: response.requestId,
            });
          }
          rewrittenCount++;
        }
      }

      return rewrittenCount;
    }

    private async resolveEffectiveDisabledState(user: UserAttributes): Promise<{
      effectiveLoginDisabled: boolean;
      disabledByPrimaryUserId?: string;
      disabledByPrimaryUsername?: string;
    }> {
      if (user.loginDisabled === true) {
        return { effectiveLoginDisabled: true };
      }
      if (!_.isEmpty(user.linkedPrimaryUserId)) {
        const primaryUser = await firstValueFrom(this.getUserWithId(String(user.linkedPrimaryUserId)));
        if (primaryUser != null && (primaryUser as AnyRecord).loginDisabled === true) {
          return {
            effectiveLoginDisabled: true,
            disabledByPrimaryUserId: String((primaryUser as AnyRecord).id ?? ''),
            disabledByPrimaryUsername: String((primaryUser as AnyRecord).username ?? ''),
          };
        }
      }
      return { effectiveLoginDisabled: false };
    }

    private async assertAuthenticationAllowed(user: UserAttributes): Promise<void> {
      const state = await this.resolveEffectiveDisabledState(user);
      if (state.effectiveLoginDisabled) {
        throw new Error('Account is disabled');
      }
    }

    public async enrichUsersWithEffectiveDisabledState<T extends UserAttributes>(
      users: T[],
      primaryUsersById?: ReadonlyMap<string, UserPrimary>
    ): Promise<T[]> {
      if (!primaryUsersById) {
        const primaryIds = this.uniqueModelIds(users.map(user => user.linkedPrimaryUserId));
        const primaryUsers = await this.findInIdBatches([...primaryIds.values()], async id => (await User.find({ id })) as UserPrimary[]);
        primaryUsersById = new Map(primaryUsers.map(user => [String(user.id), user]));
      }

      return _.map(users, (user: T) => {
        if (user.loginDisabled === true) {
          user.effectiveLoginDisabled = true;
        } else if (String(user.linkedPrimaryUserId ?? '') !== '') {
          const primary = primaryUsersById.get(String(user.linkedPrimaryUserId));
          if (primary != null && primary.loginDisabled === true) {
            user.effectiveLoginDisabled = true;
            user.disabledByPrimaryUserId = String(primary.id ?? '');
            user.disabledByPrimaryUsername = String(primary.username ?? '');
          } else {
            user.effectiveLoginDisabled = false;
          }
        } else {
          user.effectiveLoginDisabled = false;
        }
        return user;
      });
    }

    public async disableUser(userId: string, actor: string, brandId: string): Promise<void> {
      const user = await User.findOne({ id: userId });
      if (user == null) {
        throw new Error('User not found');
      }
      if (String((user as unknown as AnyRecord).accountLinkState ?? 'active') === 'linked-alias') {
        throw new Error('Cannot disable a linked alias user. Disable the primary account instead.');
      }
      await User.update({ id: userId }).set({ loginDisabled: true });
      await this.addUserAuditEvent({ username: actor }, 'disable-user', { userId, brandId });
    }

    public async enableUser(userId: string, actor: string, brandId: string): Promise<void> {
      const user = await User.findOne({ id: userId });
      if (user == null) {
        throw new Error('User not found');
      }
      if (String((user as unknown as AnyRecord).accountLinkState ?? 'active') === 'linked-alias') {
        throw new Error('Cannot enable a linked alias user. Enable the primary account instead.');
      }
      await User.update({ id: userId }).set({ loginDisabled: false });
      await this.addUserAuditEvent({ username: actor }, 'enable-user', { userId, brandId });
    }

    private toAuditActor(user: unknown): UserAuditActor {
      const userObj = _.isObject(user) ? (user as AnyRecord) : {};
      const actor: UserAuditActor = {
        username: String(userObj.username ?? ''),
      };

      if (!_.isEmpty(userObj.name)) {
        actor.name = String(userObj.name);
      }
      if (!_.isEmpty(userObj.email)) {
        actor.email = String(userObj.email);
      }

      return actor;
    }

    private toAuditContextString(additionalContext: unknown): string | null {
      if (_.isNil(additionalContext)) {
        return null;
      }
      if (_.isString(additionalContext)) {
        return additionalContext;
      }

      const stringified = this.stringifyObject(additionalContext);
      return _.isString(stringified) ? stringified : null;
    }

    private shouldRedactAuditKey(key: string): boolean {
      const normalizedKey = _.toLower(key);
      return (
        normalizedKey === 'cookie' ||
        normalizedKey === 'authorization' ||
        normalizedKey.startsWith('x-forwarded-') ||
        normalizedKey.includes('password')
      );
    }

    private redactHeaderPairs(value: unknown[]): unknown[] {
      const redactedPairs = [...value];
      for (let index = 0; index < redactedPairs.length - 1; index += 2) {
        const headerName = redactedPairs[index];
        if (_.isString(headerName) && this.shouldRedactAuditKey(headerName)) {
          redactedPairs[index + 1] = '[REDACTED]';
        }
      }
      return redactedPairs;
    }

    private redactAuditValue(value: unknown, contextKey?: string): unknown {
      if (_.isArray(value)) {
        if (_.toLower(contextKey ?? '') === 'rawheaders') {
          return this.redactHeaderPairs(value);
        }
        return _.map(value, (item: unknown) => this.redactAuditValue(item));
      }
      if (_.isPlainObject(value)) {
        if (_.toLower(contextKey ?? '') === 'cookies') {
          return _.mapValues(value as Record<string, unknown>, () => '[REDACTED]');
        }
        return _.reduce(
          value as Record<string, unknown>,
          (acc, nestedValue, nestedKey) => {
            acc[nestedKey] = this.shouldRedactAuditKey(nestedKey)
              ? '[REDACTED]'
              : this.redactAuditValue(nestedValue, nestedKey);
            return acc;
          },
          {} as Record<string, unknown>
        );
      }
      return value;
    }

    private sanitizeAuditDebugContext(
      action: string,
      parsedAdditionalContext: unknown,
      rawAdditionalContext: string | null,
      parseError: boolean
    ): {
      parsedAdditionalContext: unknown;
      rawAdditionalContext: string | null;
    } {
      if (!_.includes(['login', 'logout'], action)) {
        return { parsedAdditionalContext, rawAdditionalContext };
      }

      const redactedParsed = this.redactAuditValue(parsedAdditionalContext);
      if (parseError) {
        return {
          parsedAdditionalContext: null,
          rawAdditionalContext: rawAdditionalContext == null ? null : '[REDACTED_UNPARSEABLE_AUDIT_CONTEXT]',
        };
      }

      return {
        parsedAdditionalContext: redactedParsed,
        rawAdditionalContext: redactedParsed == null ? null : JSON.stringify(redactedParsed),
      };
    }

    private parseUserAuditContext(action: string, additionalContext: unknown): ParsedUserAuditContext {
      const rawAdditionalContext = this.toAuditContextString(additionalContext);
      if (_.isNil(rawAdditionalContext)) {
        return {
          parsedAdditionalContext: null,
          rawAdditionalContext: null,
          parseError: false,
        };
      }

      try {
        const parsedAdditionalContext = JSON.parse(rawAdditionalContext);
        const sanitized = this.sanitizeAuditDebugContext(action, parsedAdditionalContext, rawAdditionalContext, false);
        return {
          parsedAdditionalContext: sanitized.parsedAdditionalContext,
          rawAdditionalContext: sanitized.rawAdditionalContext,
          parseError: false,
        };
      } catch (_error) {
        const sanitized = this.sanitizeAuditDebugContext(action, null, rawAdditionalContext, true);
        return {
          parsedAdditionalContext: sanitized.parsedAdditionalContext,
          rawAdditionalContext: sanitized.rawAdditionalContext,
          parseError: true,
        };
      }
    }

    private normalizeAuditTimestamp(value: unknown): string | null {
      if (value instanceof Date) {
        return value.toISOString();
      }
      if (_.isString(value)) {
        const parsed = new Date(value);
        return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
      }
      return null;
    }

    private timestampSortValue(row: UserAuditRow): number {
      const timestamp = this.normalizeAuditTimestamp(row.createdAt) ?? this.normalizeAuditTimestamp(row.updatedAt);
      if (timestamp == null) {
        return 0;
      }
      return new Date(timestamp).getTime();
    }

    private matchesSelectedUserForDirectAudit(selectedUser: AnyRecord, row: UserAuditRow): boolean {
      const rowUser = _.isObject(row.user) ? (row.user as AnyRecord) : {};
      const selectedUserId = String(selectedUser.id ?? '');
      const selectedUsername = _.toLower(String(selectedUser.username ?? ''));
      return (
        String(rowUser.id ?? '') === selectedUserId || _.toLower(String(rowUser.username ?? '')) === selectedUsername
      );
    }

    private matchesSelectedUserForAdminAudit(
      selectedUser: AnyRecord,
      action: string,
      parsedAdditionalContext: unknown
    ): boolean {
      if (!_.isPlainObject(parsedAdditionalContext)) {
        return false;
      }

      const context = parsedAdditionalContext as AnyRecord;
      const selectedUserId = String(selectedUser.id ?? '');
      if (_.includes(['disable-user', 'enable-user'], action)) {
        return String(context.userId ?? '') === selectedUserId;
      }
      if (action === 'link-accounts') {
        return (
          String(context.primaryUserId ?? '') === selectedUserId ||
          String(context.secondaryUserId ?? '') === selectedUserId
        );
      }
      return false;
    }

    private getUserAuditDetails(selectedUser: AnyRecord, action: string, parsedAdditionalContext: unknown): string {
      switch (action) {
        case 'login':
          return 'User logged in';
        case 'logout':
          return 'User logged out';
        case 'disable-user':
          return 'Admin disabled this account';
        case 'enable-user':
          return 'Admin enabled this account';
        case 'link-accounts': {
          if (!_.isPlainObject(parsedAdditionalContext)) {
            return 'Account linking event';
          }
          const context = parsedAdditionalContext as AnyRecord;
          if (String(context.primaryUserId ?? '') === String(selectedUser.id ?? '')) {
            return 'This account was chosen as the primary account during account linking';
          }
          if (String(context.secondaryUserId ?? '') === String(selectedUser.id ?? '')) {
            return 'This account was linked as a secondary alias to another account';
          }
          return 'Account linking event';
        }
        default:
          return String(action ?? '');
      }
    }

    private normalizeUserAuditRecord(selectedUser: AnyRecord, row: UserAuditRow): UserAuditRecord {
      const action = String(row.action ?? '');
      const parsedContext = row.auditContext ?? this.parseUserAuditContext(action, row.additionalContext);
      return {
        id: String(row.id ?? ''),
        timestamp: this.normalizeAuditTimestamp(row.createdAt) ?? this.normalizeAuditTimestamp(row.updatedAt),
        action,
        actor: this.toAuditActor(row.user),
        details: this.getUserAuditDetails(selectedUser, action, parsedContext.parsedAdditionalContext),
        parsedAdditionalContext: parsedContext.parsedAdditionalContext,
        rawAdditionalContext: parsedContext.rawAdditionalContext,
        parseError: parsedContext.parseError,
      };
    }

    private async fetchDirectUserAuditRows(selectedUser: AnyRecord): Promise<UserAuditRow[]> {
      const directAuditActions = ['login', 'logout'];
      try {
        const rows = await UserAudit.find({
          action: directAuditActions,
          or: [{ 'user.id': String(selectedUser.id ?? '') }, { 'user.username': String(selectedUser.username ?? '') }],
        }).meta({
          enableExperimentalDeepTargets: true,
        });
        return rows as unknown as UserAuditRow[];
      } catch (error) {
        this.updateChronicle({ usersOperation: 'fetchDirectUserAuditRows', usersOutcome: 'failed' }, [error]);
        throw new Error(
          `Unable to fetch direct audit records for user ${String(selectedUser.id ?? '')} without an unbounded fallback query.`
        );
      }
    }

    public async getUserAudit(userId: string): Promise<UserAuditResponse> {
      const selectedUser = await User.findOne({ id: userId });
      if (selectedUser == null) {
        throw new Error('User not found');
      }
      const selectedUserRecord = selectedUser as unknown as AnyRecord;
      const selectedUserId = String(selectedUserRecord.id ?? '');
      const adminAuditContextFilters = [
        `"userId":${JSON.stringify(selectedUserId)}`,
        `"primaryUserId":${JSON.stringify(selectedUserId)}`,
        `"secondaryUserId":${JSON.stringify(selectedUserId)}`,
      ];

      const directRows = await this.fetchDirectUserAuditRows(selectedUserRecord);
      const adminRows = (await UserAudit.find({
        action: ['disable-user', 'enable-user', 'link-accounts'],
        or: _.map(adminAuditContextFilters, (contextFilter: string) => ({
          additionalContext: { contains: contextFilter },
        })),
      })) as unknown as UserAuditRow[];

      const matchingDirectRows = _.filter(directRows, (row: UserAuditRow) =>
        this.matchesSelectedUserForDirectAudit(selectedUserRecord, row)
      );
      const matchingAdminRows = _.chain(adminRows)
        .map((row: UserAuditRow) => {
          const auditContext = this.parseUserAuditContext(String(row.action ?? ''), row.additionalContext);
          return {
            ...row,
            auditContext,
          } as UserAuditRow;
        })
        .filter((row: UserAuditRow) => {
          return this.matchesSelectedUserForAdminAudit(
            selectedUserRecord,
            String(row.action ?? ''),
            row.auditContext?.parsedAdditionalContext
          );
        })
        .value();

      const mergedRows = _.values(
        _.keyBy([...matchingDirectRows, ...matchingAdminRows], (row: UserAuditRow) => String(row.id ?? ''))
      );
      const sortedRows = _.orderBy(mergedRows, (row: UserAuditRow) => this.timestampSortValue(row), 'desc');
      const maxRows = 100;
      const truncated = sortedRows.length > maxRows;
      const limitedRows = sortedRows.slice(0, maxRows);

      return {
        records: _.map(limitedRows, (row: UserAuditRow) => this.normalizeUserAuditRecord(selectedUserRecord, row)),
        summary: {
          returnedCount: limitedRows.length,
          truncated,
        },
      };
    }

    protected localAuthInit() {
      // users the default brand's configuration on startup
      // TODO: consider moving late initializing this if possible
      const defAuthConfig = this.getAuthConfig(BrandingService.getDefault().name);
      const usernameField = defAuthConfig.local?.usernameField ?? 'username';
      const passwordField = defAuthConfig.local?.passwordField ?? 'password';
      //
      // --------- Passport --------------
      //
      sails.config.passport = require('passport');
      const LocalStrategy = require('passport-local').Strategy;
      let bcrypt: BcryptLike;
      try {
        bcrypt = require('bcrypt') as BcryptLike;
      } catch (_err) {
        bcrypt = require('bcryptjs') as BcryptLike;
      }
      const passport = sails.config.passport as PassportLike;
      const that = this;
      passport.serializeUser(function (user: AnyRecord, done: DoneCallback) {
        done(null, user.id);
      });
      passport.deserializeUser(function (id: string, done: DoneCallback) {
        User.findOne({
          id: id,
        })
          .populate('roles')
          .exec(async function (err: unknown, user: unknown) {
            if (err != null || _.isEmpty(user)) {
              done(err, user as AnyRecord);
              return;
            }
            that
              .resolveLinkedUserCandidate(user)
              .then(resolvedUser => done(null, resolvedUser as AnyRecord))
              .catch((resolveErr: unknown) => done(resolveErr));
          });
      });

      //
      //  Local Strategy
      //
      passport.use(
        'local',
        new LocalStrategy(
          {
            usernameField: usernameField,
            passwordField: passwordField,
          },
          function (username: string, password: string, done: DoneCallback) {
            User.findOne({
              username: username,
            })
              .populate('roles')
              .exec(function (err: unknown, foundUser: unknown) {
                if (err) {
                  return done(err);
                }
                if (!foundUser) {
                  return done(null, false, {
                    message: 'Incorrect username/password',
                  });
                }

                const foundUserObj = foundUser as UserAttributes & AnyRecord;
                const passwordHash = String(foundUserObj.password ?? '');
                bcrypt.compare(password, passwordHash, function (err: unknown, res: boolean) {
                  if (!res) {
                    return done(null, false, {
                      message: 'Incorrect username/password',
                    });
                  }

                  // Gate disabled users
                  that
                    .assertAuthenticationAllowed(foundUserObj as UserAttributes)
                    .then(async () => {

                      const configLocal = _.get(defAuthConfig, 'local', {});
                      if (that.hasPreSaveTriggerConfigured(configLocal, 'onUpdate')) {
                        that
                          .triggerPreSaveTriggers(foundUserObj, configLocal)
                          .then(async (userAdditionalInfo: AnyRecord) => {
                            const success = that.checkAllTriggersSuccessOrFailure(userAdditionalInfo);
                            if (success) {
                              User.update({
                                username: username,
                              })
                                .set({
                                  additionalAttributes: _.get(userAdditionalInfo, 'additionalAttributes'),
                                })
                                .exec(async function (err: unknown, user: unknown) {
                                  if (err) {
                                    that.updateChronicle({ usersOperation: 'localAuthInit', usersOutcome: 'failed' }, [
                                      err,
                                    ]);
                                    return;
                                  }
                                  if (_.isEmpty(user)) {
                                    that.updateChronicle({ usersOperation: 'localAuthInit', usersOutcome: 'failed' }, [
                                      'No user found',
                                    ]);
                                    return;
                                  }

                                  return;
                                });

                              await that.runLoginPostSaveTriggers(foundUserObj, configLocal, 'onUpdate');

                              return done(null, userAdditionalInfo, {
                                message: 'Logged In Successfully',
                              });
                            } else {
                              return done(null, false, {
                                message: 'All required conditions for login not met',
                              });
                            }
                          });
                      } else {
                        await that.runLoginPostSaveTriggers(foundUserObj, configLocal, 'onUpdate');

                        return done(null, foundUserObj, {
                          message: 'Logged In Successfully',
                        });
                      }
                    })
                    .catch((err: unknown) => {
                      if (err instanceof Error && err.message === 'Account is disabled') {
                        return done(null, false, { message: 'Account is disabled' });
                      }
                      return done(err);
                    }); // end assertAuthenticationAllowed gate
                });
              });
          }
        )
      );
    }

    private hasPreSaveTriggerConfigured(config: unknown, mode: string) {
      let hasPreTrigger = false;
      const preSaveHooks = _.get(config, `hooks.${mode}.pre`, null) as unknown[] | null;
      if (Array.isArray(preSaveHooks)) {
        for (const preSaveHook of preSaveHooks) {
          if (_.has(preSaveHook, 'function') && _.has(preSaveHook, 'options')) {
            hasPreTrigger = true;
          }
        }
      }
      return hasPreTrigger;
    }

    private hasPostSaveTriggerConfigured(config: unknown, mode: string) {
      let hasPreTrigger = false;
      const preSaveHooks = _.get(config, `hooks.${mode}.post`, null) as unknown[] | null;
      if (Array.isArray(preSaveHooks)) {
        for (const preSaveHook of preSaveHooks) {
          if (_.has(preSaveHook, 'function') && _.has(preSaveHook, 'options')) {
            hasPreTrigger = true;
          }
        }
      }
      return hasPreTrigger;
    }

    private hasPostSaveSyncTriggerConfigured(config: unknown, mode: string) {
      let hasPreTrigger = false;
      const preSaveHooks = _.get(config, `hooks.${mode}.postSync`, null) as unknown[] | null;
      if (Array.isArray(preSaveHooks)) {
        for (const preSaveHook of preSaveHooks) {
          if (_.has(preSaveHook, 'function') && _.has(preSaveHook, 'options')) {
            hasPreTrigger = true;
          }
        }
      }
      return hasPreTrigger;
    }

    private checkAllTriggersSuccessOrFailure(user: object) {
      let preTriggersSuccessOrFailure = true;
      const preSaveHooksSuccessOrFailure = _.get(user as unknown, 'additionalInfoFound') as unknown[] | undefined;
      if (_.isArray(preSaveHooksSuccessOrFailure)) {
        for (const preSaveHook of preSaveHooksSuccessOrFailure) {
          const success = _.get(preSaveHook, 'isSuccess');
          if (!success) {
            preTriggersSuccessOrFailure = false;
          }
        }
      }
      return preTriggersSuccessOrFailure;
    }

    //Post login and pre update/create user
    private async triggerPreSaveTriggers(
      user: AnyRecord,
      config: AnyRecord,
      mode: string = 'onUpdate'
    ): Promise<AnyRecord> {
      const preSaveUpdateHooks = _.get(config, `hooks.${mode}.pre`, null) as unknown[] | null;
      this.updateChronicle({ usersPreSaveMode: mode, usersPreSaveHookCount: preSaveUpdateHooks?.length ?? 0 });

      if (_.isArray(preSaveUpdateHooks)) {
        for (let i = 0; i < preSaveUpdateHooks.length; i++) {
          const preSaveUpdateHook = preSaveUpdateHooks[i];
          const preSaveUpdateHookFunctionString = _.get(preSaveUpdateHook, 'function', null);
          if (preSaveUpdateHookFunctionString != null) {
            try {
              const preSaveUpdateHookFunction = eval(preSaveUpdateHookFunctionString);
              const options = _.get(preSaveUpdateHook, 'options', {});
              let failureMode = String(_.get(preSaveUpdateHook, 'failureMode', ''));
              if (_.isUndefined(failureMode) || (failureMode != 'continue' && failureMode != 'stop')) {
                failureMode = 'continue';
              }

              const hookResponse = preSaveUpdateHookFunction(user, options, failureMode);
              user = (await this.resolveHookResponse(hookResponse)) as AnyRecord;
              this.updateChronicle({ usersPreSaveHookIndex: i, usersPreSaveOutcome: 'success' });
            } catch (err) {
              this.updateChronicle({ usersOperation: 'triggerPreSaveTriggers', usersOutcome: 'failed' }, [err]);
              throw err;
            }
          }
        }
      }
      return user;
    }

    //Post login and post update/create user sync
    public async triggerPostSaveSyncTriggers(
      user: AnyRecord,
      config: AnyRecord,
      mode: string = 'onUpdate',
      response: unknown = {}
    ) {
      const postSaveSyncHooks = _.get(config, `hooks.${mode}.postSync`, null) as unknown[] | null;
      this.updateChronicle({ usersPostSaveSyncMode: mode, usersPostSaveSyncHookCount: postSaveSyncHooks?.length ?? 0 });
      if (_.isArray(postSaveSyncHooks)) {
        for (let i = 0; i < postSaveSyncHooks.length; i++) {
          const postSaveSyncHook = postSaveSyncHooks[i];

          const postSaveSyncHooksFunctionString = _.get(postSaveSyncHook, 'function', null);
          if (postSaveSyncHooksFunctionString != null) {
            const postSaveSyncHookFunction = eval(postSaveSyncHooksFunctionString);
            const options = _.get(postSaveSyncHook, 'options', {});
            if (_.isFunction(postSaveSyncHookFunction)) {
              try {
                const hookResponse = postSaveSyncHookFunction(user, options, response);
                response = await this.resolveHookResponse(hookResponse);
                this.updateChronicle({ usersPostSaveSyncHookIndex: i, usersPostSaveSyncOutcome: 'success' });
              } catch (err) {
                this.updateChronicle({ usersOperation: 'triggerPostSaveSyncTriggers', usersOutcome: 'failed' }, [err]);
                throw err;
              }
            } else {
              this.updateChronicle({ usersPostSaveSyncOutcome: 'invalid-hook' }, [
                new Error('Invalid user post-save sync hook.'),
              ]);
            }
          }
        }
      }
      return response;
    }

    /**
     * Run configured user post-save hooks concurrently and return their outcomes in
     * configuration order. Failures are logged and returned as rejected entries;
     * they do not reject the aggregate promise or prevent other hooks from running.
     * Entries without a function are skipped. Observables settle on completion,
     * yielding their last value (undefined for an empty Observable).
     * Each hook has an absolute deadline (postHookTimeoutMs, default 30000ms).
     * Timeout is a rejected outcome; Observable subscriptions are disposed.
     * Unlike postSync hooks, these hooks do not form a sequential response chain.
     */
    public triggerPostSaveTriggers(
      user: AnyRecord,
      config: AnyRecord,
      mode: string = 'onUpdate'
    ): Promise<PromiseSettledResult<unknown>[]> {
      const hooks = _.get(config, `hooks.${mode}.post`, null);
      this.updateChronicle({
        usersPostSaveMode: mode,
        usersPostSaveHookCount: Array.isArray(hooks) ? hooks.length : 0,
      });
      if (!Array.isArray(hooks)) {
        return Promise.resolve([]);
      }
      const configuredTimeout = config.postHookTimeoutMs;
      const timeoutMs =
        typeof configuredTimeout === 'number' &&
        Number.isInteger(configuredTimeout) &&
        configuredTimeout > 0 &&
        configuredTimeout <= 2147483647
          ? configuredTimeout
          : 30000;
      const responses = hooks
        .filter(hook => _.get(hook, 'function', null) != null)
        .map(async hook => {
          const functionString = _.get(hook, 'function');
          try {
            const hookFunction = eval(functionString);
            if (!_.isFunction(hookFunction)) {
              throw new TypeError(`Post save function: '${functionString}' did not resolve to a valid function`);
            }
            const hookResponse = hookFunction(user, _.get(hook, 'options', {}));
            const result = await this.resolvePostHookResponse(hookResponse, timeoutMs);
            this.updateChronicle({ usersPostSaveOutcome: 'success' });
            return result;
          } catch (error) {
            this.updateChronicle({ usersOperation: 'triggerPostSaveTriggers', usersOutcome: 'failed' }, [error]);
            throw error;
          }
        });
      return Promise.allSettled(responses);
    }

    // Start both groups before awaiting regular hooks. postSync retains its
    // sequential response chain and background login timing.
    private async runLoginPostSaveTriggers(user: AnyRecord, config: AnyRecord, mode: string): Promise<void> {
      const completion = this.triggerPostSaveTriggers(user, config, mode);
      if (this.hasPostSaveSyncTriggerConfigured(config, mode)) {
        void this.triggerPostSaveSyncTriggers(user, config, mode).catch(error => {
          sails.log.error('Login postSync hooks failed to complete');
          sails.log.error(error);
        });
      }
      await completion;
    }

    private async resolvePostHookResponse(response: unknown, timeoutMs: number): Promise<unknown> {
      const subscription = new Subscription();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const deadline = new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error(`User post-save hook timed out after ${timeoutMs}ms`)), timeoutMs);
        });
        const completion = isObservable(response)
          ? new Promise<unknown>((resolve, reject) => {
              let value: unknown;
              subscription.add(
                response.subscribe({
                  next: next => {
                    value = next;
                  },
                  error: reject,
                  complete: () => resolve(value),
                })
              );
            })
          : Promise.resolve(response);
        // race attaches rejection handlers even when a Promise rejects after timeout.
        return await Promise.race([completion, deadline]);
      } finally {
        clearTimeout(timer);
        subscription.unsubscribe();
      }
    }

    private resolveHookResponse(hookResponse: unknown) {
      if (isObservable(hookResponse)) {
        return firstValueFrom(hookResponse);
      } else {
        return Promise.resolve(hookResponse);
      }
    }

    protected aafAuthInit = () => {
      this.registerSailsHook('on', 'ready', async () => {
        // uses the default brand's configuration once sails is fully ready
        const defaultBrandName = BrandingService.getDefault().name;
        const defAuthConfig = this.getAuthConfig(defaultBrandName);

        //
        // JWT/AAF Strategy
        //
        const that = this;

        if (defAuthConfig.active != undefined && defAuthConfig.active.indexOf('aaf') != -1) {
          const JwtStrategy = require('passport-jwt').Strategy,
            ExtractJwt = require('passport-jwt').ExtractJwt;
          const configuredAafOpts = (defAuthConfig.aaf?.opts ?? {}) as Record<string, unknown>;
          const aafOpts = Object.assign({}, configuredAafOpts) as Record<string, unknown>;
          aafOpts.passReqToCallback = true;
          // Default JWT options for AAF; allow overrides from config
          const jwtDefaults = {
            issuer: 'https://rapid.aaf.edu.au',
            ignoreNotBefore: true,
            clockTolerance: 120,
          };
          aafOpts.jsonWebTokenOptions = Object.assign(
            {},
            jwtDefaults,
            (configuredAafOpts.jsonWebTokenOptions ?? {}) as Record<string, unknown>
          );
          aafOpts.jwtFromRequest = ExtractJwt.fromBodyField('assertion');

          (sails.config.passport as PassportLike).use(
            'aaf-jwt',
            new JwtStrategy(aafOpts, function (req: Sails.Req, jwt_payload: AnyRecord, done: DoneCallback) {
              const brandName: string = BrandingService.getBrandNameFromReq(req);

              const brand: BrandingModel = BrandingService.getBrand(brandName);

              const authConfig = that.getAuthConfig(brand.name);
              const aafAttributes = authConfig.aaf?.attributesField ?? DEFAULT_AAF_ATTRIBUTES_FIELD;

              const defaultAuthRole = RolesService.getDefAuthenticatedRole(brand);
              let aafDefRoles = [];
              if (defaultAuthRole != undefined) {
                aafDefRoles = _.map(RolesService.getNestedRoles(defaultAuthRole.name, brand.roles), 'id');
              }
              const aafUsernameField = authConfig.aaf?.usernameField ?? DEFAULT_AAF_USERNAME_FIELD;
              const aafUsername = String(jwt_payload[aafUsernameField] ?? '');
              const userName = Buffer.from(aafUsername).toString('base64');
              User.findOne(
                {
                  username: userName,
                },
                function (err: unknown, user: unknown) {
                  if (err) {
                    return done(err, false);
                  }
                  if (user) {
                    const userObj = user as UserAttributes & AnyRecord;
                    // Gate disabled users
                    that
                      .assertAuthenticationAllowed(userObj)
                      .then(async () => {
                        const attrs = (jwt_payload[aafAttributes] ?? {}) as AnyRecord;
                        userObj.name = String(attrs.cn ?? '');
                        userObj.email = String(attrs.mail ?? '').toLowerCase();
                        userObj.displayname = _.isNil(attrs.displayname) ? undefined : String(attrs.displayname);
                        userObj.cn = _.isNil(attrs.cn) ? undefined : String(attrs.cn);
                        userObj.edupersonscopedaffiliation = _.isNil(attrs.edupersonscopedaffiliation)
                          ? undefined
                          : String(attrs.edupersonscopedaffiliation);
                        userObj.edupersontargetedid = _.isNil(attrs.edupersontargetedid)
                          ? undefined
                          : String(attrs.edupersontargetedid);
                        userObj.edupersonprincipalname = _.isNil(attrs.edupersonprincipalname)
                          ? undefined
                          : String(attrs.edupersonprincipalname);
                        userObj.givenname = _.isNil(attrs.givenname) ? undefined : String(attrs.givenname);
                        userObj.surname = _.isNil(attrs.surname) ? undefined : String(attrs.surname);

                        const configAAF = _.get(defAuthConfig, 'aaf', {});
                        if (that.hasPreSaveTriggerConfigured(configAAF, 'onUpdate')) {
                          that
                            .triggerPreSaveTriggers(userObj, configAAF)
                            .then(async (userAdditionalInfo: AnyRecord) => {
                              const success = that.checkAllTriggersSuccessOrFailure(userAdditionalInfo);
                              if (success) {
                                User.update({
                                  username: _.get(userAdditionalInfo, 'username'),
                                })
                                  .set(userAdditionalInfo)
                                  .exec(async function (err: unknown, user: unknown) {
                                    if (err) {
                                      that.updateChronicle({ usersOperation: 'aafAuthInit', usersOutcome: 'failed' }, [
                                        err,
                                      ]);
                                      return done(err, false, { message: 'Error updating user' });
                                    }
                                    if (_.isEmpty(user)) {
                                      that.updateChronicle({ usersOperation: 'aafAuthInit', usersOutcome: 'failed' });
                                      return done('No user found', false, { message: 'No user found' });
                                    }

                                    await that.runLoginPostSaveTriggers(
                                      user as unknown as AnyRecord,
                                      configAAF,
                                      'onUpdate'
                                    );

                                    const updatedUsers = user as AnyRecord[];
                                    that
                                      .resolveLinkedUserCandidate(updatedUsers[0])
                                      .then(resolvedUser =>
                                        done(null, resolvedUser as AnyRecord, {
                                          message: 'Logged In Successfully',
                                        })
                                      )
                                      .catch((resolveErr: unknown) => done(resolveErr, false));
                                    return;
                                  });
                              } else {
                                return done('All required conditions for login not met', false, {
                                  message: 'All required conditions for login not met',
                                });
                              }
                            });
                        } else {
                          User.update({
                            username: userObj.username,
                          })
                            .set(userObj)
                            .exec(async function (err: unknown, user: unknown) {
                              if (err) {
                                that.updateChronicle({ usersOperation: 'aafAuthInit', usersOutcome: 'failed' }, [err]);
                                return done(err, false, { message: 'Error updating user' });
                              }
                              if (_.isEmpty(user)) {
                                that.updateChronicle({ usersOperation: 'aafAuthInit', usersOutcome: 'failed' });
                                return done('No user found', false, { message: 'No user found' });
                              }

                              await that.runLoginPostSaveTriggers(user as unknown as AnyRecord, configAAF, 'onUpdate');

                              const updatedUsers = user as AnyRecord[];
                              that
                                .resolveLinkedUserCandidate(updatedUsers[0])
                                .then(resolvedUser =>
                                  done(null, resolvedUser as AnyRecord, {
                                    message: 'Logged In Successfully',
                                  })
                                )
                                .catch((resolveErr: unknown) => done(resolveErr, false));
                              return;
                            });
                        }
                      })
                      .catch((err: unknown) => {
                        if (err instanceof Error && err.message === 'Account is disabled') {
                          return done(null, false, { message: 'Account is disabled' });
                        }
                        return done(err);
                      }); // end AAF disabled gate
                  } else {
                    // first time login, create with default role
                    const attrs = (jwt_payload[aafAttributes] ?? {}) as AnyRecord;
                    const normalizedUsername = String(userName);
                    const normalizedEmail = String(attrs.mail ?? '').toLowerCase();
                    const normalizedCn = _.isNil(attrs.cn) ? undefined : String(attrs.cn);
                    const normalizedDisplayName = _.isNil(attrs.displayname) ? undefined : String(attrs.displayname);
                    const normalizedEduPersonScopedAffiliation = _.isNil(attrs.edupersonscopedaffiliation)
                      ? undefined
                      : String(attrs.edupersonscopedaffiliation);
                    const normalizedEduPersonTargetedId = _.isNil(attrs.edupersontargetedid)
                      ? undefined
                      : String(attrs.edupersontargetedid);
                    const normalizedEduPersonPrincipalName = _.isNil(attrs.edupersonprincipalname)
                      ? undefined
                      : String(attrs.edupersonprincipalname);
                    const normalizedGivenName = _.isNil(attrs.givenname) ? undefined : String(attrs.givenname);
                    const normalizedSurname = _.isNil(attrs.surname) ? undefined : String(attrs.surname);
                    const normalizedFullName = [normalizedGivenName, normalizedSurname]
                      .filter((value): value is string => !_.isNil(value) && value.trim().length > 0)
                      .join(' ');
                    const normalizedName =
                      normalizedCn ??
                      normalizedDisplayName ??
                      (normalizedFullName.length > 0 ? normalizedFullName : undefined) ??
                      normalizedUsername;
                    let userToCreate: AnyRecord = {
                      username: normalizedUsername,
                      name: normalizedName,
                      email: normalizedEmail,
                      displayname: normalizedDisplayName,
                      cn: normalizedCn,
                      edupersonscopedaffiliation: normalizedEduPersonScopedAffiliation,
                      edupersontargetedid: normalizedEduPersonTargetedId,
                      edupersonprincipalname: normalizedEduPersonPrincipalName,
                      givenname: normalizedGivenName,
                      surname: normalizedSurname,
                      type: 'aaf',
                      roles: aafDefRoles,
                    };

                    const emailAuthorizedCheck = that.checkAuthorizedEmail(
                      String(userToCreate.email ?? ''),
                      brandName,
                      'aaf'
                    );
                    if (!emailAuthorizedCheck) {
                      return done('authorized-email-denied', false);
                    }

                    const configAAF = _.get(defAuthConfig, 'aaf', {});
                    if (that.hasPreSaveTriggerConfigured(configAAF, 'onCreate')) {
                      that
                        .triggerPreSaveTriggers(userToCreate, configAAF, 'onCreate')
                        .then(async (userAdditionalInfo: AnyRecord) => {
                          const success = that.checkAllTriggersSuccessOrFailure(userAdditionalInfo);
                          if (success) {
                            userToCreate = userAdditionalInfo;
                            User.create(userToCreate).exec(async function (err: unknown, newUser: unknown) {
                              if (err) {
                                that.updateChronicle({ usersOperation: 'aafAuthInit', usersOutcome: 'failed' }, [err]);
                                return done(err, false);
                              }

                              await that.runLoginPostSaveTriggers(newUser as AnyRecord, configAAF, 'onCreate');

                              that
                                .resolveLinkedUserCandidate(newUser)
                                .then(resolvedUser => done(null, resolvedUser as AnyRecord))
                                .catch((resolveErr: unknown) => done(resolveErr, false));
                              return;
                            });
                          } else {
                            return done(null, false, { message: 'All required conditions for login not met' });
                          }
                        });
                    } else {
                      User.create(userToCreate).exec(async function (err: unknown, newUser: unknown) {
                        if (err) {
                          that.updateChronicle({ usersOperation: 'aafAuthInit', usersOutcome: 'failed' }, [err]);
                          return done(err, false);
                        }

                        await that.runLoginPostSaveTriggers(newUser as AnyRecord, configAAF, 'onCreate');

                        that
                          .resolveLinkedUserCandidate(newUser)
                          .then(resolvedUser => done(null, resolvedUser as AnyRecord))
                          .catch((resolveErr: unknown) => done(resolveErr, false));
                        return;
                      });
                    }
                  }
                }
              );
            })
          );
        }
      });
    };

    protected openIdConnectAuth = () => {
      this.registerSailsHook('on', 'ready', async () => {
        const defAuthConfig = this.getAuthConfig(BrandingService.getDefault().name);

        if (defAuthConfig.active != undefined && defAuthConfig.active.indexOf('oidc') != -1) {
          const that = this;

          let oidcConfigArray: OidcAuthConfig[] = [];
          if (Array.isArray(defAuthConfig.oidc)) {
            oidcConfigArray = defAuthConfig.oidc;
          } else if (_.isObject(defAuthConfig.oidc) && !_.isEmpty(defAuthConfig.oidc)) {
            oidcConfigArray = [defAuthConfig.oidc as OidcAuthConfig];
          }
          for (const oidcConfig of oidcConfigArray) {
            const oidcOpts = oidcConfig.opts;
            const openIdClient = require('openid-client');
            const { Strategy } = require('openid-client/passport');
            let configured = false;
            let discoverAttemptsCtr = 0;
            while (!configured && discoverAttemptsCtr < oidcConfig.discoverAttemptsMax) {
              discoverAttemptsCtr++;
              try {
                const clientMetadata = (oidcOpts.client ?? {}) as Record<string, unknown>;
                const clientId = String(clientMetadata.client_id ?? '');
                let oidcClientConfig;

                if (_.isString(oidcOpts.issuer)) {
                  const issuerUrl = String(oidcOpts.issuer).replace(/\/+$/, '');

                  const discoveryOptions = issuerUrl.startsWith('http://')
                    ? { execute: [openIdClient.allowInsecureRequests] }
                    : undefined;
                  oidcClientConfig = await openIdClient.discovery(
                    new URL(issuerUrl),
                    clientId,
                    clientMetadata,
                    undefined,
                    discoveryOptions
                  );
                } else {
                  oidcClientConfig = new openIdClient.Configuration(oidcOpts.issuer, clientId, clientMetadata);
                  const configuredIssuer = String((oidcOpts.issuer as Record<string, unknown>)?.issuer ?? '');
                  if (configuredIssuer.startsWith('http://')) {
                    openIdClient.allowInsecureRequests(oidcClientConfig);
                  }
                }
                const serverMetadata = oidcClientConfig.serverMetadata();
                configured = true;

                const verifyCallbackFn = async (req: AnyRecord, tokenSet: AnyRecord, done: DoneCallback) => {
                  try {
                    let userinfo: AnyRecord | undefined;
                    if (oidcConfig.userInfoSource !== 'tokenset_claims') {
                      const tokenClaims = typeof tokenSet.claims === 'function' ? tokenSet.claims() : {};
                      const accessToken = String(tokenSet.access_token ?? '');
                      const subject = String(_.get(tokenClaims, 'sub', ''));
                      if (!_.isEmpty(accessToken) && !_.isEmpty(subject)) {
                        userinfo = await openIdClient.fetchUserInfo(oidcClientConfig, accessToken, subject);
                      }
                    }
                    that.openIdConnectAuthVerifyCallback(
                      oidcConfig as unknown as AnyRecord,
                      serverMetadata as AnyRecord,
                      req,
                      tokenSet,
                      userinfo,
                      done
                    );
                  } catch (err) {
                    done(err, false);
                  }
                };
                let passportIdentifier = 'oidc';
                if (!_.isEmpty(oidcConfig.identifier)) {
                  passportIdentifier = `oidc-${oidcConfig.identifier}`;
                }
                const strategyOptions: AnyRecord = {
                  config: oidcClientConfig,
                  passReqToCallback: true,
                };
                const callbackUrl = _.get(clientMetadata, 'redirect_uris[0]');
                if (_.isString(callbackUrl) && !_.isEmpty(callbackUrl)) {
                  strategyOptions.callbackURL = callbackUrl;
                }
                const authParams = (oidcOpts.params ?? {}) as Record<string, unknown>;
                if (_.isString(authParams.scope) && !_.isEmpty(authParams.scope)) {
                  strategyOptions.scope = authParams.scope;
                }
                const strategy = new Strategy(strategyOptions, verifyCallbackFn);
                const additionalAuthParams = _.omit(authParams, ['scope']);
                const defaultAuthorizationRequestParams = strategy.authorizationRequestParams.bind(strategy);
                strategy.authorizationRequestParams = (req: unknown, options?: AnyRecord) => {
                  const params = defaultAuthorizationRequestParams(req, options);
                  for (const [key, value] of Object.entries(additionalAuthParams)) {
                    if (_.isNil(value)) {
                      continue;
                    }
                    params.set(key, _.isString(value) ? value : JSON.stringify(value));
                  }
                  // Okta requires state even when PKCE is used. openid-client only adds
                  // it automatically when the authorization server does not support PKCE.
                  params.set('state', openIdClient.randomState());
                  return params;
                };
                (sails.config.passport as PassportLike).use(passportIdentifier, strategy);
                sails.log.info(`OIDC is active, client ${passportIdentifier} configured and ready.`);
              } catch (e) {
                this.updateChronicle({ usersOperation: 'openIdConnectAuth', usersOutcome: 'failed' }, [e]);
                await this.sleep(oidcConfig.discoverFailureSleep ?? 1000);
              }
            }
          }
        }
      });
    };

    protected openIdConnectAuthVerifyCallback(
      oidcConfig: AnyRecord,
      issuer: AnyRecord,
      req: AnyRecord,
      tokenSet: AnyRecord,
      userinfo: AnyRecord | undefined = undefined,
      done: DoneCallback
    ) {
      const originalDone = done;
      let rejectionOutcome: string | undefined;
      done = (error, user, info) => {
        // The controller records errors passed to passport, including string rejections.
        this.updateChronicle({
          usersOperation: 'openIdConnectAuthVerifyCallback',
          usersAuthOutcome: rejectionOutcome ?? (error ? 'failure' : user ? 'success' : 'rejected'),
          usersAuthUserId: _.get(user, 'id'),
        });
        originalDone(error, user, info);
      };
      const that = this;
      this.updateChronicle({ usersAuthProvider: 'oidc', usersAuthOutcome: 'processing' });
      const session = (req.session ?? {}) as AnyRecord;
      const query = (req.query ?? {}) as AnyRecord;
      const logoutFromAuthServer = _.get(oidcConfig, 'logoutFromAuthServer', true);
      if (logoutFromAuthServer) {
        session.logoutUrl = issuer.end_session_endpoint;
        const postLogoutUris = (_.get(oidcConfig.opts, 'client.post_logout_redirect_uris', []) ?? []) as string[];
        if (!_.isEmpty(postLogoutUris)) {
          session.logoutUrl = `${session.logoutUrl}?post_logout_redirect_uri=${postLogoutUris[0]}`;
        }
      } else {
        session.logoutUrl = sails.config.auth.postLogoutRedir;
      }
      req.session = session;
      if (session.redirUrl != null) {
        //the session url changes after login so we lose this value if we don't put it on the queru string
        query.redirUrl = session.redirUrl;
        req.query = query;
      }

      const tokenClaims = typeof tokenSet.claims === 'function' ? tokenSet.claims() : {};

      if (_.isUndefined(userinfo)) {
        userinfo = tokenClaims as AnyRecord;
      }
      if (oidcConfig.debugMode === true) {
        sails.log.info(
          'OIDC debug mode is active, intentionally failing the login, and redirecting to failure page with all details of this login attempt.'
        );
        const err = {
          userinfo: userinfo,
          claims: tokenClaims,
          tokenSet: tokenSet,
        };
        session.errorTextRaw = JSON.stringify(err, null, 2);
        return done(null, false);
      }
      const brandName = (session.branding as string | undefined) ?? BrandingService.getDefault().name;
      const brand: BrandingModel = BrandingService.getBrand(brandName);
      const claimsMappings = (oidcConfig.claimMappings ?? {}) as AnyRecord;
      let userName = '';
      const tmpUserName = String(_.get(userinfo, claimsMappings['username'] as string, ''));
      const claimsMappingOptions = (oidcConfig.claimMappingOptions ?? {}) as Record<string, unknown>;
      let usernameToLowercase = false;
      if (!_.isUndefined(claimsMappingOptions) && !_.isEmpty(claimsMappingOptions)) {
        usernameToLowercase = !!claimsMappingOptions['usernameToLowercase'];
      }

      if (usernameToLowercase) {
        userName = tmpUserName.toLowerCase();
      } else {
        userName = tmpUserName;
      }
      const defAuthRole = RolesService.getDefAuthenticatedRole(brand);
      const defAuthRoleName = defAuthRole?.name ?? 'Researcher';
      const openIdConnectDefRoles = _.map(RolesService.getNestedRoles(defAuthRoleName, brand.roles), 'id');

      // This can occur when the claim mappings are incorrect or a login was cancelled
      if (_.isEmpty(userName)) {
        rejectionOutcome = 'missing-username';
        this.updateChronicle({ usersAuthOutcome: 'missing-username' }, [new Error('OIDC username claim is missing.')]);
        return done(null, null, {
          message: 'Rejected as username does not have a value',
        });
      }

      User.findOne(
        {
          username: userName,
        },
        function (err: unknown, user: unknown) {
          if (err) {
            return done(err, false);
          }
          if (user) {
            const userObj = user as UserAttributes & AnyRecord;
            // Gate disabled users
            that
              .assertAuthenticationAllowed(userObj)
              .then(async () => {
                that.updateChronicle({ usersUserUpdate: 'processing' });
                const additionalAttributesMapping = claimsMappings['additionalAttributes'];
                userObj.additionalAttributes = that.mapAdditionalAttributes(
                  userinfo,
                  (typeof additionalAttributesMapping === 'object' && additionalAttributesMapping != null
                    ? additionalAttributesMapping
                    : {}) as Record<string, string>
                );
                userObj.name = String(_.get(userinfo, (claimsMappings['name'] as string) ?? '', ''));
                userObj.email = String(_.get(userinfo, (claimsMappings['email'] as string) ?? '', '')).toLowerCase();
                const displayName = _.get(userinfo, (claimsMappings['displayName'] as string) ?? '');
                const commonName = _.get(userinfo, (claimsMappings['cn'] as string) ?? '');
                const givenName = _.get(userinfo, (claimsMappings['givenname'] as string) ?? '');
                const surname = _.get(userinfo, (claimsMappings['surname'] as string) ?? '');
                userObj.displayname = _.isNil(displayName) ? undefined : String(displayName);
                userObj.cn = _.isNil(commonName) ? undefined : String(commonName);
                userObj.givenname = _.isNil(givenName) ? undefined : String(givenName);
                userObj.surname = _.isNil(surname) ? undefined : String(surname);

                if (that.hasPreSaveTriggerConfigured(oidcConfig, 'onUpdate')) {
                  that
                    .triggerPreSaveTriggers(userObj, oidcConfig as AnyRecord)
                    .then(async (userAdditionalInfo: AnyRecord) => {
                      const success = that.checkAllTriggersSuccessOrFailure(userAdditionalInfo);
                      if (success) {
                        User.update({
                          username: _.get(userAdditionalInfo, 'username'),
                        })
                          .set(userAdditionalInfo)
                          .exec(async function (err: unknown, user: unknown) {
                            if (err) {
                              that.updateChronicle(
                                { usersOperation: 'openIdConnectAuthVerifyCallback', usersOutcome: 'failed' },
                                [err]
                              );
                              return done(err, false);
                            }
                            if (_.isEmpty(user)) {
                              that.updateChronicle({
                                usersOperation: 'openIdConnectAuthVerifyCallback',
                                usersOutcome: 'failed',
                              });
                              return done('No user found', false);
                            }

                            await that.runLoginPostSaveTriggers(
                              user as unknown as AnyRecord,
                              oidcConfig as AnyRecord,
                              'onUpdate'
                            );

                            const updatedUsers = user as AnyRecord[];

                            that
                              .resolveLinkedUserCandidate(updatedUsers[0])
                              .then(resolvedUser => done(null, resolvedUser as AnyRecord))
                              .catch((resolveErr: unknown) => done(resolveErr, false));
                            return;
                          });
                      } else {
                        return done('All required conditions for login not met', false);
                      }
                    });
                } else {
                  User.update({
                    username: userObj.username,
                  })
                    .set(userObj)
                    .exec(async function (err: unknown, user: unknown) {
                      if (err) {
                        that.updateChronicle(
                          { usersOperation: 'openIdConnectAuthVerifyCallback', usersOutcome: 'failed' },
                          [err]
                        );
                        return done(err, false);
                      }
                      if (_.isEmpty(user)) {
                        that.updateChronicle({
                          usersOperation: 'openIdConnectAuthVerifyCallback',
                          usersOutcome: 'failed',
                        });
                        return done('No user found', false);
                      }

                      await that.runLoginPostSaveTriggers(
                        user as unknown as AnyRecord,
                        oidcConfig as AnyRecord,
                        'onUpdate'
                      );

                      const updatedUsers = user as AnyRecord[];
                      that
                        .resolveLinkedUserCandidate(updatedUsers[0])
                        .then(resolvedUser => done(null, resolvedUser as AnyRecord))
                        .catch((resolveErr: unknown) => done(resolveErr, false));
                      return;
                    });
                }
              })
              .catch((err: unknown) => {
                if (err instanceof Error && err.message === 'Account is disabled') {
                  return done(null, false, { message: 'Account is disabled' });
                }
                return done(err);
              }); // end OIDC disabled gate
          } else {
            let userToCreate: AnyRecord;
            try {
              const additionalAttributesMapping = claimsMappings['additionalAttributes'];
              const additionalAttributes = that.mapAdditionalAttributes(
                userinfo,
                (typeof additionalAttributesMapping === 'object' && additionalAttributesMapping != null
                  ? additionalAttributesMapping
                  : {}) as Record<string, string>
              );
              // first time login, create with default role
              userToCreate = {
                username: userName,
                name: _.get(userinfo, (claimsMappings['name'] as string) ?? ''),
                email: String(_.get(userinfo, (claimsMappings['email'] as string) ?? '', '')).toLowerCase(),
                displayname: _.get(userinfo, (claimsMappings['displayName'] as string) ?? ''),
                cn: _.get(userinfo, (claimsMappings['cn'] as string) ?? ''),
                givenname: _.get(userinfo, (claimsMappings['givenname'] as string) ?? ''),
                surname: _.get(userinfo, (claimsMappings['surname'] as string) ?? ''),
                type: 'oidc',
                roles: openIdConnectDefRoles,
                additionalAttributes: additionalAttributes,
              };
            } catch (e) {
              that.updateChronicle({ usersOperation: 'openIdConnectAuthVerifyCallback', usersOutcome: 'failed' }, [e]);
              return done(e, false);
            }

            const emailAuthorizedCheck = that.checkAuthorizedEmail(String(userToCreate.email ?? ''), brandName, 'oidc');
            if (!emailAuthorizedCheck) {
              return done('authorized-email-denied', false);
            }

            if (that.hasPreSaveTriggerConfigured(oidcConfig, 'onCreate')) {
              that
                .triggerPreSaveTriggers(userToCreate, oidcConfig as AnyRecord)
                .then(async (userAdditionalInfo: AnyRecord) => {
                  const success = that.checkAllTriggersSuccessOrFailure(userAdditionalInfo);
                  if (success) {
                    User.create(userAdditionalInfo).exec(async function (err: unknown, newUser: unknown) {
                      if (err) {
                        that.updateChronicle(
                          { usersOperation: 'openIdConnectAuthVerifyCallback', usersOutcome: 'failed' },
                          [err]
                        );
                        return done(err, false);
                      }

                      await that.runLoginPostSaveTriggers(newUser as AnyRecord, oidcConfig as AnyRecord, 'onCreate');

                      that
                        .resolveLinkedUserCandidate(newUser)
                        .then(resolvedUser => done(null, resolvedUser as AnyRecord))
                        .catch((resolveErr: unknown) => done(resolveErr, false));
                      return;
                    });
                  } else {
                    return done('All required conditions for login not met', false);
                  }
                });
            } else {
              User.create(userToCreate).exec(async function (err: unknown, newUser: unknown) {
                if (err) {
                  that.updateChronicle({ usersOperation: 'openIdConnectAuthVerifyCallback', usersOutcome: 'failed' }, [
                    err,
                  ]);
                  return done(err, false);
                }

                await that.runLoginPostSaveTriggers(newUser as AnyRecord, oidcConfig as AnyRecord, 'onCreate');

                that
                  .resolveLinkedUserCandidate(newUser)
                  .then(resolvedUser => done(null, resolvedUser as AnyRecord))
                  .catch((resolveErr: unknown) => done(resolveErr, false));
                return;
              });
            }
          }
        }
      );
    }

    protected bearerTokenAuthInit = () => {
      const BearerStrategy = require('passport-http-bearer').Strategy;
      const that = this;
      (sails.config.passport as PassportLike).use(
        'bearer',
        new BearerStrategy(function (token: string, done: DoneCallback) {
          if (!_.isEmpty(token) && !_.isUndefined(token)) {
            const tokenHash = crypto.createHash('sha256').update(token).digest('base64');
            User.findOne({
              token: tokenHash,
            })
              .populate('roles')
              .exec(async function (err: unknown, user: unknown) {
                if (err) {
                  return done(err);
                }
                if (!user) {
                  return done(null, false);
                }
                // Gate disabled users
                that
                  .assertAuthenticationAllowed(user as UserAttributes)
                  .then(async () => {
                    that
                      .resolveLinkedUserCandidate(user)
                      .then(resolvedUser =>
                        done(null, resolvedUser as AnyRecord, {
                          scope: 'all',
                        })
                      )
                      .catch((resolveErr: unknown) => done(resolveErr));
                  })
                  .catch((err: unknown) => {
                    if (err instanceof Error && err.message === 'Account is disabled') {
                      return done(null, false);
                    }
                    return done(err);
                  });
                return;
              });
          } else {
            // empty token, deny
            return done(null, false);
          }
        })
      );
    };

    protected initDefAdmin = (defRoles: AnyRecord[], defAdminRole: AnyRecord) => {
      const authConfig = this.getAuthConfig(BrandingService.getDefault().name);
      const usernameField = authConfig.local?.usernameField ?? 'username';
      const passwordField = authConfig.local?.passwordField ?? 'password';
      const defAdminUsers = (defAdminRole.users ?? []) as AnyRecord[];
      let defaultUser = _.find(defAdminUsers, (o: AnyRecord) => {
        return o[usernameField] == authConfig.local?.default?.adminUser;
      }) as AnyRecord | undefined;

      if (defaultUser == null) {
        defaultUser = {
          type: 'local',
          name: 'Local Admin',
        } as AnyRecord;
        defaultUser[usernameField] = authConfig.local?.default?.adminUser;
        defaultUser[passwordField] = authConfig.local?.default?.adminPw;
        defaultUser['email'] = authConfig.local?.default?.email;
        if (authConfig.local?.default?.token) {
          defaultUser['token'] = crypto.createHash('sha256').update(authConfig.local.default.token).digest('base64');
        }

        return super.getObservable<UserModel>(User.create(defaultUser)).pipe(
          flatMap(defUser => {
            // START Sails 1.0 upgrade
            const defRoleIds = _.map(defRoles, (o: AnyRecord) => {
              return o.id;
            }) as Array<string | number>;
            const defUserId = (defUser as AnyRecord).id as string | number;
            let q = User.addToCollection(defUserId, 'roles').members(defRoleIds);
            // END Sails 1.0 upgrade
            return super.getObservable<Record<string, unknown>>(q, 'exec', 'simplecb').pipe(
              flatMap(_dUser => {
                return from(defRoles).pipe(
                  map(roleObserved => {
                    const role: AnyRecord = roleObserved as AnyRecord;
                    // START Sails 1.0 upgrade
                    // role.users.add(defUser.id)
                    const roleId = role.id as string | number;
                    q = Role.addToCollection(roleId, 'users').members([defUserId]);
                    // END Sails 1.0 upgrade
                    return super.getObservable<Record<string, unknown>>(q, 'exec', 'simplecb');
                  })
                );
              }),
              last(),
              flatMap(_lastRole => {
                return of({
                  defUser: defUser,
                  defRoles: defRoles,
                });
              })
            );
          })
        );
      } else {
        return of({
          defUser: defaultUser,
          defRoles: defRoles,
        });
      }
    };

    protected mapAdditionalAttributes(profile: unknown, attributeMappings: Record<string, string>) {
      const additionalAttributes: Record<string, unknown> = {};
      for (const attributeMapping in attributeMappings) {
        additionalAttributes[attributeMapping] = _.get(profile, attributeMapping);
      }
      return additionalAttributes;
    }

    /**
     * Creates a user audit record
     *
     */
    public addUserAuditEvent = (user: unknown, action: string, additionalContext: unknown) => {
      // ignore audit events for users with no user, which had crashed the app when user has already logged out
      if (_.isEmpty(user)) {
        this.updateChronicle({ usersAuditAction: action, usersAuditOutcome: 'no-user' });
        return firstValueFrom(of(null));
      }
      const auditEvent: Record<string, unknown> = {};
      const userObj: Record<string, unknown> = typeof user === 'object' && user !== null
        ? Object.fromEntries(Object.entries(user))
        : {};
      const securityActor: Record<string, unknown> = {
        id: userObj.id, username: userObj.username, email: userObj.email,
        additionalAttributes: userObj.additionalAttributes,
      };
      if (!_.isEmpty(userObj.password)) {
        delete userObj.password;
        _.unset(user, 'password');
      }
      userObj.additionalAttributes = this.stringifyObject(userObj.additionalAttributes);
      auditEvent['user'] = userObj;
      auditEvent['action'] = action;
      auditEvent['additionalContext'] = this.stringifyObject(additionalContext);
      this.updateChronicle({ usersAuditAction: action, usersAuditUserId: userObj.id, usersAuditOutcome: 'submitted' });
      return firstValueFrom(super.getObservable<Record<string, unknown>>(UserAudit.create(auditEvent))).then(result => {
        // Capture structured attributes before the legacy audit JSON serialization.
        // Class instances (RequestDetails) are valid context, but only selected fields leave the portal.
        try {
          if (typeof SecurityEventService !== 'undefined') {
            const context: Record<string, unknown> = {};
            for (const key of ['brandId', 'portalId', 'branding', 'method', 'path', 'ip', 'userAgent', 'userId', 'primaryUserId', 'primaryUsername', 'secondaryUserId', 'secondaryUsername', 'rolesMerged', 'recordsRewritten']) {
              const value: unknown = _.get(additionalContext, key);
              if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') context[key] = value;
            }
            void SecurityEventService.emitFromUserAudit(securityActor, action, context).catch(() => {
              sails.log.error('Failed to emit user audit security event');
            });
          }
        } catch { sails.log.error('Failed to emit user audit security event'); }
        return result;
      });
    };

    stringifyObject(object: unknown): unknown {
      return JSON.stringify(object, function (key, value) {
        if (typeof value === 'function') {
          return 'function-property-not-exported';
        } else {
          return value;
        }
      });
    }

    /**
     * @return User: the newly created user
     *
     */
    public addLocalUser = (username: string, name: string, email: string, password: string): Observable<UserModel> => {
      const authConfig = this.getAuthConfig(BrandingService.getDefault().name);
      const usernameField = authConfig.local?.usernameField ?? 'username';
      const passwordField = authConfig.local?.passwordField ?? 'password';

      return this.getUserWithUsername(username).pipe(
        flatMap(user => {
          if (user) {
            return throwError(new Error(`Username already exists`));
          } else {
            return this.findUsersWithEmail(email, null, null).pipe(
              flatMap(emailCheck => {
                if (_.size(emailCheck) > 0) {
                  return throwError(new Error(`Email already exists, it must be unique`));
                } else {
                  const newUser: Record<string, unknown> = {
                    type: 'local',
                    name: name,
                  };
                  if (!_.isEmpty(email)) {
                    newUser['email'] = email;
                  }
                  newUser[usernameField] = username;
                  newUser[passwordField] = password;
                  return super.getObservable<UserModel>(User.create(newUser));
                }
              })
            );
          }
        })
      );
    };

    private getSearchService() {
      return sails.services[sails.config.search.serviceName];
    }

    /**
    @return Object {
          defUser: the default admin user
          defRoles: the default brand's roles
        }
    */
    public bootstrap = (defRoles: unknown) => {
      const defAdminRole = RolesService.getAdminFromRoles(defRoles as RoleModel[]);
      return of(defAdminRole).pipe(
        flatMap(defAdminRole => {
          this.localAuthInit();
          this.aafAuthInit();
          this.openIdConnectAuth();
          this.bearerTokenAuthInit();
          return this.initDefAdmin(defRoles as AnyRecord[], defAdminRole as unknown as AnyRecord);
        })
      );
    };

    public getUserWithUsername = (username: string): Observable<UserModel | null> => {
      return this.getObservable<UserModel | null>(
        User.findOne({
          username: username,
        }).populate('roles')
      );
    };

    public getUserWithId = (userid: string | number): Observable<UserModel | null> => {
      return this.getObservable<UserModel | null>(
        User.findOne({
          id: userid,
        }).populate('roles')
      );
    };

    /**
     * @return Collection of all users (local and AAF)
     */
    public getUsers = (): Observable<UserModel[]> => {
      return super.getObservable<UserModel[]>(User.find({}).populate('roles'));
    };

    private getRoleJunction() {
      // Waterline generates the junction model and its foreign keys.
      const userModel = User as unknown as { schema: Record<string, { referenceIdentity: string; on: string }> };
      const association = userModel.schema?.roles;
      const junction = sails.models?.[association?.referenceIdentity] as unknown as RoleJunction | undefined;
      const foreignKeys = Object.entries(junction?.schema ?? {}).filter(([, attr]) => attr.references);
      const userKey = foreignKeys.find(([, attr]) => attr.columnName === association?.on)?.[0];
      const roleKey = foreignKeys.find(([key]) => key !== userKey)?.[0];
      if (!junction || !userKey || !roleKey) throw new Error('Role membership storage is unavailable');
      return { junction, userKey, roleKey };
    }

    private async findInIdBatches<T>(
      ids: readonly ModelId[],
      find: (batch: ModelId[]) => PromiseLike<T[]>
    ): Promise<T[]> {
      const results: T[] = [];
      for (const batch of _.chunk(ids, ID_BATCH_SIZE)) {
        for (const row of await find(batch)) results.push(row);
      }
      return results;
    }

    private uniqueModelIds(ids: readonly (ModelId | null | undefined)[]): Map<string, ModelId> {
      const uniqueIds = new Map<string, ModelId>();
      for (const id of ids) {
        if (id != null && id !== '') uniqueIds.set(String(id), id);
      }
      return uniqueIds;
    }

    private async attachRolesToUsers<T extends UserAttributes>(users: T[]): Promise<void> {
      if (users.length === 0) return;

      const { junction, userKey, roleKey } = this.getRoleJunction();
      const usersById = new Map<string, T>();
      for (const user of users) {
        if (user.id != null && user.id !== '') usersById.set(String(user.id), user);
        user.roles = [];
      }
      const memberships = await this.findInIdBatches([...usersById.values()].map(user => user.id), ids =>
        junction.find({ [userKey]: ids })
      );
      const usersByRoleId = new Map<string, { id: ModelId; users: Set<T> }>();
      for (const row of memberships) {
        const user = usersById.get(String(row[userKey] ?? ''));
        const roleId = row[roleKey];
        if (!user || roleId == null || roleId === '') continue;
        const key = String(roleId);
        const members = usersByRoleId.get(key) ?? { id: roleId, users: new Set<T>() };
        members.users.add(user);
        usersByRoleId.set(key, members);
      }

      const roleIds = [...usersByRoleId.values()].map(members => members.id);
      const roles = await this.findInIdBatches(roleIds, async id => (await Role.find({ id })) as RoleModel[]);
      // Mongo's populate uses an unsorted role lookup. Use the role IDs to keep
      // the order consistent across users and batches.
      roles.sort((a, b) => String(a.id).localeCompare(String(b.id)));
      for (const role of roles) {
        for (const user of usersByRoleId.get(String(role.id ?? ''))?.users ?? []) {
          user.roles!.push(role);
        }
      }
    }

    /** Retrieve brand role members and active linked secondaries. */
    public getUsersForBrand = (
      brand: BrandingModel | string,
      signIn?: string,
      activeLinks?: readonly UserLinkAttributes[]
    ): Observable<UserModel[]> => {
      const brandId = typeof brand === 'string' ? brand : _.get(brand, 'id');
      if (_.isEmpty(brandId)) {
        return of([]);
      }

      return defer(async () => {
        const [usersForSignIn, roles, links] = await Promise.all([
          signIn ? User.find({ type: signIn }) as PromiseLike<UserModel[]> : null,
          signIn ? [] : Role.find({ branding: brandId }) as PromiseLike<RoleModel[]>,
          activeLinks ?? (typeof UserLink !== 'undefined'
            ? UserLink.find({ brandId, status: 'active' }) as PromiseLike<UserLinkAttributes[]>
            : []),
        ]);
        const linkedSecondaryIds = this.uniqueModelIds(links.map(link => link.secondaryUserId));
        let users = usersForSignIn;
        if (users === null) {
          const brandRoleIds = this.uniqueModelIds(roles.map(role => role.id));
          let memberIds = new Map<string, ModelId>();
          if (brandRoleIds.size > 0) {
            const { junction, userKey, roleKey } = this.getRoleJunction();
            const memberships = await this.findInIdBatches([...brandRoleIds.values()], ids =>
              junction.find({ [roleKey]: ids })
            );
            memberIds = this.uniqueModelIds(memberships.map(row => row[userKey]));
          }
          for (const [key, id] of linkedSecondaryIds) {
            if (!memberIds.has(key)) memberIds.set(key, id);
          }
          users = await this.findInIdBatches([...memberIds.values()], async id =>
            (await User.find({ id })) as UserModel[]
          );
        }
        await this.attachRolesToUsers(users);
        // A role or membership can change between the two junction reads.
        return users.filter(user => linkedSecondaryIds.has(String(user.id ?? '')) || this.hasRoleInBrand(user, brandId));
      });
    };

    public getEffectiveUser = (userOrId: unknown): Observable<UserModel | null> => {
      if (_.isEmpty(userOrId)) {
        return of(null);
      }

      if (_.isString(userOrId) || _.isNumber(userOrId)) {
        return this.getUserWithId(String(userOrId)).pipe(
          flatMap(user => {
            if (user != null) {
              return this.getEffectiveUser(user);
            }
            return this.getUserWithUsername(String(userOrId)).pipe(
              flatMap(userByUsername => {
                if (userByUsername != null) {
                  return this.getEffectiveUser(userByUsername);
                }
                return of(null);
              })
            );
          })
        );
      }

      const userObj = userOrId as UserModel;
      this.normalizeAccountLinkState(userObj);
      if (_.isEmpty(userObj.linkedPrimaryUserId)) {
        return of(userObj as UserModel);
      }

      return this.getUserWithId(String(userObj.linkedPrimaryUserId)).pipe(
        map(primaryUser => {
          if (primaryUser == null) {
            return userObj as UserModel;
          }
          return primaryUser;
        })
      );
    };

    public getLinkedAccounts = (primaryUserId: string | UserModel): Observable<UserLinkResponse> => {
      return from(
        (async () => {
          const primaryUser = await firstValueFrom(this.getEffectiveUser(primaryUserId));
          if (_.isEmpty(primaryUser)) {
            throw new Error(`No such user with id:${primaryUserId}`);
          }

          const primaryUserObj = primaryUser as UserModel;
          const links =
            typeof UserLink !== 'undefined'
              ? await UserLink.find({ primaryUserId: String(primaryUserObj.id ?? ''), status: 'active' })
              : [];
          const secondaryIds = _.map(links as AnyRecord[], (link: unknown) =>
            String((link as AnyRecord).secondaryUserId ?? '')
          );
          const secondaryUsers = _.isEmpty(secondaryIds) ? [] : await User.find({ id: secondaryIds }).populate('roles');
          const secondaryUsersById = _.keyBy(secondaryUsers as UserModel[], (user: UserModel) => String(user.id ?? ''));
          const linkedAccounts = _.compact(
            _.map(links as AnyRecord[], (link: unknown) => {
              const linkObj = link as AnyRecord;
              const secondary = secondaryUsersById[String(linkObj.secondaryUserId ?? '')];
              if (_.isEmpty(secondary)) {
                return null;
              }
              this.normalizeAccountLinkState(secondary);
              return this.toLinkedUserSummary(secondary, linkObj.createdAt as string | Date | undefined);
            })
          );

          return {
            primary: this.toLinkedUserSummary(primaryUserObj),
            linkedAccounts: linkedAccounts,
          };
        })()
      );
    };

    public searchLinkCandidates = (
      query: string,
      brandId: string,
      excludeUserId?: string
    ): Observable<LinkedUserSummary[]> => {
      const queryText = _.trim(query);
      return from(
        (async () => {
          const userWhere: AnyRecord = {
            accountLinkState: 'active',
            loginDisabled: { '!=': true },
          };

          if (!_.isEmpty(excludeUserId)) {
            userWhere.id = { '!=': String(excludeUserId) };
          }

          if (!_.isEmpty(queryText)) {
            userWhere.or = [
              { username: { contains: queryText } },
              { name: { contains: queryText } },
              { email: { contains: queryText } },
            ];
          }

          const users = (await User.find(userWhere)) as UserAttributes[];
          await this.attachRolesToUsers(users);
          const enrichedUsers = await this.enrichUsersWithEffectiveDisabledState(users);
          let primaryUserIdsWithLinkedAccounts = new Set<string>();
          if (typeof UserLink !== 'undefined' && !_.isEmpty(enrichedUsers)) {
            const candidateUserIds = _.map(enrichedUsers, (user: UserAttributes) => String(user.id ?? ''));
            const activeLinks = await this.findInIdBatches(candidateUserIds, async primaryUserId =>
              (await UserLink.find({ status: 'active', primaryUserId })) as UserLinkAttributes[]
            );
            primaryUserIdsWithLinkedAccounts = new Set(activeLinks.map(link => String(link.primaryUserId ?? '')));
          }

          return _.chain(enrichedUsers)
            .map(user => {
              this.normalizeAccountLinkState(user);
              return user;
            })
            .filter(user => {
              if (user.effectiveLoginDisabled === true) {
                return false;
              }
              if (String(user.id ?? '') === String(excludeUserId ?? '')) {
                return false;
              }
              if (String(user.accountLinkState ?? 'active') !== 'active') {
                return false;
              }
              if (primaryUserIdsWithLinkedAccounts.has(String(user.id ?? ''))) {
                return false;
              }
              const hasBrandRole = this.hasRoleInBrand(user, brandId);
              const hasNoRoles = _.isEmpty(user.roles);
              if (!hasBrandRole && !hasNoRoles) {
                return false;
              }
              return true;
            })
            .map(user => this.toLinkedUserSummary(user))
            .sortBy(['name', 'username'])
            .value();
        })()
      );
    };

    public linkAccounts = (
      primaryUserId: string,
      secondaryUserId: string,
      actor: string,
      brandId: string
    ): Observable<UserLinkResponse> => {
      return from(
        (async () => {
          if (_.isEmpty(primaryUserId) || _.isEmpty(secondaryUserId)) {
            throw new Error('Both primary and secondary users are required');
          }

          const primaryEffective = await firstValueFrom(this.getEffectiveUser(primaryUserId));
          const secondaryUser = await firstValueFrom(this.getUserWithId(secondaryUserId));
          if (_.isEmpty(primaryEffective) || _.isEmpty(secondaryUser)) {
            throw new Error('Both users must exist before linking');
          }

          const primaryUser = primaryEffective as UserModel;
          const secondaryUserObj = secondaryUser as UserModel;
          this.normalizeAccountLinkState(primaryUser);
          this.normalizeAccountLinkState(secondaryUserObj);

          const primaryDisabledState = await this.resolveEffectiveDisabledState(primaryUser);
          if (primaryDisabledState.effectiveLoginDisabled) {
            throw new Error('Cannot link accounts: primary user is disabled');
          }

          if (String(primaryUser.id ?? '') === String(secondaryUserObj.id ?? '')) {
            throw new Error('Cannot link a user to itself');
          }
          if (String(primaryUser.accountLinkState ?? 'active') === 'linked-alias') {
            throw new Error('Primary user cannot be a linked alias');
          }
          if (
            !_.isEmpty(secondaryUserObj.linkedPrimaryUserId) &&
            String(secondaryUserObj.linkedPrimaryUserId) !== String(primaryUser.id ?? '')
          ) {
            throw new Error('Secondary user is already linked to another primary account');
          }
          if (!this.hasRoleInBrand(primaryUser, brandId)) {
            throw new Error('Primary user must already belong to the current brand');
          }

          const secondaryBrandRoles = this.getRolesForBrand(secondaryUserObj, brandId);
          const secondaryForeignRoles = _.filter((secondaryUserObj.roles as unknown[]) ?? [], (role: unknown) => {
            const roleObj = role as AnyRecord;
            const branding = roleObj.branding as string | AnyRecord | undefined;
            const roleBrandId = _.isObject(branding)
              ? String((branding as AnyRecord).id ?? '')
              : String(branding ?? '');
            return roleBrandId !== brandId;
          });
          if (!_.isEmpty(secondaryForeignRoles)) {
            throw new Error('Secondary user belongs to a different brand and cannot be linked here');
          }

          const existingLink =
            typeof UserLink !== 'undefined'
              ? await UserLink.findOne({ secondaryUserId: String(secondaryUserObj.id ?? ''), status: 'active' })
              : null;
          if (!_.isEmpty(existingLink)) {
            throw new Error('Secondary user is already linked');
          }

          const secondaryOwnLinks =
            typeof UserLink !== 'undefined'
              ? await UserLink.findOne({ primaryUserId: String(secondaryUserObj.id ?? ''), status: 'active' })
              : null;
          if (!_.isEmpty(secondaryOwnLinks)) {
            throw new Error('Secondary user already has linked accounts');
          }

          if (typeof UserLink !== 'undefined') {
            await UserLink.create({
              primaryUserId: String(primaryUser.id ?? ''),
              primaryUsername: String(primaryUser.username ?? ''),
              secondaryUserId: String(secondaryUserObj.id ?? ''),
              secondaryUsername: String(secondaryUserObj.username ?? ''),
              brandId: brandId,
              status: 'active',
              createdBy: actor,
            });
          }

          const primaryBrandRoleIds = new Set(
            _.map(this.getRolesForBrand(primaryUser, brandId), (role: unknown) => String((role as AnyRecord).id ?? ''))
          );
          const secondaryBrandRoleIds = _.map(secondaryBrandRoles, (role: unknown) =>
            String((role as AnyRecord).id ?? '')
          );
          const roleIdsToMerge = _.filter(secondaryBrandRoleIds, roleId => !primaryBrandRoleIds.has(roleId));
          if (!_.isEmpty(roleIdsToMerge)) {
            const addRoleQuery = User.addToCollection(String(primaryUser.id ?? ''), 'roles').members(roleIdsToMerge);
            await firstValueFrom(this.getObservable(addRoleQuery, 'exec', 'simplecb'));
          }

          const retainedSecondaryRoleIds = _.map(
            _.filter((secondaryUserObj.roles as unknown[]) ?? [], (role: unknown) => {
              const roleObj = role as AnyRecord;
              const branding = roleObj.branding as string | AnyRecord | undefined;
              const roleBrandId = _.isObject(branding)
                ? String((branding as AnyRecord).id ?? '')
                : String(branding ?? '');
              return roleBrandId !== brandId;
            }),
            (role: unknown) => String((role as AnyRecord).id ?? '')
          );
          const replaceRoleQuery = User.replaceCollection(String(secondaryUserObj.id ?? ''), 'roles').members(
            retainedSecondaryRoleIds
          );
          await firstValueFrom(this.getObservable(replaceRoleQuery, 'exec', 'simplecb'));

          await User.update({ id: String(secondaryUserObj.id ?? '') }).set({
            token: '',
            accountLinkState: 'linked-alias',
            linkedPrimaryUserId: String(primaryUser.id ?? ''),
          });

          const recordsRewritten = await this.rewriteLinkedRecordAuthorizations(primaryUser, secondaryUserObj, actor);

          await this.addUserAuditEvent({ username: actor }, 'link-accounts', {
            primaryUserId: primaryUser.id,
            primaryUsername: primaryUser.username,
            secondaryUserId: secondaryUserObj.id,
            secondaryUsername: secondaryUserObj.username,
            brandId: brandId,
            rolesMerged: roleIdsToMerge.length,
            recordsRewritten: recordsRewritten,
          });

          const linkedAccounts = await firstValueFrom(this.getLinkedAccounts(primaryUser as UserModel));
          return {
            ...linkedAccounts,
            impact: {
              recordsRewritten: recordsRewritten,
              rolesMerged: roleIdsToMerge.length,
            },
          };
        })()
      );
    };

    public setUserKey = (userid: string | number, uuid: string | null): Observable<UserModel> => {
      const uuidHash = _.isEmpty(uuid)
        ? null
        : crypto
            .createHash('sha256')
            .update(uuid as string)
            .digest('base64');
      return this.getUserWithId(userid).pipe(
        flatMap(user => {
          if (user) {
            const q = User.update(
              {
                id: userid,
              },
              {
                token: uuidHash,
              }
            );
            return this.getObservable<UserModel[]>(q, 'exec', 'node').pipe(
              map((updatedUsers: UserModel[]) => updatedUsers[0] ?? user)
            );
          } else {
            return throwError(new Error('No such user with id:' + userid));
          }
        })
      );
    };

    public updateUserDetails = (
      userid: string | number,
      name: string,
      email: string,
      password: string
    ): Observable<UserModel[]> => {
      const authConfig = this.getAuthConfig(BrandingService.getDefault().name);
      const passwordField = authConfig.local?.passwordField ?? 'password';
      return this.getUserWithId(userid).pipe(
        flatMap(user => {
          if (user) {
            const update: Record<string, unknown> = {
              name: name,
            };

            if (!_.isEmpty(email)) {
              update['email'] = email;
            }

            if (!_.isEmpty(password)) {
              let bcrypt: BcryptLike;
              try {
                bcrypt = require('bcrypt') as BcryptLike;
              } catch (_err) {
                bcrypt = require('bcryptjs') as BcryptLike;
              }
              const salt = bcrypt.genSaltSync(10);
              update[passwordField] = bcrypt.hashSync(password, salt);
            }
            const q = User.update(
              {
                id: userid,
              },
              update
            );
            return this.getObservable<UserModel[]>(q, 'exec', 'simplecb');
          } else {
            return throwError(new Error('No such user with id:' + userid));
          }
        })
      );
    };

    /** Only called after Passport has established an interactive sign-in session. */
    public async recordSuccessfulLogin(user: { id?: unknown }): Promise<void> {
      if (!user?.id) throw new Error('Missing sign-in user');
      await User.update({ id: this.signInIdentities.get(user) ?? String(user.id) }).set({ lastLogin: new Date().toISOString() });
    }

    private async assertAdminRoleRetained(user: UserModel, newRoleIds: Array<string | number>): Promise<void> {
      for (const role of user.roles ?? []) {
        if (role.name !== 'Admin' || newRoleIds.map(String).includes(String(role.id))) continue;
        const brandId = String((role.branding as unknown as AnyRecord)?.id ?? role.branding);
        const members = await firstValueFrom(this.getUsersForBrand(brandId));
        const enriched = await this.enrichUsersWithEffectiveDisabledState(members);
        if (!enriched.some(member => String(member.id) !== String(user.id) &&
          member.accountLinkState !== 'linked-alias' && !member.effectiveLoginDisabled &&
          (member.roles as RoleModel[]).some(item => String(item.id) === String(role.id)))) {
          throw new Error('The last active Admin cannot be removed');
        }
      }
    }

    public async updateUserRolesForBrand(brand: BrandingModel, userId: string, names: string[]): Promise<void> {
      const user = await firstValueFrom(this.getUserWithId(userId));
      if (!user || !this.hasRoleInBrand(user, brand.id) || user.accountLinkState === 'linked-alias') {
        throw new Error('User not found in this brand or is a linked account');
      }
      const roles = await firstValueFrom(RolesService.getRolesWithBrand(brand));
      if (!Array.isArray(names) || !names.length || names.some(name => !roles.some(role => role.name === name))) {
        throw new Error('Please assign at least one valid role for this brand');
      }
      const foreignIds = (user.roles ?? []).filter(role => !this.getRolesForBrand(user as unknown as UserAttributes, brand.id).some(item => item.id === role.id)).map(role => role.id);
      await firstValueFrom(this.updateUserRoles(userId, [...foreignIds, ...roles.filter(role => names.includes(role.name)).map(role => role.id)]));
    }

    /** Replace a sole brand membership by updating its junction row in one database write.
     * Waterline replaceCollection deletes then inserts, so cannot provide this guarantee.
     */
    public async removeRoleForBrand(brand: BrandingModel, userId: string, roleId: string): Promise<RoleModel[]> {
      const user = await firstValueFrom(this.getUserWithId(userId));
      const current = this.getRolesForBrand(user as unknown as UserAttributes, brand.id);
      if (!user || user.accountLinkState === 'linked-alias' || !current.some(role => String(role.id) === roleId)) {
        throw new Error('User membership not found in this brand');
      }
      const remaining = current.filter(role => String(role.id) !== roleId);
      const roles = await firstValueFrom(RolesService.getRolesWithBrand(brand));
      if (!remaining.length) {
        const defaultRole = RolesService.getDefUnathenticatedRole({ ...brand, roles });
        if (!defaultRole || String(defaultRole.id) === roleId) {
          throw new Error('Assign another role first; the only role is already the default role or the default is unavailable');
        }
        remaining.push(defaultRole as unknown as AnyRecord);
      }
      const newIds = [...(user.roles ?? []).filter(role => String(role.id) !== roleId).map(role => role.id), ...remaining.map(role => String(role.id))];
      await this.assertAdminRoleRetained(user, newIds);
      const { junction, userKey, roleKey } = this.getRoleJunction();
      const where = { [userKey]: userId, [roleKey]: roleId };
      const changed = current.length === 1
        ? await junction.updateOne(where).set({ [roleKey]: remaining[0].id })
        : await junction.destroyOne(where);
      if (!changed) throw new Error('Membership changed; reload before retrying');
      return roles.filter(role => remaining.some(item => String(item.id) === String(role.id)));
    }

    public updateUserRoles = (userid: string | number, newRoleIds: Array<string | number>): Observable<UserModel> => {
      return this.getUserWithId(userid).pipe(
        flatMap(async user => {
          if (user) {
            if (_.isEmpty(newRoleIds) || newRoleIds.length == 0) {
              throw new Error('Please assign at least one role');
            }
            await this.assertAdminRoleRetained(user, newRoleIds);
            // START Sails 1.0 upgrade
            const q = User.replaceCollection(user.id, 'roles').members(newRoleIds);
            // END Sails 1.0 upgrade
            return await firstValueFrom(this.getObservable<UserModel>(q, 'exec', 'simplecb'));
          } else {
            throw new Error('No such user with id:' + userid);
          }
        })
      );
    };

    private updateUserAfterLogin(user: unknown, done: (err: unknown, user: unknown) => void) {
      const userObj = user as AnyRecord;
      User.update({
        username: userObj.username,
      })
        .set(userObj)
        .exec((err: unknown, user: unknown) => {
          if (err) {
            this.updateChronicle({ usersOperation: 'updateUserAfterLogin', usersOutcome: 'failed' }, [err]);
            return done(err, false);
          }
          if (_.isEmpty(user)) {
            this.updateChronicle({ usersOperation: 'updateUserAfterLogin', usersOutcome: 'failed' });
            return done('No user found', false);
          }

          const updatedUsers = user as AnyRecord[];
          return done(null, updatedUsers[0]);
        });
    }

    public hasRole(user: unknown, targetRole: unknown): RoleModel {
      const userObj = user as AnyRecord;
      const targetRoleObj = targetRole as AnyRecord;
      return _.find(userObj.roles as AnyRecord[], (role: unknown) => {
        return (role as AnyRecord).id == targetRoleObj.id;
      }) as unknown as RoleModel;
    }

    public findUsersWithName(name: string, brandId: string, source: unknown = null) {
      const query = {
        name: {
          contains: name,
        },
      };
      // S2TEST-21
      return this.findUsersWithQuery(query, brandId, source);
    }
    // S2TEST-21
    public findUsersWithEmail(email: string, brandId: string | null, source: unknown = null) {
      const query = {
        email: {
          contains: email,
        },
      };
      return this.findUsersWithQuery(query, brandId, source);
    }
    // S2TEST-21
    public findUsersWithQuery(query: unknown, brandId: string | null, source: unknown = null): Observable<UserModel[]> {
      const queryObj = (query ?? {}) as AnyRecord;
      if (!_.isEmpty(source) && !_.isUndefined(source) && !_.isNull(source)) {
        queryObj['type'] = source;
      }
      return this.getObservable<UserModel[]>(User.find(queryObj).populate('roles')).pipe(
        flatMap(users => {
          if (brandId) {
            _.remove(users, (user: unknown) => {
              const userObj = user as AnyRecord;
              const isInBrand = _.find(userObj.roles as AnyRecord[], (role: unknown) => {
                return (role as AnyRecord).branding == brandId;
              });
              return !isInBrand;
            });
          }
          return of(users);
        })
      );
    }

    /**
     *
     * Find all records that the user is intended to have access to and assign actual access using their userId.
     * This is used as users or services may want to provide access for a user to a record but due to single sign-on solutions,
     * we're not able to reliably determine the username before they login to the system for the first time.
     *
     **/
    public async findAndAssignAccessToRecords(pendingValue: string, userid: string): Promise<number> {
      const effectiveUser = await firstValueFrom(this.getEffectiveUser(userid));
      const effectiveUsername = _.get(effectiveUser, 'username', userid) as string;
      const records = await Record.find({
        or: [
          {
            'authorization.editPending': pendingValue,
          },
          {
            'authorization.viewPending': pendingValue,
          },
        ],
      }).meta({
        enableExperimentalDeepTargets: true,
      });
      const recordsArr = records as unknown[];
      if (_.isEmpty(recordsArr)) {
        return 0;
      }

      let updated = 0;
      for (const record of recordsArr) {
        const recordObj = record as AnyRecord;
        const response = await RecordsService.provideUserAccessAndRemovePendingAccess(
          recordObj.redboxOid as string,
          effectiveUsername,
          pendingValue
        );
        if (!response.wasPersisted()) {
          throw new Error(`Pending record access mutation failed (request ${response.requestId}).`);
        }
        updated += 1;
      }
      return updated;
    }

    /**
     * Check whether an email is authorized.
     * @param email The email to check.
     * @param branding The branding name.
     * @param authType The auth type ('aaf' or 'oidc').
     * @returns True if email is authorized or authorization check is disabled, otherwise false if email is not allowed.
     * @private
     */
    public checkAuthorizedEmail(email: string, branding: string, authType: string): boolean {
      const config = _.get(sails.config.brandingAware(branding), 'authorizedDomainsEmails', {}) as AuthorizedDomainsEmails;
      const result = evaluateAuthorizedEmail(email, config, authType);
      const details = result.reason === 'denied' ? { usersAuthProvider: authType } : {};
      // Retain sign-in outcome logging; never log an address or the matched rule.
      const level = result.reason === 'disabled' || !result.allowed ? 'warn' : 'debug';
      this.updateChronicle({ usersEmailAccessOutcome: result.reason, ...details }, [], level);
      return result.allowed;
    }
  }
}

declare global {
  let UsersService: Services.Users;
}
