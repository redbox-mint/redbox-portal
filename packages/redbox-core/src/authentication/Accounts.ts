import _ from 'lodash';
import { Observable, Subscription, of, firstValueFrom, isObservable, defer } from 'rxjs';
import { mergeMap as flatMap, map } from 'rxjs/operators';
import { type IdentityRepositories, type IdentityRows } from '../persistence/identity/IdentityRepositories';
import { identityProfilePatch } from '../persistence/identity/profile';
import type { UserAttributes } from '../persistence/rows';
import { evaluateAuthorizedEmail } from '../utilities/AuthorizedEmailAccess';
import type { BrandingModel } from '../model/storage/BrandingModel';
import type { RoleModel } from '../model/storage/RoleModel';
import type { AuthorizedDomainsEmails } from '../configmodels/AuthorizedDomainsEmails';
import type { ILogger } from '@researchdatabox/sails-ng-common';
export type AnyRecord = Record<string, unknown>;
const DEFAULT_AAF_ATTRIBUTES_FIELD = 'https://aaf.edu.au/attributes';
const DEFAULT_AAF_USERNAME_FIELD = 'sub';
export interface AuthBrandConfig {
  active?: string[];
  local?: {
    postHookTimeoutMs?: number;
    hooks?: AnyRecord;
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
    hooks?: AnyRecord;
    postHookTimeoutMs?: number;
    defaultRole?: string;
    usernameField?: string;
    attributesField?: string;
    opts?: Record<string, unknown>;
  };
  oidc?: OidcAuthConfig | OidcAuthConfig[];
}

export interface OidcAuthConfig {
  identifier?: string;
  hooks?: AnyRecord;
  postHookTimeoutMs?: number;
  opts: {
    issuer: unknown;
    client: unknown;
    params?: Record<string, unknown>;
  };
  discoverAttemptsMax?: number;
  discoverFailureSleep?: number;
  userInfoSource?: string;
}

export interface AuthenticationAccountsInput {
  readonly repository: Pick<
    IdentityRepositories,
    'one' | 'create' | 'update' | 'replaceMemberships' | 'verifyPassword'
  >;
  readonly log: ILogger;
  readonly postLogoutRedirect?: string;
  defaultBrand(): BrandingModel;
  getBrand(name: string): BrandingModel;
  authConfig(name: string): AuthBrandConfig;
  defaultAuthenticatedRole(brand: BrandingModel): RoleModel | undefined;
  nestedRoles(name: string, roles: RoleModel[]): RoleModel[];
  authorizedEmails(brand: string): Partial<AuthorizedDomainsEmails>;
  resolveHook(name: string): (...args: unknown[]) => unknown;
  event(info: Record<string, unknown>, errors?: unknown[], level?: 'debug' | 'info' | 'warn'): void;
}
export class AuthenticationRejected extends Error {}
function isRecord(value: unknown): value is AnyRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// identityProfilePatch also supports administration. Login hooks may only enrich these fields.
const profileFields = [
  'name',
  'email',
  'additionalAttributes',
  'displayname',
  'cn',
  'edupersonscopedaffiliation',
  'edupersontargetedid',
  'edupersonprincipalname',
  'givenname',
  'surname',
];

