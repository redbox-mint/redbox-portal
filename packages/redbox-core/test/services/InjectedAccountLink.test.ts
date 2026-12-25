import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import { firstValueFrom as first, of } from 'rxjs';
import { AuthenticationAccounts } from '../../src/authentication/Accounts';
import { Services, UserAccountLinkError } from '../../src/identity/Users';
import type { InternalRecomputableMutationOptions } from '../../src/RecordsService';
import { createSinonStubLogger } from '../logger.test';

const member = { id: 'member', branding: 'b', name: 'Member' };
const editor = { id: 'editor', branding: { id: 'b' }, name: 'Editor' };
const foreign = { id: 'other', branding: { id: 'foreign' } };
const email = 'Alias.+@Example.invalid';
const row = { redboxOid: 'oid', metaMetadata: { brandId: 'b' }, authorization: { edit: ['alias'] } };

function fixture() {
  const primary = { id: 'p', username: 'owner', roles: [member] };
  const secondary = { id: 's', username: 'alias', email, roles: [member, editor, editor] };
  const alias = { ...secondary, linkedPrimaryUserId: 'p', accountLinkState: 'linked-alias', hasApiKey: false };
  const link = {
    primaryUserId: 'p',
    secondaryUserId: 's',
    primaryUsername: 'owner',
    secondaryUsername: 'alias',
    brandId: 'b',
    status: 'active',
    createdBy: 'operator',
  };
  const one = sinon.stub().resolves(null);
  one.withArgs('user', { id: 'p' }, { populate: ['roles'] }).resolves(primary);
  one.withArgs('user', { id: 's' }, { populate: ['roles'] }).resolves(secondary);
  const list = sinon.stub().resolves([]);
  list.withArgs('role', { branding: 'b' }).resolves([member, editor]);
  list
    .withArgs('userlink', { primaryUserId: 'p', brandId: 'b', status: 'active' })
    .resolves([link, { ...link, brandId: 'other' }]);
  list.withArgs('user', { id: ['s'] }).resolves([alias]);
  const repository = {
    one,
    list,
    create: sinon.stub().resolves({}),
    update: sinon.stub(),
    memberships: sinon.stub().resolves([]),
    markLinkedAlias: sinon.stub().resolves(alias),
    addMemberships: sinon.stub().resolves(),
    removeMemberships: sinon.stub().resolves(),
    replaceMemberships: sinon.stub(),
  };
  const accounts = sinon.createStubInstance(AuthenticationAccounts);
  accounts.getEffectiveUser.withArgs(primary).returns(of(primary));
  const find = sinon.stub().resolves([row]);
  const mutateMetaInternal = sinon.stub().resolves({ wasPersisted: () => true, outcome: 'saved' });
  const records = { mutateMetaInternal, provideUserAccessAndRemovePendingAccess: sinon.stub() };
  const log = createSinonStubLogger(sinon);
  const emitSecurityEvent = sinon.stub().resolves();
  const input = {
    repository,
    accounts,
    log,
    emitSecurityEvent,
    defaultBrand: sinon.stub(),
    recordAccess: { storage: { records: { find } }, records },
  };
  const service = new Services.Users(input);
  const linkCall = () => service.linkAccounts('p', 's', 'operator', 'b');
  const run = () => first(linkCall());
  const untouched = () => {
    for (const op of [
      repository.markLinkedAlias,
      repository.create,
      repository.addMemberships,
      repository.removeMemberships,
      mutateMetaInternal,
      emitSecurityEvent,
    ])
      sinon.assert.notCalled(op);
  };
  return {
    ...repository,
    service,
    primary,
    secondary,
    alias,
    link,
    find,
    mutateMetaInternal,
    records,
    emitSecurityEvent,
    log,
    input,
    linkCall,
    run,
    untouched,
  };
}

