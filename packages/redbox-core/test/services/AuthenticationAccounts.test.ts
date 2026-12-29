import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import { EMPTY, firstValueFrom, Observable, of, throwError } from 'rxjs';
import { AuthenticationAccounts, AuthenticationRejected } from '../../src/authentication';
import { localCredentialUser, type AnyRecord } from '../../src/authentication/Accounts';
import { BrandingModel } from '../../src/model/storage/BrandingModel';
import { RoleModel } from '../../src/model/storage/RoleModel';
import { createSinonStubLogger } from '../logger.test';

function fixture() {
  const brand = Object.assign(new BrandingModel(), { name: 'example' });
  const role = Object.assign(new RoleModel(), { name: 'Researcher', id: 'research' });
  brand.roles = [role];
  const user = {
    id: 'alias',
    username: 'alias',
    type: 'local',
    name: 'Alias',
    email: 'private@example.invalid',
    roles: [role.id],
  };
  const primary = Object.freeze({ ...user, id: 'primary', username: 'primary' });
  const repository = {
    one: sinon.stub().resolves(null),
    verifyPassword: sinon.stub().resolves(true),
    create: sinon.stub().callsFake(async (_, values) => ({ ...values, id: 'created' })),
    update: sinon.stub().callsFake(async (_, query, values) => [{ ...user, ...query, ...values }]),
    replaceMemberships: sinon.stub(),
  };
  const event = sinon.stub();
  const hooks = new Map<string, (...args: unknown[]) => unknown>();
  const config = {
    attributesField: 'attributes',
    claimMappings: { username: 'sub', email: 'email', name: 'name', additionalAttributes: { department: 'dept' } },
    claimMappingOptions: { usernameToLowercase: true },
    hooks: { onUpdate: {}, onCreate: {} },
  };
  const rules = { enabled: true, domainsOidc: [' Example.INVALID. '], emailsAaf: [' PRIVATE@Example.invalid '] };
  const accounts = new AuthenticationAccounts({
    repository,
    log: createSinonStubLogger(sinon),
    defaultBrand: () => brand,
    getBrand: () => brand,
    authConfig: () => ({ local: config, aaf: config }),
    defaultAuthenticatedRole: () => role,
    nestedRoles: () => brand.roles,
    authorizedEmails: () => rules,
    resolveHook(name) {
      const hook = hooks.get(name);
      if (!hook) throw new Error('private hook name');
      return hook;
    },
    event,
  });
  function external(provider: string, email = user.email) {
    return provider === 'oidc'
      ? accounts.authenticateOidc(
          config,
          {},
          { session: {} },
          {},
          { sub: 'ALIAS', email, name: 'Provider', department: 'IT' }
        )
      : accounts.authenticateAaf(brand, { sub: 'alias', attributes: { mail: email, cn: 'Provider' } });
  }
  return { accounts, brand, config, repository, hooks, event, user, primary, external, rules };
}
const hook = (name: string) => ({ function: name, options: {} });
describe('Injected authentication accounts', () => {
  it('does not verify absent or nonlocal accounts, or save failed credentials', async () => {
    const { repository, accounts, user } = fixture();
    assert.equal(await accounts.authenticateLocal('unknown', 'synthetic'), null);
    repository.one.resolves({ ...user, type: 'oidc' });
    assert.equal(await localCredentialUser(repository, user.username, 'synthetic'), null);
    sinon.assert.notCalled(repository.verifyPassword);
    repository.one.resolves(user);
    repository.verifyPassword.resolves(false);
    assert.equal(await accounts.authenticateLocal(user.username, 'synthetic'), null);
    sinon.assert.notCalled(repository.update);
  });
  it('rejects absent provider identities, malformed AAF attributes and OIDC debug mode before lookup', async () => {
    const { accounts, config, brand, repository } = fixture();
    await assert.rejects(
      accounts.authenticateOidc(config, {}, { session: {} }, {}, {}),
      /username does not have a value/
    );
    await assert.rejects(
      accounts.authenticateOidc({ ...config, debugMode: true }, {}, { session: {} }, {}),
      AuthenticationRejected
    );
    await assert.rejects(accounts.authenticateAaf(brand, {}), /Missing AAF username/);
    await assert.rejects(accounts.authenticateAaf(brand, { sub: 'alias', attributes: [] }), /Invalid AAF attributes/);
    sinon.assert.notCalled(repository.one);
  });
  for (const provider of ['oidc', 'aaf']) {
    for (const pre of [false, true]) {
      it(`rejects a disappeared ${provider} user with pre-save=${pre}`, async () => {
        const { repository, user, hooks, config, external } = fixture();
        repository.one.resolves({
          ...user,
          username: provider === 'aaf' ? Buffer.from('alias').toString('base64') : 'alias',
        });
        repository.update.resolves([]);
        if (pre) config.hooks.onUpdate = { pre: [hook('pre')] };
        hooks.set('pre', row => Promise.resolve(row));
        await assert.rejects(
          external(provider),
          error => error instanceof AuthenticationRejected && error.message === 'No user found'
        );
        sinon.assert.notCalled(repository.create);
      });
    }
    for (const [email, outcome] of [
      ['', 'missing-email'],
      ['invalid', 'invalid-address'],
      ['private@other.invalid', 'denied'],
    ]) {
      it(`records ${provider} ${outcome} without exposing the address`, async () => {
        const { external, repository, event } = fixture();
        await assert.rejects(
          external(provider, email),
          error => error instanceof AuthenticationRejected && error.message === 'authorized-email-denied'
        );
        assert.deepEqual(event.firstCall.args, [
          { usersEmailAccessOutcome: outcome, ...(outcome === 'denied' ? { usersAuthProvider: provider } : {}) },
          [],
          'warn',
        ]);
        sinon.assert.notCalled(repository.create);
      });
    }
    it(`creates ${provider} with normalized authorization, mapped fields and trusted roles`, async () => {
      const { config, hooks, external, repository, event, accounts } = fixture();
      config.hooks.onCreate = { pre: [hook('enrich')] };
      hooks.set('enrich', row =>
        of(Object.assign({}, row, { surname: 'Example', lastLogin: 'early', token: 'private', roles: ['admin'] }))
      );
      const result = await external(provider);
      assert(result);
      const values = repository.create.firstCall.args[1];
      assert.equal(values.username, provider === 'oidc' ? 'alias' : Buffer.from('alias').toString('base64'));
      assert.equal(values.name, 'Provider');
      assert.equal(values.surname, 'Example');
      assert.deepEqual(values.roles, ['research']);
      assert(!('lastLogin' in values || 'token' in values));
      if (provider === 'oidc') assert.deepEqual(values.additionalAttributes, { department: 'IT' });
      assert.equal(
        event.firstCall.args[0].usersEmailAccessOutcome,
        provider === 'oidc' ? 'allowed-domain' : 'allowed-exception'
      );
      assert(!JSON.stringify(event.args).includes('example.invalid'));
      sinon.assert.notCalled(repository.update);
      await accounts.recordSuccessfulLogin(result);
      assert.deepEqual(repository.update.firstCall.args[1], { id: 'created' });
    });
  }
  it('allows absent, empty and successful pre-save outcomes and rejects explicit failures', () => {
    const { accounts } = fixture();
    const success = { isSuccess: true };
    assert(accounts.checkAllTriggersSuccessOrFailure({}));
    assert(accounts.checkAllTriggersSuccessOrFailure({ additionalInfoFound: [] }));
    assert(accounts.checkAllTriggersSuccessOrFailure({ additionalInfoFound: [success, success] }));
    for (const failure of [undefined, { isSuccess: false }]) {
      assert(!accounts.checkAllTriggersSuccessOrFailure({ additionalInfoFound: [success, failure, success] }));
    }
  });
  for (const provider of ['local', 'oidc', 'aaf']) {
    it(`rejects sparse ${provider} pre-save outcomes before writes and post hooks`, async () => {
      const { accounts, repository, user, hooks, config, external } = fixture();
      if (provider === 'local') repository.one.resolves(user);
      const success = { isSuccess: true };
      const outcomes = [success, success, success];
      delete outcomes[1];
      const after = sinon.stub();
      hooks.set('check', row =>
        Object.assign({}, row, { name: 'Enriched', additionalInfoFound: Object.freeze(outcomes) })
      );
      hooks.set('after', after);
      config.hooks.onUpdate = config.hooks.onCreate = {
        pre: [hook('check')],
        post: [hook('after')],
        postSync: [hook('after')],
      };
      const login = provider === 'local' ? accounts.authenticateLocal(user.username, 'synthetic') : external(provider);
      await assert.rejects(login, AuthenticationRejected);
      sinon.assert.notCalled(repository.create);
      sinon.assert.notCalled(repository.update);
      sinon.assert.notCalled(repository.replaceMemberships);
      sinon.assert.notCalled(after);
    });
    it(`attributes linked ${provider} sessions to the authenticated row despite hook mutations`, async () => {
      const { user, primary, config, hooks, repository, accounts, external } = fixture();
      const alias = Object.freeze({
        ...user,
        type: provider,
        username: provider === 'aaf' ? Buffer.from('alias').toString('base64') : 'alias',
        linkedPrimaryUserId: primary.id,
      });
      repository.one.callsFake(async (_, query) => (query.id === primary.id ? primary : alias));
      repository.update.callsFake(async (_, query, values) => [{ ...alias, ...values }]);
      config.hooks.onUpdate = { pre: [hook('pre')], post: [hook('mutate')] };
      hooks.set('pre', row =>
        Object.assign({}, row, {
          name: 'Enriched',
          password: 'private',
          token: 'private',
          lastLogin: 'early',
          roles: ['admin'],
        })
      );
      hooks.set('mutate', row => Reflect.set(Array.isArray(row) ? row[0] : Object(row), 'id', 'other'));
      const result = await (provider === 'local'
        ? accounts.authenticateLocal('alias', 'synthetic')
        : external(provider, 'outside@other.invalid'));
      assert(result);
      assert.equal(result.id, primary.id);
      assert.notEqual(result, primary);
      const patch = repository.update.firstCall.args[2];
      assert.equal(patch.name, 'Enriched');
      assert(Object.keys(patch).every(key => ['name', 'email', 'additionalAttributes', 'cn'].includes(key)));
      await assert.rejects(fixture().accounts.recordSuccessfulLogin(result), AuthenticationRejected);
      await assert.rejects(accounts.recordSuccessfulLogin({ ...result }), AuthenticationRejected);
      result.id = 'changed';
      await accounts.recordSuccessfulLogin(result);
      const [, query, values] = repository.update.secondCall.args;
      assert.deepEqual(query, { id: 'alias' });
      assert.deepEqual(values, { lastLogin: new Date(values.lastLogin).toISOString() });
      assert.equal(result.id, 'changed');
    });
  }
  it('rejects a lost timestamp target after authentication', async () => {
    const { repository, accounts, user } = fixture();
    repository.one.resolves(user);
    const result = await accounts.authenticateLocal(user.username, 'synthetic');
    assert(result);
    repository.update.resolves([]);
    await assert.rejects(accounts.recordSuccessfulLogin(result), /timestamp target unavailable/);
    sinon.assert.calledOnce(repository.update);
  });
  it('keeps attribution separate for overlapping results sharing the same primary', async () => {
    const { accounts, repository, user, primary } = fixture();
    repository.one.callsFake(async (_, query) =>
      query.id ? primary : { ...user, id: query.username, username: query.username, linkedPrimaryUserId: primary.id }
    );
    const [a, b] = await Promise.all(['one', 'two'].map(name => accounts.authenticateLocal(name, 'synthetic')));
    assert(a && b);
    assert.notEqual(a, b);
    sinon.assert.notCalled(repository.update);
    await accounts.recordSuccessfulLogin(b);
    await accounts.recordSuccessfulLogin(a);
    assert.deepEqual(
      repository.update.args.map(args => args[1]),
      [{ id: 'two' }, { id: 'one' }]
    );
  });
  it('rejects disabled aliases and disabled primaries before hooks or persistence', async () => {
    const { accounts, user, primary, repository, config, hooks } = fixture();
    const pre = sinon.stub();
    hooks.set('pre', pre);
    config.hooks.onUpdate = { pre: [hook('pre')] };
    repository.one.resolves({ ...user, loginDisabled: true });
    await assert.rejects(accounts.authenticateLocal('alias', 'synthetic'), /disabled/);
    repository.one.callsFake(async (_, query) =>
      query.id ? { ...primary, loginDisabled: true } : { ...user, linkedPrimaryUserId: primary.id }
    );
    await assert.rejects(accounts.authenticateLocal('alias', 'synthetic'), /disabled/);
    sinon.assert.notCalled(pre);
    sinon.assert.notCalled(repository.update);
  });
  it('rejects retargeting or unmet hook conditions without mutating input', async () => {
    const { accounts, external, user, repository, config, hooks } = fixture();
    config.hooks.onUpdate = config.hooks.onCreate = { pre: [hook('pre')] };
    for (const change of [
      { id: 'other' },
      { username: 'other' },
      { linkedPrimaryUserId: 'other' },
      { type: 'other' },
      { additionalInfoFound: [{ isSuccess: false }] },
    ]) {
      hooks.set('pre', row => Object.assign(Object(row), change));
      repository.one.resolves(Object.freeze(user));
      await assert.rejects(accounts.authenticateLocal('alias', 'synthetic'), AuthenticationRejected);
      repository.one.resolves(null);
      await assert.rejects(external('oidc'), AuthenticationRejected);
    }
    sinon.assert.notCalled(repository.create);
    sinon.assert.notCalled(repository.update);
  });
  it('uses token claims and composes logout parameters without leaking provider data', async () => {
    const { accounts, config, event } = fixture();
    const session: AnyRecord = { logoutUrl: 'old' };
    const result = await accounts.authenticateOidc(
      { ...config, opts: { client: { client_id: 'client', post_logout_redirect_uris: ['https://rp.invalid/'] } } },
      { end_session_endpoint: 'https://issuer.invalid/logout' },
      { session },
      { claims: () => ({ sub: 'NEW', name: 'Private', email: 'private@example.invalid', access_token: 'private' }) }
    );
    assert.equal(result?.username, 'new');
    assert.equal(
      session.logoutUrl,
      'https://issuer.invalid/logout?client_id=client&post_logout_redirect_uri=https%3A%2F%2Frp.invalid%2F'
    );
    assert(!JSON.stringify(event.args).toLowerCase().includes('private'));
  });
  it('falls back from object ID to username and resolves a missing primary without changing the row', async () => {
    const { accounts, repository, user } = fixture();
    const alias = Object.freeze({ ...user, linkedPrimaryUserId: 'gone' });
    repository.one.onSecondCall().resolves(alias);
    const name = 'a'.repeat(24);
    assert.deepEqual(await firstValueFrom(accounts.getEffectiveUser(name)), { ...alias, accountLinkState: 'active' });
    assert.deepEqual(
      repository.one.args.map(args => args[1]),
      [{ id: name }, { username: name }, { id: 'gone' }]
    );
    assert.equal(await firstValueFrom(accounts.getEffectiveUser('missing')), null);
  });
  it('settles regular hooks through completion in order and sanitizes failures', async () => {
    const { accounts, hooks, event } = fixture();
    const error = new Error('private@example.invalid');
    hooks.set('stream', () => of(1, 2));
    hooks.set('empty', () => EMPTY);
    hooks.set('broken', () => throwError(() => error));
    hooks.set('throws', () => {
      throw error;
    });
    const results = await accounts.triggerPostSaveTriggers(
      {},
      { hooks: { onUpdate: { post: [{}, ...['stream', 'empty', 'broken', 'throws', 'missing'].map(hook)] } } }
    );
    assert.deepEqual(results.slice(0, 4), [
      { status: 'fulfilled', value: 2 },
      { status: 'fulfilled', value: undefined },
      { status: 'rejected', reason: error },
      { status: 'rejected', reason: error },
    ]);
    assert.equal(results[4].status, 'rejected');
    assert(
      !JSON.stringify(event.args, (_, value) => (value instanceof Error ? value.message : value)).includes('private')
    );
    assert.deepEqual(await accounts.triggerPostSaveTriggers({}, {}), []);
  });
  it('uses absolute per-hook deadlines, tears down streams and observes late rejections', async () => {
    const { accounts, hooks } = fixture();
    const clock = sinon.useFakeTimers();
    try {
      for (const [configured, deadline] of [
        [5, 5],
        [0, 30000],
        [2147483648, 30000],
      ]) {
        const teardown = sinon.stub();
        const late = Promise.withResolvers<void>();
        hooks.set(
          'stream',
          () =>
            new Observable(observer => {
              observer.next(1);
              return teardown;
            })
        );
        hooks.set('late', () => late.promise);
        const completion = accounts.triggerPostSaveTriggers(
          {},
          { postHookTimeoutMs: configured, hooks: { onUpdate: { post: [hook('stream'), hook('late')] } } }
        );
        await clock.tickAsync(deadline - 1);
        sinon.assert.notCalled(teardown);
        await clock.tickAsync(1);
        assert.deepEqual(
          (await completion).map(r => r.status),
          ['rejected', 'rejected']
        );
        sinon.assert.calledOnce(teardown);
        late.reject(new Error('late rejection'));
        await clock.tickAsync(0);
        assert.equal(clock.countTimers(), 0);
      }
    } finally {
      clock.restore();
    }
  });
  it('awaits regular settlement then the sequential postSync chain and propagates sync failures', async () => {
    const { accounts, repository, user, hooks, config } = fixture();
    repository.one.resolves(user);
    const work = Promise.withResolvers<void>(),
      entered = Promise.withResolvers<void>(),
      finish = Promise.withResolvers<void>();
    const order: string[] = [];
    hooks.set('regular', () => {
      entered.resolve();
      return work.promise;
    });
    hooks.set('first', () => {
      order.push('first');
      return of('response');
    });
    hooks.set('second', (_, __, response) => {
      assert.equal(response, 'response');
      order.push('second');
      return finish.promise;
    });
    config.hooks.onUpdate = { post: [hook('regular')], postSync: [hook('first'), hook('second')] };
    const login = accounts.authenticateLocal('alias', 'synthetic').finally(() => order.push('finished'));
    await entered.promise;
    assert.deepEqual(order, []);
    work.reject(new Error('regular failure'));
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(order, ['first', 'second']);
    finish.reject(new Error('sync failure'));
    await assert.rejects(login, /sync failure/);
    sinon.assert.notCalled(repository.update);
  });
});