function oidcUsername(config: AnyRecord, info: AnyRecord): string {
  const mapping = String(_.get(config, 'claimMappings.username', ''));
  const username = String(_.get(info, mapping) ?? '');
  return _.get(config, 'claimMappingOptions.usernameToLowercase') === true ? username.toLowerCase() : username;
}
/** Local credentials share one implementation between the pilot and full login flow. */
export async function localCredentialUser(
  repository: Pick<IdentityRepositories, 'one' | 'verifyPassword'>,
  username: string,
  password: string
) {
  const user = await repository.one('user', { username }, { populate: ['roles'] });
  return user?.type === 'local' && (await repository.verifyPassword(String(user.id), password)) ? user : null;
}
export class AuthenticationAccounts {
  public constructor(private readonly input: AuthenticationAccountsInput) {}
  protected updateChronicle(
    info: Record<string, unknown>,
    errors: unknown[] = [],
    level: 'debug' | 'info' | 'warn' = 'debug'
  ): void {
    this.input.event(info, errors, level);
  }
  public getAuthConfig(brandName: string): AuthBrandConfig {
    return this.input.authConfig(brandName) ?? {};
  }
  public normalizeAccountLinkState(user: UserAttributes | null | undefined): void {
    if (user != null && _.isEmpty(user.accountLinkState)) {
      user.accountLinkState = 'active';
    }
  }
  public async resolveLinkedUserCandidate(user: unknown): Promise<AnyRecord | null> {
    if (_.isEmpty(user)) {
      return null;
    }
    const resolved = await firstValueFrom(this.getEffectiveUser(user));
    return resolved;
  }
  public async resolveEffectiveDisabledState(user: UserAttributes): Promise<{
    effectiveLoginDisabled: boolean;
    disabledByPrimaryUserId?: string;
    disabledByPrimaryUsername?: string;
  }> {
    if (user.loginDisabled === true) {
      return { effectiveLoginDisabled: true };
    }
    if (!_.isEmpty(user.linkedPrimaryUserId)) {
      const primaryUser = await firstValueFrom(this.getUserWithId(String(user.linkedPrimaryUserId)));
      if (primaryUser != null && primaryUser.loginDisabled === true) {
        return {
          effectiveLoginDisabled: true,
          disabledByPrimaryUserId: String(primaryUser.id ?? ''),
          disabledByPrimaryUsername: String(primaryUser.username ?? ''),
        };
      }
    }
    return { effectiveLoginDisabled: false };
  }
  public async assertAuthenticationAllowed(user: UserAttributes): Promise<void> {
    const state = await this.resolveEffectiveDisabledState(user);
    if (state.effectiveLoginDisabled) {
      throw new Error('Account is disabled');
    }
  }
  public hasPreSaveTriggerConfigured(config: unknown, mode: string) {
    const hooks: unknown = _.get(config, `hooks.${mode}.pre`);
    return Array.isArray(hooks) && hooks.some(hook => _.has(hook, 'function') && _.has(hook, 'options'));
  }
  public checkAllTriggersSuccessOrFailure(user: object) {
    const outcomes: unknown = _.get(user, 'additionalInfoFound');
    if (!Array.isArray(outcomes)) return true;
    // Every required result must be present. Array.every skips holes.
    for (const outcome of outcomes) {
      if (!_.get(outcome, 'isSuccess')) return false;
    }
    return true;
  }
  public async triggerPreSaveTriggers(
    user: AnyRecord,
    config: AnyRecord,
    mode: string = 'onUpdate'
  ): Promise<AnyRecord> {
    const preSaveUpdateHooks: unknown = _.get(config, `hooks.${mode}.pre`, null);
    this.updateChronicle({
      usersPreSaveMode: mode,
      usersPreSaveHookCount: Array.isArray(preSaveUpdateHooks) ? preSaveUpdateHooks.length : 0,
    });

    if (_.isArray(preSaveUpdateHooks)) {
      for (let i = 0; i < preSaveUpdateHooks.length; i++) {
        const preSaveUpdateHook = preSaveUpdateHooks[i];
        const preSaveUpdateHookFunctionString = _.get(preSaveUpdateHook, 'function', null);
        if (preSaveUpdateHookFunctionString != null) {
          try {
            const preSaveUpdateHookFunction = this.input.resolveHook(String(preSaveUpdateHookFunctionString));
            const options = _.get(preSaveUpdateHook, 'options', {});
            const failureMode = _.get(preSaveUpdateHook, 'failureMode') === 'stop' ? 'stop' : 'continue';

            const hookResponse = preSaveUpdateHookFunction(user, options, failureMode);
            const next = await this.resolveHookResponse(hookResponse);
            if (!isRecord(next)) throw new AuthenticationRejected('Invalid authentication hook result');
            user = next;
            this.updateChronicle({ usersPreSaveHookIndex: i, usersPreSaveOutcome: 'success' });
          } catch (err) {
            this.updateChronicle({ usersOperation: 'triggerPreSaveTriggers', usersOutcome: 'failed' }, [
              new Error('User hook failed'),
            ]);
            throw err;
          }
        }
      }
    }
    return user;
  }
  public async triggerPostSaveSyncTriggers(
    user: AnyRecord | AnyRecord[],
    config: AnyRecord,
    mode: string = 'onUpdate',
    response: unknown = {}
  ) {
    const postSaveSyncHooks: unknown = _.get(config, `hooks.${mode}.postSync`, null);
    this.updateChronicle({
      usersPostSaveSyncMode: mode,
      usersPostSaveSyncHookCount: Array.isArray(postSaveSyncHooks) ? postSaveSyncHooks.length : 0,
    });
    if (_.isArray(postSaveSyncHooks)) {
      for (let i = 0; i < postSaveSyncHooks.length; i++) {
        const postSaveSyncHook = postSaveSyncHooks[i];

        const postSaveSyncHooksFunctionString = _.get(postSaveSyncHook, 'function', null);
        if (postSaveSyncHooksFunctionString != null) {
          const postSaveSyncHookFunction = this.input.resolveHook(String(postSaveSyncHooksFunctionString));
          const options = _.get(postSaveSyncHook, 'options', {});
          if (_.isFunction(postSaveSyncHookFunction)) {
            try {
              const hookResponse = postSaveSyncHookFunction(user, options, response);
              response = await this.resolveHookResponse(hookResponse);
              this.updateChronicle({ usersPostSaveSyncHookIndex: i, usersPostSaveSyncOutcome: 'success' });
            } catch (err) {
              this.updateChronicle({ usersOperation: 'triggerPostSaveSyncTriggers', usersOutcome: 'failed' }, [
                new Error('User hook failed'),
              ]);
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
  public triggerPostSaveTriggers(
    user: AnyRecord | AnyRecord[],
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
          const hookFunction = this.input.resolveHook(String(functionString));
          if (!_.isFunction(hookFunction)) {
            throw new TypeError('Invalid user post-save hook');
          }
          const hookResponse = hookFunction(user, _.get(hook, 'options', {}));
          const result = await this.resolvePostHookResponse(hookResponse, timeoutMs);
          this.updateChronicle({ usersPostSaveOutcome: 'success' });
          return result;
        } catch (error) {
          this.updateChronicle({ usersOperation: 'triggerPostSaveTriggers', usersOutcome: 'failed' }, [
            new Error('User post-save hook failed'),
          ]);
          throw error;
        }
      });
    return Promise.allSettled(responses);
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

  public resolveHookResponse(hookResponse: unknown) {
    if (isObservable(hookResponse)) {
      return firstValueFrom(hookResponse);
    } else {
      return Promise.resolve(hookResponse);
    }
  }
  // A primary can represent several concurrent alias logins. Never attach the
  // authenticated ID to a shared repository row or trust an ID from the caller.
  readonly #authenticatedIds = new WeakMap<AnyRecord, string>();

  /** Called by the session owner only after interactive sign-in succeeds. */
  public async recordSuccessfulLogin(result: AnyRecord): Promise<void> {
    const id = this.#authenticatedIds.get(result);
    if (!id) throw new AuthenticationRejected('Unknown authentication result');
    const rows = await this.input.repository.update('user', { id }, { lastLogin: new Date().toISOString() });
    if (rows.length !== 1 || String(rows[0].id) !== id) throw new Error('Login timestamp target unavailable');
  }

  public async authenticateLocal(username: string, password: string): Promise<AnyRecord | null> {
    const user = await localCredentialUser(this.input.repository, username, password);
    if (!user) return null;
    const config = this.getAuthConfig(this.input.defaultBrand().name).local ?? {};
    return this.saveProfile(user, config, user, true);
  }

  private async saveExternalProfile(brand: BrandingModel, profile: AnyRecord, config: AnyRecord): Promise<AnyRecord> {
    const existing = await this.input.repository.one('user', { username: profile.username });
    if (!existing && !this.checkAuthorizedEmail(String(profile.email ?? ''), brand.name, String(profile.type)))
      throw new AuthenticationRejected('authorized-email-denied');
    return this.saveProfile(profile, config, existing, false);
  }

  private async saveProfile(
    profile: AnyRecord,
    config: AnyRecord,
    existing: IdentityRows['user'] | null,
    local: boolean
  ): Promise<AnyRecord> {
    if (existing) await this.assertAuthenticationAllowed(existing);
    const mode = existing ? 'onUpdate' : 'onCreate';
    const original = existing ? { ...existing, ...profile, type: existing.type, roles: existing.roles } : profile;
    let candidate = structuredClone(original);
    if (this.hasPreSaveTriggerConfigured(config, mode)) {
      candidate = await this.triggerPreSaveTriggers(candidate, config, mode);
      if (!this.checkAllTriggersSuccessOrFailure(candidate))
        throw new AuthenticationRejected('All required conditions for login not met');
    }
    for (const key of ['id', 'username', 'type', 'linkedPrimaryUserId', 'accountLinkState', 'loginDisabled']) {
      if (candidate[key] !== original[key])
        throw new AuthenticationRejected('Authentication hook changed the account identity');
    }
    const fields = _.pick(candidate, profileFields);
    let saved: IdentityRows['user'];
    let subject: AnyRecord | AnyRecord[];
    if (existing) {
      const patch = identityProfilePatch(fields, existing);
      const rows =
        local && !Object.keys(patch).length
          ? [existing]
          : await this.input.repository.update('user', { id: existing.id }, patch);
      if (!rows[0]) throw new AuthenticationRejected('No user found');
      // Preserve populated local roles and the historical external update array.
      saved = local ? { ...existing, ...patch } : rows[0];
      subject = local ? candidate : rows;
    } else {
      saved = await this.input.repository.create('user', {
        ...fields,
        username: profile.username,
        type: profile.type,
        roles: profile.roles,
      });
      subject = saved;
    }
    const authenticated = structuredClone(saved);
    const postSubject = structuredClone(subject);
    await this.triggerPostSaveTriggers(postSubject, config, mode);
    await this.triggerPostSaveSyncTriggers(postSubject, config, mode);
    const effective = await this.resolveLinkedUserCandidate(authenticated);
    if (!effective) throw new AuthenticationRejected('No user found');
    if (effective.loginDisabled === true) throw new AuthenticationRejected('Account is disabled');
    const result = structuredClone(effective);
    this.#authenticatedIds.set(result, authenticated.id);
    return result;
  }

  public async authenticateOidc(
    config: AnyRecord,
    issuer: AnyRecord,
    context: { session: AnyRecord; query?: AnyRecord },
    tokens: AnyRecord,
    userinfo?: AnyRecord
  ): Promise<AnyRecord | null> {
    const { session } = context;
    if (config.debugMode === true) throw new AuthenticationRejected('oidc-debug-mode');
    delete session.logoutUrl;
    if (_.get(config, 'logoutFromAuthServer', true)) {
      const endpoint = issuer.end_session_endpoint;
      const redirect = _.get(config, 'opts.client.post_logout_redirect_uris[0]');
      if (typeof endpoint === 'string') {
        const url = new URL(endpoint);
        const clientId = _.get(config, 'opts.client.client_id');
        if (typeof clientId === 'string') url.searchParams.set('client_id', clientId);
        if (typeof redirect === 'string') url.searchParams.set('post_logout_redirect_uri', redirect);
        session.logoutUrl = url.toString();
      }
    } else session.logoutUrl = this.input.postLogoutRedirect;
    const claims: unknown = userinfo ?? (typeof tokens.claims === 'function' ? tokens.claims() : {});
    const info = isRecord(claims) ? claims : {};
    const mappings = isRecord(config.claimMappings) ? config.claimMappings : {};
    const username = oidcUsername(config, info);
    if (!username) throw new AuthenticationRejected('Rejected as username does not have a value');
    const brand = this.input.getBrand(String(session.branding ?? this.input.defaultBrand().name));
    const role = this.input.defaultAuthenticatedRole(brand);
    const profile: AnyRecord = {
      username,
      type: 'oidc',
      roles: this.input.nestedRoles(role?.name ?? 'Researcher', brand.roles).map(item => item.id),
      additionalAttributes: this.mapAdditionalAttributes(
        info,
        isRecord(mappings.additionalAttributes) ? mappings.additionalAttributes : {}
      ),
    };
    for (const [field, mapping] of Object.entries({
      name: 'name',
      email: 'email',
      displayname: 'displayName',
      cn: 'cn',
      givenname: 'givenname',
      surname: 'surname',
    })) {
      const value: unknown = _.get(info, String(mappings[mapping] ?? ''));
      profile[field] = value == null ? undefined : String(value);
    }
    profile.email = String(profile.email ?? '').toLowerCase();
    return this.saveExternalProfile(brand, profile, config);
  }

  public async authenticateAaf(brand: BrandingModel, payload: AnyRecord): Promise<AnyRecord | null> {
    const auth = this.getAuthConfig(brand.name);
    const config = auth.aaf ?? {};
    const username = String(payload[String(config.usernameField ?? DEFAULT_AAF_USERNAME_FIELD)] ?? '');
    if (!username) throw new AuthenticationRejected('Missing AAF username');
    const attributes = payload[String(config.attributesField ?? DEFAULT_AAF_ATTRIBUTES_FIELD)];
    if (!isRecord(attributes)) throw new AuthenticationRejected('Invalid AAF attributes');
    const attrs = attributes;
    const profile: AnyRecord = {
      username: Buffer.from(username).toString('base64'),
      type: 'aaf',
      email: String(attrs.mail ?? '').toLowerCase(),
    };
    for (const field of [
      'displayname',
      'cn',
      'edupersonscopedaffiliation',
      'edupersontargetedid',
      'edupersonprincipalname',
      'givenname',
      'surname',
    ])
      if (attrs[field] != null) profile[field] = String(attrs[field]);
    profile.name =
      profile.cn ??
      profile.displayname ??
      ([profile.givenname, profile.surname].filter(Boolean).join(' ') || profile.username);
    const role = this.input.defaultAuthenticatedRole(brand);
    profile.roles = role ? this.input.nestedRoles(role.name, brand.roles).map(item => item.id) : [];
    return this.saveExternalProfile(brand, profile, config);
  }

  public mapAdditionalAttributes(profile: unknown, attributeMappings: AnyRecord) {
    const additionalAttributes: Record<string, unknown> = {};
    for (const attributeMapping of Object.keys(attributeMappings)) {
      const value: unknown = _.get(profile, attributeMapping);
      if (value !== undefined) additionalAttributes[attributeMapping] = value;
    }
    return additionalAttributes;
  }
  public getUserWithUsername(username: string): Observable<IdentityRows['user'] | null> {
    return defer(() => this.input.repository.one('user', { username }, { populate: ['roles'] }));
  }
  public getUserWithId(userid: string | number): Observable<IdentityRows['user'] | null> {
    return defer(() => this.input.repository.one('user', { id: userid }, { populate: ['roles'] }));
  }
  public getEffectiveUser(userOrId: unknown): Observable<AnyRecord | null> {
    if (_.isEmpty(userOrId)) {
      return of(null);
    }

    if (_.isString(userOrId) || _.isNumber(userOrId)) {
      if (!/^[a-f\d]{24}$/i.test(String(userOrId)))
        return this.getUserWithUsername(String(userOrId)).pipe(
          flatMap(user => (user ? this.getEffectiveUser(user) : of(null)))
        );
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

    if (!isRecord(userOrId)) return of(null);
    const userObj = { ...userOrId };
    if (_.isEmpty(userObj.accountLinkState)) userObj.accountLinkState = 'active';
    if (_.isEmpty(userObj.linkedPrimaryUserId)) return of(userObj);
    return this.getUserWithId(String(userObj.linkedPrimaryUserId)).pipe(map(primary => primary ?? userObj));
  }
  public checkAuthorizedEmail(email: string, branding: string, authType: string): boolean {
    const config = this.input.authorizedEmails(branding);
    const result = evaluateAuthorizedEmail(email, config, authType);
    const details = result.reason === 'denied' ? { usersAuthProvider: authType } : {};
    // Retain sign-in outcome logging; never log an address or the matched rule.
    const level = result.reason === 'disabled' || !result.allowed ? 'warn' : 'debug';
    this.updateChronicle({ usersEmailAccessOutcome: result.reason, ...details }, [], level);
    return result.allowed;
  }
}
