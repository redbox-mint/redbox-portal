import assert from 'node:assert/strict';
import { installOidcAuthentication } from '../../src/http/express/identityProviders';
import { expect } from 'chai';
import * as sinon from 'sinon';
import { of, throwError, Subject, EMPTY, Observable, firstValueFrom } from 'rxjs';
import { AuthenticationAccounts } from '../../src/authentication/Accounts';
import { Services } from '../../src/identity/Users';
import { BrandingModel } from '../../src/model/storage/BrandingModel';
import { createSinonStubLogger } from '../logger.test';

describe('Owned user and authentication contracts', () => {
  let UsersService: Services.Users;
  let accounts: AuthenticationAccounts;
  let rules: sinon.SinonStub;
  let event: sinon.SinonStub;
  let one: sinon.SinonStub;
  let list: sinon.SinonStub;
  let memberships: sinon.SinonStub;

  beforeEach(() => {
    const brand = new BrandingModel();
    brand.id = 'brand-1';
    const defaultBrand = () => brand;
    const log = createSinonStubLogger(sinon);
    list = sinon.stub().resolves([]);
    memberships = sinon.stub().resolves([]);
    one = sinon.stub().resolves(null);
    const repository = { list, memberships, one, create: sinon.stub(),
      update: sinon.stub(), replaceMemberships: sinon.stub(), verifyPassword: sinon.stub() };
    rules = sinon.stub().returns({ enabled: true, domainsAaf: ['example.edu.au'], emailsAaf: ['allowed@other.com'],
      domainsOidc: ['uni.edu'], emailsOidc: ['special@third.com'] });
    event = sinon.stub();
    accounts = new AuthenticationAccounts({
      repository, log, defaultBrand, getBrand: defaultBrand, authConfig: () => ({}),
      defaultAuthenticatedRole: () => undefined, nestedRoles: () => [], authorizedEmails: rules, event,
      resolveHook(name) {
        if (name === 'run') return (_user: unknown, options: any) => options.run();
        if (name === 'create') return (user: unknown, options: any) => options.run(user, options.key);
        if (name === '42') return 42 as never;
        throw new ReferenceError('Unknown hook');
      },
    });
    UsersService = new Services.Users({ repository, accounts, log, defaultBrand });
  });
  afterEach(() => sinon.restore());

  for (const size of [1, 1000]) {
    it(`uses fixed query counts for ${size} members across both membership directions`, async () => {
      const role = { id: '1', branding: 'brand-1', name: 'Researcher' };
      const rows = Array.from({ length: size }, (_, i) => ({ id: String(i + 1) }));
      const edges = rows.map(row => ({ user_roles: Number(row.id), role_users: 1 }));
      list.withArgs('role').resolves([role]);
      list.withArgs('user').resolves(rows);
      list.withArgs('userlink').resolves([null, undefined, ''].map(secondaryUserId =>
        ({ brandId: 'brand-1', status: 'active', secondaryUserId })));
      memberships.resolves([...edges, ...[null, undefined, ''].map(id => ({ user_roles: id, role_users: id }))]);
      const result = await firstValueFrom(UsersService.getUsersForBrand('brand-1'));
      expect(result).to.have.length(size);
      for (const row of result) expect(row.roles).to.deep.equal([role]);
      expect(list.callCount).to.equal(4);
      expect(memberships.callCount).to.equal(2);
      expect(list.withArgs('user').firstCall.args[1].id.map(String)).to.deep.equal(rows.map(row => row.id));
      expect(list.withArgs('role').lastCall.args[1].id.map(String)).to.deep.equal(['1']);
    });
  }

  it('retains the public user operations', () => {
    for (const name of ['findAndAssignAccessToRecords', 'searchLinkCandidates', 'getUserAudit', 'hasRole', 'getLinkedAccounts', 'getUserWithId', 'getUserWithUsername', 'getUsers',
      'getUsersForBrand', 'getEffectiveUser', 'findUsersWithName', 'findUsersWithEmail', 'findUsersWithQuery',
      'checkAuthorizedEmail', 'addUserAuditEvent', 'enrichUsersWithEffectiveDisabledState', 'linkAccounts',
      'disableUser', 'enableUser', 'setUserKey', 'updateUserRoles', 'updateUserDetails', 'addLocalUser'])
      expect(Reflect.get(UsersService, name), name).to.be.a('function');
  });
  describe('hasRole', function () {
    it('should return role object when user has the role', function () {
      const user = {
        roles: [
          { id: 'role-1', name: 'Admin' },
          { id: 'role-2', name: 'Researcher' },
        ],
      };
      const targetRole = { id: 'role-1', name: 'Admin' };

      const result = UsersService.hasRole(user, targetRole);

      expect(result).to.deep.equal({ id: 'role-1', name: 'Admin' });
    });

    it('should return undefined when user does not have the role', function () {
      const user = {
        roles: [{ id: 'role-2', name: 'Researcher' }],
      };
      const targetRole = { id: 'role-1', name: 'Admin' };

      const result = UsersService.hasRole(user, targetRole);

      expect(result).to.be.undefined;
    });

    it('should return undefined for user with no roles', function () {
      const user = { roles: [] };
      const targetRole = { id: 'role-1', name: 'Admin' };

      const result = UsersService.hasRole(user, targetRole);

      expect(result).to.be.undefined;
    });
  });

  describe('checkAuthorizedEmail', function () {
    it('should return false when no email provided', function () {
      const result = UsersService.checkAuthorizedEmail('', 'default', 'aaf');

      expect(result).to.be.false;
    });

    it('should return false for invalid email format', function () {
      const result = UsersService.checkAuthorizedEmail('invalidemail', 'default', 'aaf');

      expect(result).to.be.false;
    });

    it('should return true when authorization is disabled', function () {
      rules.returns({
          enabled: 'false',
      });

      const result = UsersService.checkAuthorizedEmail('test@any.com', 'default', 'aaf');

      expect(result).to.be.true;
    });

    it('should return true for allowed AAF domain', function () {
      const result = UsersService.checkAuthorizedEmail('user@example.edu.au', 'default', 'aaf');

      expect(result).to.be.true;
    });

    it('should return true for allowed AAF email exception', function () {
      const result = UsersService.checkAuthorizedEmail('allowed@other.com', 'default', 'aaf');

      expect(result).to.be.true;
    });

    it('should return false for disallowed AAF email', function () {
      const result = UsersService.checkAuthorizedEmail('unauthorized@random.com', 'default', 'aaf');

      expect(result).to.be.false;
    });

    it('should return true for allowed OIDC domain', function () {
      const result = UsersService.checkAuthorizedEmail('user@uni.edu', 'default', 'oidc');

      expect(result).to.be.true;
    });

    it('should return true for allowed OIDC email exception', function () {
      const result = UsersService.checkAuthorizedEmail('special@third.com', 'default', 'oidc');

      expect(result).to.be.true;
    });

    it('should return false for disallowed OIDC email', function () {
      const result = UsersService.checkAuthorizedEmail('unauthorized@random.com', 'default', 'oidc');

      expect(result).to.be.false;
    });

    it('should return false for unknown auth type', function () {
      const result = UsersService.checkAuthorizedEmail('user@example.edu.au', 'default', 'unknown');

      expect(result).to.be.false;
    });

    it('should return true when no domains or emails are configured', function () {
      rules.returns({
          enabled: 'true',
          domainsAaf: [],
          emailsAaf: [],
      });

      const result = UsersService.checkAuthorizedEmail('any@email.com', 'default', 'aaf');

      expect(result).to.be.true;
    });
  });
  describe('mapAdditionalAttributes', function () {
    it('should map additional attributes from profile', function () {
      const profile = {
        department: 'IT',
        employeeId: '12345',
        customField: 'value',
      };
      const mappings = {
        department: 'dept',
        employeeId: 'empId',
      };

      const result = accounts.mapAdditionalAttributes(profile, mappings);

      expect(result).to.have.property('department', 'IT');
      expect(result).to.have.property('employeeId', '12345');
    });
  });

  describe('trigger configuration checks', function () {
    it('hasPreSaveTriggerConfigured should return false when no hooks configured', function () {
      const config = {};

      const result = accounts.hasPreSaveTriggerConfigured(config, 'onUpdate');

      expect(result).to.be.false;
    });

    it('hasPreSaveTriggerConfigured should return true when valid hooks configured', function () {
      const config = {
        hooks: {
          onUpdate: {
            pre: [{ function: 'someFunction', options: {} }],
          },
        },
      };

      const result = accounts.hasPreSaveTriggerConfigured(config, 'onUpdate');

      expect(result).to.be.true;
    });

  });

  describe('checkAllTriggersSuccessOrFailure', function () {
    it('should return true when no additionalInfoFound', function () {
      const user = {};

      const result = accounts.checkAllTriggersSuccessOrFailure(user);

      expect(result).to.be.true;
    });

    it('should return true when all triggers succeed', function () {
      const user = {
        additionalInfoFound: [{ isSuccess: true }, { isSuccess: true }],
      };

      const result = accounts.checkAllTriggersSuccessOrFailure(user);

      expect(result).to.be.true;
    });

    it('should return false when any trigger fails', function () {
      const user = {
        additionalInfoFound: [{ isSuccess: true }, { isSuccess: false }],
      };

      const result = accounts.checkAllTriggersSuccessOrFailure(user);

      expect(result).to.be.false;
    });
  });

  describe('resolveHookResponse', function () {
    it('should resolve observable to promise', async function () {
      const observable = of({ result: 'success' });

      const result = await accounts.resolveHookResponse(observable);

      expect(result).to.deep.equal({ result: 'success' });
    });

    it('should return promise as-is for non-observable', async function () {
      const value = { result: 'direct' };

      const result = await accounts.resolveHookResponse(value);

      expect(result).to.deep.equal({ result: 'direct' });
    });
  });

  describe('triggerPostSaveTriggers', function () {
    const user = { username: 'test' };
    const configFor = (...runs: Array<() => unknown>) => ({
      hooks: {
        onUpdate: {
          post: runs.map(run => ({
            function: 'run',
            options: { run },
          })),
        },
      },
    });

    it('bounds never-settling Promises and emitting infinite Observables with ordered nonfatal outcomes', async function () {
      const clock = sinon.useFakeTimers();
      const teardown = sinon.spy();
      try {
        const infinite = new Observable<string>(subscriber => {
          const interval = setInterval(() => subscriber.next('still running'), 5);
          return () => {
            clearInterval(interval);
            teardown();
          };
        });
        const completion = accounts.triggerPostSaveTriggers(user, {
          ...configFor(
            () => new Promise(() => {}),
            () => infinite,
            () => 'success'
          ),
          postHookTimeoutMs: 20,
        });
        await clock.tickAsync(19);
        expect(teardown.called).to.be.false;
        await clock.tickAsync(1);
        const results = await completion;
        expect(results.map((result: PromiseSettledResult<unknown>) => result.status)).to.deep.equal([
          'rejected',
          'rejected',
          'fulfilled',
        ]);
        if (results[0].status !== 'rejected') throw new Error('Unexpected hook settlement');
        expect(results[0].reason.message).to.equal('User post-save hook timed out after 20ms');
        if (results[1].status !== 'rejected') throw new Error('Unexpected hook settlement');
        expect(results[1].reason.message).to.equal('User post-save hook timed out after 20ms');
        if (results[2].status !== 'fulfilled') throw new Error('Unexpected hook settlement');
        expect(results[2].value).to.equal('success');
        expect(teardown.calledOnce).to.be.true;
        expect(clock.countTimers()).to.equal(0);
      } finally {
        clock.restore();
      }
    });

    it('clears deadlines after success, rejection and Observable errors', async function () {
      const clock = sinon.useFakeTimers();
      try {
        const failure = new Error('failure');
        await accounts.triggerPostSaveTriggers(
          user,
          configFor(
            () => of('done'),
            () => Promise.reject(failure),
            () => throwError(() => failure),
            () => EMPTY
          )
        );
        expect(clock.countTimers()).to.equal(0);
      } finally {
        clock.restore();
      }
    });

    it('handles a Promise rejection after its timeout without an unhandled rejection', async function () {
      let reject!: (error: Error) => void;
      const late = new Promise((_resolve, fail) => {
        reject = fail;
      });
      const unhandled = sinon.spy();
      process.on('unhandledRejection', unhandled);
      try {
        await accounts.triggerPostSaveTriggers(user, { ...configFor(() => late), postHookTimeoutMs: 1 });
        reject(new Error('late rejection'));
        await new Promise(resolve => setImmediate(resolve));
        expect(unhandled.called).to.be.false;
      } finally {
        process.removeListener('unhandledRejection', unhandled);
      }
    });

    for (const postHookTimeoutMs of [undefined, 0, -1, NaN, Infinity, 1.5, 2147483648, '20']) {
      it(`uses the bounded default for invalid timeout ${postHookTimeoutMs}`, async function () {
        const clock = sinon.useFakeTimers();
        try {
          let completed = false;
          const completion = accounts.triggerPostSaveTriggers(user, {
            ...configFor(() => new Promise(() => {})),
            postHookTimeoutMs,
          }).then((results: PromiseSettledResult<unknown>[]) => {
            completed = true;
            return results;
          });
          await clock.tickAsync(29999);
          expect(completed).to.be.false;
          await clock.tickAsync(1);
          const results = await completion;
          if (results[0].status !== 'rejected') throw new Error('Unexpected hook settlement');
          expect(results[0].reason.message).to.include('30000ms');
          expect(clock.countTimers()).to.equal(0);
        } finally {
          clock.restore();
        }
      });
    }

    it('returns an empty result when hooks are absent or have no function', async function () {
      expect(await accounts.triggerPostSaveTriggers(user, {})).to.deep.equal([]);
      expect(await accounts.triggerPostSaveTriggers(user, { hooks: { onUpdate: { post: [{}] } } })).to.deep.equal(
        []
      );
    });

    it('waits for delayed hooks and returns results in configuration order', async function () {
      let finish!: (value: string) => void;
      const delayed = new Promise<string>(resolve => {
        finish = resolve;
      });
      const laterHook = sinon.stub().returns('immediate');
      let settled = false;
      const completion = accounts.triggerPostSaveTriggers(
        user,
        configFor(() => delayed, laterHook)
      ).then((results: PromiseSettledResult<unknown>[]) => {
        settled = true;
        return results;
      });
      await new Promise(resolve => setImmediate(resolve));
      expect(laterHook.calledOnce).to.be.true;
      expect(settled).to.be.false;
      finish('delayed');
      expect(await completion).to.deep.equal([
        { status: 'fulfilled', value: 'delayed' },
        { status: 'fulfilled', value: 'immediate' },
      ]);
    });

    it('collects rejected promises and synchronous throws while allowing every hook to settle', async function () {
      const rejection = new Error('rejected');
      const thrown = new Error('thrown');
      let finish!: (value: string) => void;
      const delayed = new Promise<string>(resolve => {
        finish = resolve;
      });
      let settled = false;
      const unhandled = sinon.spy();
      process.on('unhandledRejection', unhandled);
      try {
        const completion = accounts.triggerPostSaveTriggers(
          user,
          configFor(
            () => Promise.reject(rejection),
            () => {
              throw thrown;
            },
            () => delayed
          )
        ).then((results: PromiseSettledResult<unknown>[]) => {
          settled = true;
          return results;
        });
        await new Promise(resolve => setImmediate(resolve));
        expect(settled).to.be.false;
        finish('last');
        expect(await completion).to.deep.equal([
          { status: 'rejected', reason: rejection },
          { status: 'rejected', reason: thrown },
          { status: 'fulfilled', value: 'last' },
        ]);
        await new Promise(resolve => setImmediate(resolve));
        expect(unhandled.called).to.be.false;
        const failures = event.args.filter(([info]) => info.usersOutcome === 'failed');
        expect(failures).to.have.length(2);
        for (const [, errors] of failures) expect(errors[0].message).to.equal('User post-save hook failed');
      } finally {
        process.removeListener('unhandledRejection', unhandled);
      }
    });

    it('captures invalid function expressions without skipping later hooks', async function () {
      const config = configFor(() => 'later');
      config.hooks.onUpdate.post.unshift(
        { function: 'missingUserPostSaveHook', options: { run: () => null } },
        { function: '42', options: { run: () => null } }
      );
      const results = await accounts.triggerPostSaveTriggers(user, config);
      expect(results[0].status).to.equal('rejected');
      if (results[0].status !== 'rejected') throw new Error('Expected rejection');
      expect(results[0].reason).to.be.instanceOf(ReferenceError);
      expect(results[1].status).to.equal('rejected');
      if (results[1].status !== 'rejected') throw new Error('Expected rejection');
      expect(results[1].reason).to.be.instanceOf(TypeError);
      expect(results[2]).to.deep.equal({ status: 'fulfilled', value: 'later' });
    });

    it('waits for Observable completion, returning its last value and retaining late errors', async function () {
      const success = new Subject<string>();
      const failure = new Subject<string>();
      const error = new Error('observable failed after emitting');
      let settled = false;
      const completion = accounts.triggerPostSaveTriggers(
        user,
        configFor(
          () => success,
          () => failure
        )
      ).then((results: PromiseSettledResult<unknown>[]) => {
        settled = true;
        return results;
      });
      success.next('first');
      failure.next('before error');
      await new Promise(resolve => setImmediate(resolve));
      expect(settled).to.be.false;
      failure.error(error);
      success.next('last');
      success.complete();
      expect(await completion).to.deep.equal([
        { status: 'fulfilled', value: 'last' },
        { status: 'rejected', reason: error },
      ]);
    });

    it('supports empty Observables, void, plain values, and thenables with the selected mode and options', async function () {
      const run = sinon.stub().returns('created');
      const results = await accounts.triggerPostSaveTriggers(
        user,
        {
          hooks: {
            onCreate: {
              post: [
                { function: 'create', options: { run, key: 'value' } },
              ],
            },
          },
        },
        'onCreate'
      );
      expect(run.calledOnceWithExactly(user, 'value')).to.be.true;
      expect(results).to.deep.equal([{ status: 'fulfilled', value: 'created' }]);
      expect(
        await accounts.triggerPostSaveTriggers(
          user,
          configFor(
            () => EMPTY,
            () => undefined,
            () => ({ plain: true }),
            () => ({ then: (resolve: (value: string) => void) => resolve('thenable') })
          )
        )
      ).to.deep.equal([
        { status: 'fulfilled', value: undefined },
        { status: 'fulfilled', value: undefined },
        { status: 'fulfilled', value: { plain: true } },
        { status: 'fulfilled', value: 'thenable' },
      ]);
    });
  });
  describe('OIDC authorization request parameters', function () {
    it('should generate a unique state while preserving default and configured parameters', async function () {
      const passportUse = sinon.stub();
      const config = {
        active: ['oidc'],
        oidc: {
          discoverAttemptsMax: 1,
          opts: {
            issuer: {
              issuer: 'https://example.okta.com/oauth2/default',
              authorization_endpoint: 'https://example.okta.com/oauth2/default/v1/authorize',
              token_endpoint: 'https://example.okta.com/oauth2/default/v1/token',
              jwks_uri: 'https://example.okta.com/oauth2/default/v1/keys',
              code_challenge_methods_supported: ['S256'],
            },
            client: {
              client_id: 'test-client',
              client_secret: 'test-secret',
              redirect_uris: ['https://portal.example.com/user/login_oidc'],
            },
            params: {
              scope: 'openid profile email',
              claims: {
                userinfo: {
                  email: { essential: true },
                },
              },
            },
          },
        },
      };

      await installOidcAuthentication({ passport: { use: passportUse }, accounts, config,
        brand: () => Object.assign(new BrandingModel(), { name: 'default' }) });

      expect(passportUse.calledOnce).to.be.true;
      const strategy = passportUse.firstCall.args[1];
      const firstParams = strategy.authorizationRequestParams({}, { prompt: 'login' });
      const secondParams = strategy.authorizationRequestParams({}, { prompt: 'login' });

      expect(firstParams.get('state')).to.be.a('string').and.not.be.empty;
      expect(secondParams.get('state')).to.be.a('string').and.not.be.empty;
      expect(firstParams.get('state') !== secondParams.get('state')).to.equal(true);
      expect(firstParams.get('prompt')).to.equal('login');
      expect(firstParams.get('claims')).to.equal(
        JSON.stringify({
          userinfo: {
            email: { essential: true },
          },
        })
      );
    });
  });

  describe('findUsersWithName', function () {
    it('should find users matching name', async function () {
      const users = [
        { id: 'user-1', name: 'John Doe', roles: [{ branding: 'brand-1' }] },
        { id: 'user-2', name: 'John Smith', roles: [{ branding: 'brand-1' }] },
      ];
      list.withArgs('user').resolves(users);

      const result = await firstValueFrom(UsersService.findUsersWithName('John', 'brand-1'));

      expect(result).to.have.length(2);
    });

    it('should filter by brand', async function () {
      const users = [
        { id: 'user-1', name: 'John Doe', roles: [{ branding: 'brand-1' }] },
        { id: 'user-2', name: 'John Smith', roles: [{ branding: 'brand-2' }] },
      ];
      list.withArgs('user').resolves(users);

      const result = await firstValueFrom(UsersService.findUsersWithName('John', 'brand-1'));

      expect(result).to.have.length(1);
      expect(result[0].id).to.equal('user-1');
    });
  });

  describe('findUsersWithEmail', function () {
    it('should find users matching email', async function () {
      const users = [{ id: 'user-1', email: 'john@test.com', roles: [{ branding: 'brand-1' }] }];
      list.withArgs('user').resolves(users);

      const result = await firstValueFrom(UsersService.findUsersWithEmail('john@test.com', 'brand-1', null));

      expect(result).to.have.length(1);
      expect(result[0].email).to.equal('john@test.com');
    });
  });

  describe('findUsersWithQuery', function () {
    it('should find users with custom query', async function () {
      const users = [{ id: 'user-1', name: 'Test', type: 'local', roles: [{ branding: 'brand-1' }] }];
      list.withArgs('user').resolves(users);

      const result = await firstValueFrom(UsersService.findUsersWithQuery(
        { name: { contains: 'Test' } },
        'brand-1',
        'local'
      ));

      expect(result).to.have.length(1);
    });

    it('should return all users when no brand filter', async function () {
      const users = [
        { id: 'user-1', name: 'Test1', roles: [] },
        { id: 'user-2', name: 'Test2', roles: [] },
      ];
      list.withArgs('user').resolves(users);

      const result = await firstValueFrom(UsersService.findUsersWithQuery({ name: { contains: 'Test' } }, null, null));

      expect(result).to.have.length(2);
    });
  });

  describe('getUserWithUsername', function () {
    it('should return user when found', async function () {
      const user = { id: 'user-1', username: 'testuser', roles: [{ id: 'role-1' }] };
      one.resolves(user);

      const result = await firstValueFrom(UsersService.getUserWithUsername('testuser'));

      expect(result).to.exist;
      expect(result?.username).to.equal('testuser');
    });

    it('should return null when user not found', async function () {
      one.resolves(null);

      const result = await firstValueFrom(UsersService.getUserWithUsername('nonexistent'));

      expect(result).to.be.null;
    });
  });

  describe('getUserWithId', function () {
    it('should return user when found', async function () {
      const user = { id: 'user-1', username: 'testuser', roles: [{ id: 'role-1' }] };
      one.resolves(user);

      const result = await firstValueFrom(UsersService.getUserWithId('user-1'));

      expect(result).to.exist;
      expect(result?.id).to.equal('user-1');
    });

    it('should return null when user not found', async function () {
      one.resolves(null);

      const result = await firstValueFrom(UsersService.getUserWithId('nonexistent'));

      expect(result).to.be.null;
    });
  });

  describe('getUsers', function () {
    it('should return all users', async function () {
      const users = [
        { id: 'user-1', username: 'user1', roles: [] },
        { id: 'user-2', username: 'user2', roles: [] },
      ];
      list.withArgs('user').resolves(users);

      const result = await firstValueFrom(UsersService.getUsers());

      expect(result).to.have.length(2);
    });

    it('should return empty array when no users', async function () {
      list.withArgs('user').resolves([]);

      const result = await firstValueFrom(UsersService.getUsers());

      expect(result).to.be.an('array').that.is.empty;
    });
  });

  describe('getEffectiveUser', function () {
    it('should resolve a linked alias to its primary user', async function () {
      one.onFirstCall().returns(
        Promise.resolve({
          id: 'alias-1',
          username: 'alias',
          linkedPrimaryUserId: 'primary-1',
          roles: [],
        })
      );
      one.onSecondCall().returns(
        Promise.resolve({
          id: 'primary-1',
          username: 'primary',
          roles: [],
        })
      );

      const result = await firstValueFrom(UsersService.getEffectiveUser('alias-1'));

      expect(result).to.exist;
      expect(result?.username).to.equal('primary');
    });
  });

  for (const brand of ['brand-1', { id: 'brand-1' }]) {
    it(`scopes members and roleless aliases for ${JSON.stringify(brand)}`, async () => {
      list.withArgs('role').resolves([{ id: 'r', branding: 'brand-1' }]);
      memberships.resolves([{ role_users: 'r', user_roles: 'primary' }]);
      list.withArgs('userlink').resolves([{ primaryUserId: 'primary', secondaryUserId: 'alias', brandId: 'brand-1', status: 'active' }]);
      list.withArgs('user').resolves([{ id: 'primary' }, { id: 'alias', linkedPrimaryUserId: 'primary' }, { id: 'foreign' }]);
      expect((await firstValueFrom(UsersService.getUsersForBrand(brand))).map(row => row.id)).to.deep.equal(['primary', 'alias']);
    });
  }
  it('returns no users and issues no queries for an empty brand', async () => {
    expect(await firstValueFrom(UsersService.getUsersForBrand(''))).to.deep.equal([]);
    sinon.assert.notCalled(list);
    sinon.assert.notCalled(memberships);
  });
  it('returns an empty linkedAccounts array when no links exist', async () => {
    one.resolves({ id: 'primary-1', username: 'primary-user', roles: [] });
    const result = await firstValueFrom(UsersService.getLinkedAccounts('primary-1'));
    expect(result.primary.id).to.equal('primary-1');
    expect(result.linkedAccounts).to.deep.equal([]);
  });

  it('should surface repository failures from linked account lookups', async () => {
    one.resolves({ id: 'primary-1', username: 'primary-user', roles: [] });
    list.withArgs('userlink').rejects(new Error('Permission denied'));
    await assert.rejects(firstValueFrom(UsersService.getLinkedAccounts('primary-1')), /Permission denied/);
  });
});
