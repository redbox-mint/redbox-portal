import assert from 'node:assert/strict';
import { MongoClient } from 'mongodb';
import * as sinon from 'sinon';
import * as persistence from '../../src/persistence/runtime';
import type { PersistenceOwner } from '../../src/persistence/owner';
import * as preflight from '../../src/persistence/identity/preflight';
import * as repositories from '../../src/persistence/identity/PrismaIdentityRepositories';
import { createCorePrismaClient } from '../../src/persistence/prisma/client';
import {
  getIdentityRepositories,
  initializeIdentityPersistence,
  initializeOwnedIdentityPersistence,
} from '../../src/persistence/identity/runtime';

describe('identity persistence effects', () => {
  const owner = Object.freeze({ config: {}, log: { warn() {} } });
  const row = { id: 'one', email: 'one@example.invalid', username: 'user-one' };
  const sandbox = sinon.createSandbox();
  let client: ReturnType<typeof createCorePrismaClient>;

  beforeEach(() => {
    client = createCorePrismaClient(new MongoClient('mongodb://fixture/unit'), 'unit');
    const database: { prismaDatabase(app: PersistenceOwner, name: 'mongodb'): Promise<typeof client> } = persistence;
    sandbox.stub(database, 'prismaDatabase').resolves(client);
  });

  afterEach(async () => {
    sandbox.restore();
    await persistence.cleanupPersistence(owner);
    await client.close();
  });

  it('shares one admitted writer and awaits its method with the original row and receiver', async () => {
    sandbox.stub(preflight, 'inspectIdentityPersistence').resolves([]);
    const factory = sandbox.spy(repositories, 'prismaIdentityRepositories');
    const gate = Promise.withResolvers<void>();
    const input = {
      async assignPendingAccess(user: Record<string, unknown>) {
        assert.equal(this, input);
        assert.equal(user, row);
        await gate.promise;
      },
    };
    persistence.initializeOwnedPersistence(owner);
    const start = () => initializeOwnedIdentityPersistence(owner, input);
    await Promise.all([
      start(),
      start(),
      assert.rejects(initializeOwnedIdentityPersistence(owner, { ...input }), /already bound/),
    ]);
    assert.equal(factory.callCount, 1);
    const effect = factory.firstCall.args[1];
    let finished = false;
    const pending = effect(row).then(() => {
      finished = true;
    });
    await new Promise(resolve => setImmediate(resolve));
    gate.resolve();
    assert.equal(finished, false);
    await pending;
    assert.equal(finished, true);
  });

  it('discards rejected and closed bindings and forwards writer failures', async () => {
    const inspect = sandbox.stub(preflight, 'inspectIdentityPersistence').resolves([]);
    inspect.onFirstCall().rejects(new Error('preflight failed'));
    const factory = sandbox.spy(repositories, 'prismaIdentityRepositories');
    const discarded = { assignPendingAccess: sinon.stub().resolves() };
    await assert.rejects(initializeOwnedIdentityPersistence(owner, discarded), { code: 'not-initialized' });
    persistence.initializeOwnedPersistence(owner);
    await assert.rejects(initializeOwnedIdentityPersistence(owner, discarded), /preflight failed/);
    await persistence.cleanupPersistence(owner);
    persistence.initializeOwnedPersistence(owner);
    const failure = new Error('assignment failed');
    await initializeOwnedIdentityPersistence(owner, {
      async assignPendingAccess() {
        throw failure;
      },
    });
    await assert.rejects(factory.firstCall.args[1](row), failure);
    await persistence.cleanupPersistence(owner);
    persistence.initializeOwnedPersistence(owner);
    await initializeOwnedIdentityPersistence(owner);
    await factory.secondCall.args[1](row);
    await assert.rejects(initializeOwnedIdentityPersistence(owner, discarded), /already bound/);
    sinon.assert.notCalled(discarded.assignPendingAccess);
  });

  it('passes email and the persisted ID to the portal-style writer', async () => {
    sandbox.stub(preflight, 'inspectIdentityPersistence').resolves([]);
    const factory = sandbox.spy(repositories, 'prismaIdentityRepositories');
    const assign = sinon.stub().resolves();
    persistence.initializeOwnedPersistence(owner);
    await initializeOwnedIdentityPersistence(owner, {
      assignPendingAccess: user => assign(String(user.email), String(user.id)),
    });
    await factory.firstCall.args[1](row);
    sinon.assert.calledOnceWithExactly(assign, row.email, row.id);
  });

  it('resolves the current access writer only for its application owner', async () => {
    sandbox.stub(preflight, 'inspectIdentityPersistence').resolves([]);
    const factory = sandbox.spy(repositories, 'prismaIdentityRepositories');
    const app = Object.freeze({ config: {}, log: { warn() {} } });
    const previous = sinon.stub().resolves();
    const assign = sinon.stub().resolves();
    let current = previous;
    try {
      await assert.rejects(initializeIdentityPersistence(app, {} as never), /requires an access writer/);
      await initializeIdentityPersistence(app, {
        assignPendingAccess: user => current(user.email, user.username),
      });
      current = assign;
      await factory.firstCall.args[1](row);
      persistence.initializeOwnedPersistence(owner);
      await initializeOwnedIdentityPersistence(owner);
      await factory.secondCall.args[1](row);
      sinon.assert.notCalled(previous);
      sinon.assert.calledOnceWithExactly(assign, row.email, row.username);
      assert.notEqual(getIdentityRepositories(owner), getIdentityRepositories(app));
    } finally {
      await persistence.cleanupPersistence(app);
    }
  });
});
