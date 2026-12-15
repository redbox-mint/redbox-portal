import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import { MongoClient } from 'mongodb';
import { MongoAndExpr, MongoFieldFilter, MongoNotExpr } from '@prisma/orm-mongo/query-ast';
import { createCorePrismaClient } from '../../src/persistence/prisma/client';
import { prismaIdentityRepositories } from '../../src/persistence/identity/PrismaIdentityRepositories';

describe('secondary alias transition', () => {
  const expected = { id: 'A'.repeat(24), username: ' Alias ', email: 'Alias@example.invalid' };
  const primary = 'B'.repeat(24);
  let client: ReturnType<typeof createCorePrismaClient>;

  beforeEach(() => {
    client = createCorePrismaClient(new MongoClient('mongodb://fixture/unit'), 'unit');
  });

  afterEach(async () => {
    sinon.restore();
    await client.close();
  });

  function fixture() {
    const pending = sinon.stub().resolves();
    const repo = prismaIdentityRepositories(client, pending, async () => null);
    const mark = repo.markLinkedAlias;
    assert.ok(mark);
    const selection = client.orm.user.where(MongoFieldFilter.eq('_id', expected.id));
    const update = sinon.stub().resolves(null);
    const where = sinon.stub(client.orm.user, 'where').returns(Object.assign(selection, { update }));
    return { mark, where, update, pending };
  }

  for (const [label, row, target] of [
    ['malformed secondary', { ...expected, id: 'bad' }, primary],
    ['malformed primary', expected, primary + '0'],
    ['case-normalized self link', expected, expected.id.toLowerCase()],
    ['blank username', { ...expected, username: '  ' }, primary],
    ['blank email', { ...expected, email: '\t' }, primary],
  ] as const) {
    it(`rejects ${label} before selecting a row`, async () => {
      const { mark, where } = fixture();
      await assert.rejects(mark(row, target), { code: 'identity-value' });
      sinon.assert.notCalled(where);
    });
  }

  it('guards exact identities and legacy states in the same update, returning null on a miss', async () => {
    const { mark, where, update, pending } = fixture();
    assert.equal(await mark(expected, primary), null);
    sinon.assert.calledOnce(where);
    assert.deepEqual(
      where.firstCall.args[0],
      MongoAndExpr.of([
        MongoFieldFilter.eq('_id', expected.id.toLowerCase()),
        MongoFieldFilter.eq('username', expected.username),
        MongoFieldFilter.eq('email', expected.email),
        MongoFieldFilter.in('accountLinkState', ['active', '', null]),
        MongoFieldFilter.in('linkedPrimaryUserId', ['', null]),
        MongoFieldFilter.in('loginDisabled', [false, null]),
        ...['username', 'email', 'accountLinkState', 'linkedPrimaryUserId', 'loginDisabled'].map(
          field => new MongoNotExpr(MongoFieldFilter.of(field, '$type', 'array'))
        ),
      ])
    );
    sinon.assert.calledOnce(update);
    sinon.assert.notCalled(pending);
  });

  it('preserves the enabled login flag without including it in the alias patch', async () => {
    const { mark, update, pending } = fixture();
    update.resolves({
      _id: expected.id.toLowerCase(),
      loginDisabled: false,
      accountLinkState: 'linked-alias',
      linkedPrimaryUserId: primary.toLowerCase(),
    });
    assert.equal((await mark(expected, primary))?.loginDisabled, false);
    assert.ok(!Object.hasOwn(update.firstCall.args[0], 'loginDisabled'));
    sinon.assert.notCalled(pending);
  });

  it('snapshots each field once, limits the patch and returns the sanitized stored row without pending grants', async () => {
    const { mark, update, pending } = fixture();
    const username = sinon.spy(() => expected.username);
    const input = {
      ...expected,
      get username(): string {
        return username();
      },
      name: 'ignored',
    };
    const stored = {
      _id: expected.id.toLowerCase(),
      name: 'Stored',
      password: 'fixture',
      token: '',
      accountLinkState: 'linked-alias',
      linkedPrimaryUserId: primary.toLowerCase(),
    };
    update.resolves(stored);
    const result = await mark(input, primary);
    sinon.assert.calledOnce(username);
    sinon.assert.calledOnce(update);
    const patch = update.firstCall.args[0];
    assert.deepEqual(patch, {
      token: '',
      accountLinkState: 'linked-alias',
      linkedPrimaryUserId: primary.toLowerCase(),
      updatedAt: new Date(patch.updatedAt).toISOString(),
    });
    assert.deepEqual(result, {
      id: stored._id,
      name: stored.name,
      hasApiKey: false,
      accountLinkState: stored.accountLinkState,
      linkedPrimaryUserId: stored.linkedPrimaryUserId,
    });
    sinon.assert.notCalled(pending);
  });

  it('sanitizes an uncertain write failure without retrying or assigning access', async () => {
    const { mark, update, pending } = fixture();
    update.rejects(new Error('private database details'));
    await assert.rejects(mark(expected, primary), {
      code: 'identity-operation',
      message: /^Identity persistence operation failed/,
    });
    sinon.assert.calledOnce(update);
    sinon.assert.notCalled(pending);
  });
});
