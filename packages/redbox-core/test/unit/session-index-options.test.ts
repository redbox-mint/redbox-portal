import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import * as runtime from '../../src/persistence/runtime';
import { prepareSessionIndexes } from '../../src/persistence/sessions/indexes';

describe('session TTL index option inspection', () => {
  const sandbox = sinon.createSandbox();
  const owner = { config: {}, log: { warn() {} } };
  const required = { name: 'expires_1', key: { expires: 1 }, expireAfterSeconds: 0 };
  let existing: Record<string, unknown>[];
  let create: sinon.SinonStub;
  let database: sinon.SinonStub;
  beforeEach(() => {
    runtime.initializeOwnedPersistence(owner);
    existing = [required];
    create = sandbox.stub().callsFake(async (key, options) => {
      existing = [{ key, ...options }];
      return options.name;
    });
    database = sandbox.stub(runtime, 'mongoSessionDatabase').resolves({
      listCollections: () => ({ next: async () => ({ name: 'sessions' }) }),
      collection: () => ({ listIndexes: () => ({ toArray: async () => existing }), createIndex: create }),
    } as never);
  });
  afterEach(async () => {
    sandbox.restore();
    await runtime.cleanupPersistence(owner);
  });
  it('rejects new maintenance while the owner is draining', async () => {
    runtime.quiescePersistence(owner);
    await assert.rejects(prepareSessionIndexes(owner, {}, 'ensure'), /unavailable or draining/);
    sinon.assert.notCalled(database);
  });
  for (const hidden of [undefined, false]) {
    it(`accepts the visible TTL index with hidden=${hidden}`, async () => {
      existing = [{ ...required, hidden }];
      assert.equal((await prepareSessionIndexes(owner, {}, 'inspect'))[0].index, 'ready');
    });
  }
  for (const change of [
    { expireAfterSeconds: 60 },
    { hidden: true },
    { prepareUnique: true },
    { sparse: true },
    { unique: true },
    { partialFilterExpression: { active: true } },
    { key: { other: 1 } },
    { collation: { locale: 'en' } },
  ]) {
    it(`refuses ${JSON.stringify(change)} drift before ensure`, async () => {
      existing = [{ ...required, ...change }];
      assert.equal((await prepareSessionIndexes(owner, {}, 'inspect'))[0].index, 'conflicting');
      assert.equal((await prepareSessionIndexes(owner, {}, 'ensure'))[0].index, 'conflicting');
      assert.equal(create.callCount, 0);
      existing.push({ ...required, name: 'visible-equivalent' });
      assert.equal((await prepareSessionIndexes(owner, {}, 'inspect'))[0].index, 'conflicting');
    });
  }
  it('preserves an equivalent name but refuses a conflicting alternate even alongside the canonical index', async () => {
    existing = [{ ...required, name: 'custom' }];
    assert.equal((await prepareSessionIndexes(owner, {}, 'ensure'))[0].index, 'ready');
    existing = [required, { ...required, name: 'custom', expireAfterSeconds: 60 }];
    assert.equal((await prepareSessionIndexes(owner, {}, 'ensure'))[0].index, 'conflicting');
    assert.equal(create.callCount, 0);
  });
  it('reports a missing index after unverified creation', async () => {
    existing = [];
    create.resolves('expires_1');
    assert.equal((await prepareSessionIndexes(owner, {}, 'ensure'))[0].index, 'missing');
    assert.equal(create.callCount, 1);
  });
  it('refuses a non-simple collection before creating an index', async () => {
    const db = await runtime.mongoSessionDatabase(owner, {});
    sandbox.stub(db, 'listCollections').returns({
      next: async () => ({ name: 'sessions', options: { collation: { locale: 'en' } } }),
    } as never);
    await assert.rejects(prepareSessionIndexes(owner, {}, 'ensure'), /simple collation/);
    assert.equal(create.callCount, 0);
  });
  it('creates only a missing TTL index with zero expiry', async () => {
    existing = [];
    assert.equal((await prepareSessionIndexes(owner, {}, 'ensure'))[0].index, 'ready');
    assert.deepEqual(create.firstCall.args, [{ expires: 1 }, { name: 'expires_1', expireAfterSeconds: 0 }]);
  });
});