describe('Provider creation policy and hook completion', () => {
  for (const provider of ['aaf', 'oidc']) {
    for (const rule of ['domain', 'email', 'subdomain']) {
      it(`applies mixed-case ${provider} ${rule} restrictions only on creation`, async () => {
        const { rules, repository, external, accounts, user } = fixture();
        const suffix = provider === 'aaf' ? 'Aaf' : 'Oidc';
        Object.assign(rules, { domainsOidc: [], emailsAaf: [],
          [(rule === 'email' ? 'emails' : 'domains') + suffix]: [rule === 'email' ? ' Person@UNI.edu ' : ' UNI.edu. '] });
        const email = rule === 'subdomain' ? 'Person@Staff.UNI.edu' : 'Person@UNI.edu';
        const check = sinon.spy(accounts, 'checkAuthorizedEmail');
        if (rule === 'subdomain') await assert.rejects(external(provider, email), /authorized-email-denied/);
        else assert(await external(provider, email));
        assert.equal(repository.create.callCount, rule === 'subdomain' ? 0 : 1);
        repository.one.resolves({ ...user, type: provider, username: provider === 'oidc' ? 'alias' : Buffer.from('alias').toString('base64') });
        assert(await external(provider, email));
        sinon.assert.calledOnceWithExactly(check, email.toLowerCase(), 'example', provider);
        sinon.assert.calledOnce(repository.update);
      });
    }
    for (const allowed of [false, true]) {
      it(`honors the shared ${provider} email decision ${allowed}`, async () => {
        const { accounts, external, repository } = fixture();
        const check = sinon.stub(accounts, 'checkAuthorizedEmail').returns(allowed);
        if (allowed) assert(await external(provider, 'Person@UNI.edu'));
        else await assert.rejects(external(provider, 'Person@UNI.edu'), /authorized-email-denied/);
        sinon.assert.calledOnceWithExactly(check, 'person@uni.edu', 'example', provider);
        assert.equal(repository.create.callCount, allowed ? 1 : 0);
      });
    }
  }
  for (const provider of ['local', 'aaf', 'oidc']) {
    for (const mode of provider === 'local' ? ['onUpdate'] : ['onCreate', 'onUpdate']) {
      it(`awaits ${provider} ${mode} hooks and passes the saved subject`, async () => {
        const { accounts, external, repository, config, hooks, user } = fixture();
        if (mode === 'onUpdate') repository.one.resolves({ ...user, type: provider,
          username: provider === 'aaf' ? Buffer.from('alias').toString('base64') : 'alias' });
        const entered = Promise.withResolvers<unknown>();
        const finish = Promise.withResolvers<void>();
        const order: string[] = [];
        hooks.set('observe', subject => {
          order.push('regular');
          entered.resolve(subject);
          return finish.promise;
        });
        hooks.set('sync', () => { order.push('sync'); });
        Object.assign(config.hooks, { [mode]: { post: [hook('observe')], postSync: [hook('sync')] } });
        const login = provider === 'local' ? accounts.authenticateLocal('alias', 'synthetic') : external(provider);
        const subject = await Promise.race([entered.promise, login.then(() => { throw new Error('Login completed before hook'); })]);
        try {
          assert.deepEqual(order, ['regular']);
          assert.equal(Array.isArray(subject), provider !== 'local' && mode === 'onUpdate');
          assert.equal((Array.isArray(subject) ? subject[0] : subject as { id: string }).id, mode === 'onCreate' ? 'created' : 'alias');
        } finally { finish.resolve(); }
        assert(await login);
        assert.deepEqual(order, ['regular', 'sync']);
      });
    }
  }
});
