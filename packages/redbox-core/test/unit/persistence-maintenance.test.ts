import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import * as runtime from '../../src/persistence/runtime';
import * as cache from '../../src/persistence/cache/preflight';
import * as catalog from '../../src/persistence/prisma/catalog';
import * as generationModel from '../../src/persistence/generation-model/preflight';
import * as knowledge from '../../src/persistence/knowledge/preflight';
import * as generationProfile from '../../src/persistence/generation-profile/preflight';
import * as figshare from '../../src/persistence/figshare/preflight';
import * as indexes from '../../src/persistence/indexes';
import { prepareSelectedPersistenceIndexes as prepare } from '../../src/persistence/maintenance';
import { selectedAgendaMongoOptions } from '../../src/queues/indexes';

describe('selected persistence maintenance', () => {
  const sandbox = sinon.createSandbox();
  const makeOwner = () => Object.freeze({ config: Object.freeze({}), log: { warn() {} } });
  let owner: ReturnType<typeof makeOwner>;
  let firstEnsure: sinon.SinonSpy;
  const storage = {
    inspectPrismaStagedStorage: sinon.stub(),
    ensurePrismaStagedStorageIndexes: sinon.stub(),
  };

  beforeEach(() => {
    owner = makeOwner();
    storage.inspectPrismaStagedStorage.reset();
    storage.ensurePrismaStagedStorageIndexes.reset();
    storage.inspectPrismaStagedStorage.resolves([]);
    firstEnsure = sandbox.spy(cache, 'ensureCachePersistenceIndex');
    sandbox.stub(runtime, 'mongoDatabase').resolves({ command: async () => ({ version: '9.0.4' }) } as never);
    sandbox.stub(catalog, 'persistenceCollections').resolves([]);
    sandbox.stub(catalog, 'persistenceCollectionIndexes').resolves([]);
    sandbox.stub(generationModel, 'inspectGenerationModelPersistence').resolves([]);
    sandbox.stub(generationModel, 'ensureGenerationModelPersistenceIndexes').resolves([]);
    sandbox.stub(knowledge, 'inspectKnowledgePersistence').resolves([]);
    sandbox.stub(knowledge, 'ensureKnowledgePersistenceIndexes').resolves([]);
    sandbox.stub(generationProfile, 'inspectGenerationProfilePersistence').resolves([]);
    sandbox.stub(generationProfile, 'ensureGenerationProfilePersistenceIndexes').resolves([]);
    sandbox.stub(figshare, 'inspectFigsharePersistence').resolves([]);
    sandbox.stub(figshare, 'ensureFigsharePersistenceIndexes').resolves([]);
    for (const method of ['inspectPersistenceIndex', 'ensurePersistenceIndex'] as const)
      sandbox.stub(indexes, method).callsFake(async (_owner, index) => ({ ...index, index: 'ready' }));
  });
  afterEach(async () => {
    sandbox.restore();
    await runtime.cleanupPersistence(owner);
  });

  for (const blocker of ['duplicate', 'array']) {
    it(`checks late Agenda ${blocker} keys before the first ensure`, async () => {
      const createIndex = sandbox.stub();
      const jobs = {
        createIndex,
        findOne: async (query: { redboxRegistered?: boolean }) =>
          blocker === 'array' && query.redboxRegistered ? { _id: 1 } : null,
        aggregate: ([{ $match }]: { $match: { redboxRegistered?: boolean } }[]) => ({
          toArray: async () => (blocker === 'duplicate' && $match.redboxRegistered ? [{ count: 2 }] : []),
        }),
      };
      sandbox.stub(runtime, 'mongoResourceDatabase').resolves({
        listCollections: () => ({ next: async () => null }),
        collection: () => jobs,
      } as never);
      const agenda = { db: 'mongodb://127.0.0.1/jobs', collection: 'custom' };
      const selection = { storage, agenda };
      const result = await prepare(owner, 'inspect', selection);
      assert.equal(result.groups.filter(report => report.group === 'agenda').length, 5);
      await assert.rejects(prepare(owner, 'ensure', selection), { code: 'index-ensure' });
      sinon.assert.notCalled(firstEnsure);
      sinon.assert.notCalled(storage.ensurePrismaStagedStorageIndexes);
      sinon.assert.notCalled(createIndex);
    });
  }

  it('blocks earlier DDL for an ambiguous session TTL', async () => {
    const ttl = { key: { expires: 1 }, name: 'expires_1', expireAfterSeconds: 0 };
    const existing = [ttl, { ...ttl, name: 'alternate', hidden: true }];
    sandbox.stub(runtime, 'mongoSessionDatabase').resolves({
      listCollections: () => ({ next: async () => ({ name: 'custom' }) }),
      collection: () => ({ listIndexes: () => ({ toArray: async () => existing }) }),
    } as never);
    const result = await prepare(owner, 'ensure', { storage, session: { collection: 'custom' } });
    assert.equal(result.groups.at(-1)?.index, 'conflicting');
    sinon.assert.notCalled(firstEnsure);
  });

  it('uses the injected provider, skips SQS-only transport and rechecks after ensure', async () => {
    const connect = sandbox.stub(runtime, 'mongoResourceDatabase');
    const agenda = selectedAgendaMongoOptions({ options: { backend: 'sqs' }, jobs: {} });
    const result = await prepare(owner, 'ensure', { storage, agenda });
    assert.equal(result.ready, true);
    assert(!result.groups.some(report => report.group === 'agenda' || report.group === 'sessions'));
    sinon.assert.calledTwice(storage.inspectPrismaStagedStorage);
    sinon.assert.calledOnceWithExactly(storage.ensurePrismaStagedStorageIndexes, owner);
    sinon.assert.notCalled(connect);
    assert(runtime.persistenceReady(owner));
  });

  it('validates both provider methods before inspection', async () => {
    for (const method of Object.keys(storage)) {
      await assert.rejects(prepare(owner, 'ensure', { storage: { ...storage, [method]: null } }), {
        code: 'configuration',
      });
    }
    sinon.assert.notCalled(firstEnsure);
    sinon.assert.notCalled(storage.inspectPrismaStagedStorage);
  });

  it('filters private provider failures during inspection and ensure', async () => {
    storage.inspectPrismaStagedStorage.onFirstCall().rejects(new Error('private'));
    storage.ensurePrismaStagedStorageIndexes.rejects(new Error('private'));
    for (const code of ['index-inspection', 'index-ensure']) {
      await assert.rejects(prepare(owner, 'ensure', { storage }), error => {
        assert.doesNotMatch(String(error), /private/);
        return error instanceof Error && 'code' in error && error.code === code;
      });
    }
  });

  it('holds admission through reinspection while cleanup waits and refuses new work', async () => {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    storage.inspectPrismaStagedStorage.onFirstCall().callsFake(async () => {
      started.resolve();
      await release.promise;
      return [];
    });
    const work = prepare(owner, 'ensure', { storage });
    await started.promise;
    const closing = runtime.cleanupPersistence(owner);
    try {
      await assert.rejects(prepare(owner, 'ensure', { storage }), { code: 'lifecycle' });
    } finally {
      release.resolve();
    }
    assert((await work).ready);
    await closing;
    sinon.assert.calledTwice(storage.inspectPrismaStagedStorage);
    assert.equal(runtime.persistenceReady(owner), false);
  });

  it('refuses a cold quiesced owner', async () => {
    runtime.quiescePersistence(owner);
    await assert.rejects(prepare(owner, 'ensure', { storage }), { code: 'lifecycle' });
    sinon.assert.notCalled(firstEnsure);
  });

  it('leaves failed cleanup to the caller', async () => {
    runtime.initializeOwnedPersistence(owner);
    const close = sandbox.stub().resolves();
    close.onFirstCall().rejects(new Error('private'));
    runtime.registerPersistenceResource(owner, 'fixture', { close });
    await assert.rejects(runtime.cleanupPersistence(owner), { code: 'cleanup' });
    await assert.rejects(prepare(owner, 'ensure', { storage }), { code: 'lifecycle' });
    sinon.assert.calledOnce(close);
    sinon.assert.notCalled(firstEnsure);
  });
});