describe('Injected linkAccounts', () => {
  it('should create links and rewrite authorization references', async () => {
    const f = fixture();
    const operation = f.linkCall();
    const [result, repeat] = await Promise.all([first(operation), first(operation)]);
    assert.deepEqual(result, repeat);
    assert.deepEqual(result.impact, { rolesMerged: 1, recordsRewritten: 1 });
    assert.deepEqual(
      result.linkedAccounts.map(u => u.id),
      ['s']
    );
    assert.equal(result.primary.id, 'p');
    sinon.assert.calledOnceWithExactly(f.markLinkedAlias, { id: 's', username: 'alias', email }, 'p');
    sinon.assert.calledOnceWithExactly(f.addMemberships, 'user', 'p', ['editor']);
    sinon.assert.calledOnceWithExactly(f.removeMemberships, 'user', 's', ['member', 'editor']);
    sinon.assert.notCalled(f.replaceMemberships);
    sinon.assert.notCalled(f.update);
    sinon.assert.notCalled(f.records.provideUserAccessAndRemovePendingAccess);
    assert.deepEqual(f.create.firstCall.args, ['userlink', f.link]);
    assert.equal(f.create.secondCall.args[0], 'useraudit');
    const audit = f.create.secondCall.args[1];
    assert.equal(audit.action, 'link-accounts');
    assert.equal(audit.user.username, 'operator');
    const context = {
      primaryUserId: 'p',
      secondaryUserId: 's',
      primaryUsername: 'owner',
      secondaryUsername: 'alias',
      brandId: 'b',
      ...result.impact,
    };
    assert.deepEqual(JSON.parse(audit.additionalContext), context);
    assert.deepEqual(f.emitSecurityEvent.firstCall.args.slice(1), ['link-accounts', context]);
    sinon.assert.callOrder(
      f.find,
      f.markLinkedAlias,
      f.create,
      f.addMemberships,
      f.removeMemberships,
      f.mutateMetaInternal,
      f.create,
      f.emitSecurityEvent
    );
    sinon.assert.calledTwice(f.create);
  });
  it('rejects a shared primary before linking a locally controlled alias to foreign permissions', async () => {
    const f = fixture();
    Object.assign(f.primary, { roles: [member, foreign] });
    await assert.rejects(f.run(), { message: 'Primary user belongs to a different brand and cannot be linked here' });
    f.untouched();
  });
  it('should reject linking a secondary user that already has linked accounts', async () => {
    const f = fixture();
    f.one.withArgs('userlink', { primaryUserId: 's', status: 'active' }).resolves({ brandId: 'other' });
    await assert.rejects(f.run(), { message: 'Secondary user already has linked accounts' });
    f.untouched();
  });
  it('uses exact populated IDs and rejects mismatched accounts without username fallback', async () => {
    for (const value of [null, { id: 'different' }, { id: ['p'] }]) {
      const f = fixture();
      f.one.withArgs('user', { id: 'p' }, { populate: ['roles'] }).resolves(value);
      await assert.rejects(f.run(), UserAccountLinkError);
      f.untouched();
      assert.equal(f.one.callCount, 2);
    }
  });
  it('rejects blank selectors, self links, malformed accounts, aliases and foreign grants', async () => {
    for (const key of ['p', 's', 'operator', 'b']) {
      const f = fixture();
      const args = ['p', 's', 'operator', 'b'].map(x => (x === key ? ' ' : x));
      await assert.rejects(first(f.service.linkAccounts(args[0], args[1], args[2], args[3])), UserAccountLinkError);
      f.untouched();
    }
    for (const change of [
      { loginDisabled: true },
      { linkedPrimaryUserId: 's' },
      { accountLinkState: 'linked-alias' },
      { roles: [] },
      { username: 'alias' },
    ]) {
      const f = fixture();
      Object.assign(f.primary, change);
      await assert.rejects(f.run(), UserAccountLinkError);
      f.untouched();
    }
    for (const change of [
      { roles: [foreign] },
      { username: ['alias'] },
      { email: ' ' },
      { email: {} },
      { linkedPrimaryUserId: 'p' },
      { linkedPrimaryUserId: 'other' },
      { accountLinkState: 'linked-alias' },
    ]) {
      const f = fixture();
      Object.assign(f.secondary, change);
      await assert.rejects(f.run(), UserAccountLinkError);
      f.untouched();
    }
    const f = fixture();
    await assert.rejects(first(f.service.linkAccounts('p', 'p', 'operator', 'b')), UserAccountLinkError);
    f.untouched();
  });
  it('rejects disabled and malformed secondary login flags before any effects', async () => {
    for (const loginDisabled of [true, 'false', 0, [false], [null]]) {
      const f = fixture();
      Object.assign(f.secondary, { loginDisabled });
      await assert.rejects(
        f.run(),
        error =>
          error instanceof UserAccountLinkError && error.message === 'Cannot link accounts: secondary user is disabled'
      );
      f.untouched();
      sinon.assert.notCalled(f.find);
    }
  });

  it('accepts enabled and legacy secondaries with no inbound references', async () => {
    for (const loginDisabled of [false, null, undefined]) {
      const f = fixture();
      if (loginDisabled !== undefined) Object.assign(f.secondary, { loginDisabled });
      f.one.withArgs('user', { linkedPrimaryUserId: 'p' }).resolves({ id: 'unrelated' });
      assert.equal((await f.run()).primary.id, 'p');
      sinon.assert.calledOnce(f.markLinkedAlias);
    }
  });

  for (const accountLinkState of ['linked-alias', 'active']) {
    it(`rejects an inbound ${accountLinkState} reference without link history`, async () => {
      const f = fixture();
      f.one.withArgs('user', { linkedPrimaryUserId: 's' }).resolves({
        id: 'child',
        accountLinkState,
        linkedPrimaryUserId: 's',
      });
      await assert.rejects(
        f.run(),
        error => error instanceof UserAccountLinkError && error.message === 'Secondary user already has linked accounts'
      );
      f.untouched();
      sinon.assert.notCalled(f.find);
    });
  }

  it('rejects either identity already recorded as an active alias across brands', async () => {
    for (const secondaryUserId of ['p', 's']) {
      const f = fixture();
      f.one.withArgs('userlink', { secondaryUserId, status: 'active' }).resolves({ brandId: 'other' });
      await assert.rejects(f.run(), UserAccountLinkError);
      f.untouched();
    }
  });
  it('allows roleless secondaries and skips unrelated search results', async () => {
    const f = fixture();
    f.secondary.roles = [];
    f.find.resolves([{ ...row, authorization: { editPending: ['x' + email] } }]);
    assert.deepEqual((await f.run()).impact, { rolesMerged: 0, recordsRewritten: 0 });
    sinon.assert.notCalled(f.addMemberships);
    sinon.assert.notCalled(f.removeMemberships);
    sinon.assert.notCalled(f.mutateMetaInternal);
  });
  it('checks the catalogue and last active Admin before claiming an alias', async () => {
    for (const roles of [[member], [editor], [member, { ...editor, name: 'Admin' }]]) {
      const f = fixture();
      f.list.withArgs('role', { branding: 'b' }).resolves(roles);
      await assert.rejects(f.run(), /Membership changed|last active Admin/);
      f.untouched();
    }
  });
  it('checks required capabilities before writing', async () => {
    for (const key of ['markLinkedAlias', 'create', 'addMemberships', 'removeMemberships', 'mutateMetaInternal']) {
      const f = fixture();
      const service = new Services.Users({
        ...f.input,
        repository: { ...f.input.repository, [key]: undefined },
        recordAccess: { ...f.input.recordAccess, records: { ...f.records, [key]: undefined } },
      });
      await assert.rejects(
        first(service.linkAccounts('p', 's', 'operator', 'b')),
        error => error instanceof Error && !(error instanceof UserAccountLinkError)
      );
      f.untouched();
    }
  });
  it('preflights sparse, foreign and noncanonical targets before any writes', async () => {
    for (const bad of [
      [row, , row],
      [row, { ...row, metaMetadata: { brandId: 'other' } }],
      [row, { ...row, authorization: { edit: [{}] } }],
      ...[null, [], {}, ' oid', 'oid ', '', 'a/b', 'a'.repeat(129)].map(redboxOid => [row, { ...row, redboxOid }]),
    ]) {
      const f = fixture();
      f.find.resolves(bad);
      await assert.rejects(f.run());
      f.untouched();
    }
  });
  it('stops a lost transition or inconsistent projection without replay', async () => {
    for (const change of [
      null,
      { id: 'x' },
      { username: 'changed' },
      { email: 'changed' },
      { linkedPrimaryUserId: 'other' },
      { accountLinkState: 'active' },
      { hasApiKey: true },
      { loginDisabled: true },
    ]) {
      const f = fixture();
      f.markLinkedAlias.resolves(change && { ...f.alias, ...change });
      const op = f.linkCall();
      await assert.rejects(first(op));
      await assert.rejects(first(op));
      sinon.assert.calledOnce(f.markLinkedAlias);
      sinon.assert.notCalled(f.create);
      sinon.assert.notCalled(f.addMemberships);
      sinon.assert.notCalled(f.mutateMetaInternal);
    }
  });
  it('recomputes exact permissions from each fresh snapshot and scopes literal email matching', async () => {
    const f = fixture();
    await f.run();
    const regex = { $regex: '^Alias\\.\\+@Example\\.invalid$', $options: 'i' };
    assert.deepEqual(f.find.firstCall.args, [
      {
        'metaMetadata.brandId': 'b',
        $or: [
          { 'authorization.edit': 'alias' },
          { 'authorization.view': 'alias' },
          { 'authorization.editPending': regex },
          { 'authorization.viewPending': regex },
        ],
      },
    ]);
    const { mutate, ...options }: InternalRecomputableMutationOptions = f.mutateMetaInternal.firstCall.args[0];
    assert.deepEqual(options, {
      oid: 'oid',
      actor: { kind: 'service', id: 'UsersService.rewriteLinkedRecordAuthorizations' },
      authorization: { kind: 'service' },
      user: { username: 'operator' },
      triggerPreSaveTriggers: false,
      triggerPostSaveTriggers: false,
      retry: { idempotent: true, recomputable: true, maxAttempts: 3 },
    });
    const apply = (snapshot: unknown) => Reflect.apply(mutate, undefined, [snapshot]);
    const permissions = {
      edit: ['new', 'new', 'alias', 'owner', 'alias'],
      editPending: ['Mixed', email.toUpperCase()],
      viewPending: ['Unrelated', email],
      viewRoles: ['role'],
      stored: { edit: ['alias'] },
    };
    const snapshot = Object.freeze({ ...row, authorization: Object.freeze(permissions) });
    const next = apply(snapshot);
    assert.deepEqual(next.authorization, {
      ...permissions,
      edit: ['new', 'new', 'owner'],
      editPending: ['Mixed'],
      viewPending: ['Unrelated'],
      view: ['owner'],
    });
    assert.deepEqual(apply(next), next);
    const stale = { ...row, authorization: { view: ['fresh'] } };
    assert.deepEqual(apply(stale), stale);
    for (const delta of [{ redboxOid: 'wrong' }, { metaMetadata: { brandId: 'other' } }, { metaMetadata: null }])
      assert.throws(() => apply({ ...row, ...delta }));
  });
  it('counts persisted warnings with sanitized diagnostics and awaits the observer', async () => {
    const f = fixture();
    f.mutateMetaInternal.resolves({
      outcome: 'saved-with-warnings',
      message: 'private',
      requestId: 'private',
      wasPersisted: () => true,
    });
    let done = false;
    f.emitSecurityEvent.callsFake(async () => {
      await new Promise(resolve => setImmediate(resolve));
      done = true;
    });
    assert.equal((await f.run()).impact.recordsRewritten, 1);
    assert.ok(done);
    assert.ok(!JSON.stringify(f.log.warn.args).includes('private'));
  });
  it('leaves partial effects on failure and never audits an unsuccessful rewrite', async () => {
    const f = fixture();
    f.find.resolves([row, { ...row, redboxOid: 'second' }, { ...row, redboxOid: 'third' }]);
    f.mutateMetaInternal.onSecondCall().resolves({ wasPersisted: () => false, message: 'private' });
    await assert.rejects(f.run(), { message: 'Account permission rewrite failed' });
    sinon.assert.calledTwice(f.mutateMetaInternal);
    sinon.assert.calledOnce(f.create);
    sinon.assert.notCalled(f.emitSecurityEvent);
  });
  it('propagates infrastructure errors and stops before removing grants on failed addition', async () => {
    const f = fixture();
    const error = new Error('infrastructure');
    f.addMemberships.rejects(error);
    await assert.rejects(f.run(), e => e === error);
    sinon.assert.notCalled(f.removeMemberships);
    sinon.assert.notCalled(f.mutateMetaInternal);
    sinon.assert.calledOnce(f.create);
  });
  it('does not emit a security event or return success after failed audit persistence', async () => {
    const f = fixture();
    const failure = new Error('audit unavailable');
    f.create.onSecondCall().rejects(failure);
    await assert.rejects(f.run(), error => error === failure);
    sinon.assert.calledOnce(f.mutateMetaInternal);
    sinon.assert.notCalled(f.emitSecurityEvent);
  });
  it('rejects a last active Admin as a safe validation error before the transition', async () => {
    const f = fixture();
    f.list.withArgs('role', { branding: 'b' }).resolves([member, { ...editor, name: 'Admin' }]);
    await assert.rejects(
      f.run(),
      error => error instanceof UserAccountLinkError && error.message === 'The last active Admin cannot be removed'
    );
    f.untouched();
  });

  it('treats null pending lists as empty when linking and recomputing record permissions', async () => {
    const f = fixture();
    const unrelated = row.redboxOid;
    const permissions = {
      edit: [unrelated, f.secondary.username],
      view: [unrelated],
      editPending: null,
      viewPending: null
    };
    const initial = { ...row, authorization: permissions };
    const original = structuredClone(initial);
    f.find.resolves([initial]);
    assert.equal((await f.run()).impact.recordsRewritten, 1);
    sinon.assert.calledOnce(f.mutateMetaInternal);
    const { mutate }: InternalRecomputableMutationOptions = f.mutateMetaInternal.firstCall.args[0];
    const apply = (snapshot: unknown) => Reflect.apply(mutate, undefined, [snapshot]);
    const next = apply(initial);
    assert.deepEqual(next.authorization, { ...permissions, edit: [unrelated, f.primary.username] });
    assert.deepEqual(apply(next), next);
    assert.deepEqual(initial, original);

    const fresh = {
      ...row,
      authorization: {
        ...permissions,
        edit: [unrelated],
        view: [f.secondary.username, unrelated],
        editPending: [unrelated, email.toUpperCase()]
      }
    };
    const prior = structuredClone(fresh);
    const updated = apply(fresh);
    assert.deepEqual(updated.authorization, {
      ...fresh.authorization,
      edit: [unrelated, f.primary.username],
      view: [f.primary.username, unrelated],
      editPending: [unrelated]
    });
    assert.deepEqual(apply(updated), updated);
    assert.deepEqual(fresh, prior);
    const unmatched = { ...initial, authorization: { ...permissions, edit: [unrelated] } };
    assert.equal(apply(unmatched), unmatched);
  });

  it('rejects malformed pending lists and null active grants before linking', async () => {
    const prepared = fixture();
    await prepared.run();
    const { mutate }: InternalRecomputableMutationOptions = prepared.mutateMetaInternal.firstCall.args[0];
    const sparse = new Array<string>(2);
    sparse[1] = email;
    const malformed = [email, {}, [email, null], sparse];
    for (const change of [
      ...malformed.map(editPending => ({ editPending })),
      ...malformed.map(viewPending => ({ viewPending })),
      { edit: null },
      { view: null }
    ]) {
      const f = fixture();
      const invalid = { ...row, authorization: { ...row.authorization, ...change } };
      f.find.resolves([invalid]);
      await assert.rejects(f.run());
      f.untouched();
      assert.throws(() => Reflect.apply(mutate, undefined, [invalid]));
    }
  });
});
