const assert = require('node:assert/strict');
const { test } = require('node:test');
const { MongoClient, ObjectId } = require('mongodb');
const { of } = require('rxjs');
const { nothingLogger: log } = require('@researchdatabox/sails-ng-common');
// Initialize the compiled application exports before loading the service modules.
require('../../dist/application');
const { storagePorts } = require('./storage-ports.cjs');
const runtime = require('../../dist/persistence/runtime');
const storage = require('../../dist/persistence/storage/runtime');
const { ensureStoragePersistenceIndexes } = require('../../dist/persistence/storage/preflight');
const { Records } = require('../../dist/records/Records').Services;
const { FigshareSourceIntents } = require('../../dist/records/FigshareSourceIntents');
const { record } = require('../../dist/config/record.config');
const { jsonld } = require('../../dist/config/jsonld.config');
const { RECORD_STORAGE_CONCURRENCY_CAPABILITY_VERSION } = require('../../dist/RecordStorageConcurrency');

const local = { id: String(new ObjectId()), name: 'local' };
const foreign = { id: String(new ObjectId()), name: 'foreign' };
const type = { name: 'plan', searchable: false, concurrentModification: { mode: 'strict' } };
const stage = {
  name: 'draft',
  starting: true,
  config: { form: 'edit', authorization: { editRoles: [], viewRoles: [] } },
};

const recordTypes = { get: () => of(type) };
const forms = {
  getFormByName: (name, _active, brandId) =>
    of({
      name,
      branding: brandId,
      configuration: { name, componentDefinitions: [] },
      attachmentFields: [],
    }),
  getForm: async () => ({ name: 'edit' }),
};

function pipeline(storageService, repository) {
  const brand = id => [local, foreign].find(item => item.id === id);
  const intents = new FigshareSourceIntents({ log, config: () => ({ processing: { enabled: false } }) });
  return new Records({
    log,
    config: { record: structuredClone(record), jsonld },
    storageService,
    repository,
    branding: { getDefault: () => local, getBrandById: brand, getBrand: brand },
    recordTypes,
    workflows: {
      getFirst: () => of(stage),
      get: () => of(stage),
      getAllForRecordType: () => of([stage]),
      getAllForRecordTypeIncludingHidden: () => of([stage]),
    },
    forms,
    validation: {
      resolve: async () => ({ status: 'unresolved', shouldBlock: false, mode: 'shadow', diagnostics: [] }),
    },
    searchService: { index: async () => true, remove: () => {} },
    datastreamService: { listDatastreams: async () => [] },
    translation: { t: key => key },
    evaluateContextVariables: () => ({}),
    emitSecurityEvent: async () => {},
    prepareSourceIntent: intents.prepareSourceIntent.bind(intents),
    wakeFigshareRecord: async () => {},
  });
}

const { HarvestRunService } = require('../../dist/records/HarvestRuns').Services;
const { ensureHarvestPersistenceIndexes } = require('../../dist/persistence/harvest/preflight');
const { createRecordSaveContext } = require('../../dist/RecordSaveResponse');
const { serializeRedboxCanonicalJsonV1 } = require('../../dist/record-contract/canonical-json');
const { createHash } = require('node:crypto');
const digest = value => createHash('sha256').update(serializeRedboxCanonicalJsonV1(value)).digest('hex');
const user = { id: String(new ObjectId()), username: 'writer', roles: [] };
const context = () => createRecordSaveContext({ routeFamily: 'internal', operation: 'create' });
const item = (harvestId, title = harvestId, operation = 'upsert') => ({
  harvestId,
  operation,
  recordRequest: { metadata: { title } },
});
const counts = row => [row.totalProcessed, row.created, row.updated, row.unchanged, row.failed, row.deleted];

async function intercept(target, key, observe, work) {
  const original = target[key];
  target[key] = function (...args) {
    return observe(() => original.apply(this, args), ...args);
  };
  try {
    return await work();
  } finally {
    target[key] = original;
  }
}

test('owned harvest writer on private guarded storage', async t => {
  const base = process.env.HARVEST_MONGO_TEST_URL;
  const url = process.env.RB_HARVEST_WRITER_MONGO_URL;
  assert.match(base, /^mongodb:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/);
  assert.equal(url, base + '/rb_harvest_writer');
  assert.equal(new URL(url).href, url);
  const client = new MongoClient(url),
    db = client.db();
  assert.equal(db.databaseName, 'rb_harvest_writer');
  const owner = { config: { datastores: { mongodb: { url }, redboxStorage: { url } } }, log, emit() {} };
  let records, service;
  assert.equal(Object.hasOwn(global, 'sails'), false);
  assert.equal(Object.hasOwn(global, '_'), false);
  try {
    await client.connect();
    assert.deepEqual(await db.listCollections().toArray(), []);
    const { createPrismaStorage } = require('../../../sails-hook-redbox-storage-mongo/dist/persistence/PrismaStorage');
    const {
      ensurePrismaStagedStorageIndexes,
    } = require('../../../sails-hook-redbox-storage-mongo/dist/persistence/preflight');
    runtime.initializeOwnedPersistence(owner);
    for (const ensure of [
      ensurePrismaStagedStorageIndexes,
      ensureStoragePersistenceIndexes,
      ensureHarvestPersistenceIndexes,
    ]) {
      const reports = await ensure(owner);
      assert.ok(reports.length && reports.every(report => report.index === 'ready'));
    }
    await storage.initializeOwnedStoragePersistence(owner);
    await require('../../dist/persistence/harvest/runtime').initializeOwnedHarvestPersistence(owner);
    const adapter = await createPrismaStorage(owner, storagePorts(log, recordTypes, forms));
    assert.ok(RECORD_STORAGE_CONCURRENCY_CAPABILITY_VERSION);
    assert.equal(adapter.getCapabilities().recordConcurrency, RECORD_STORAGE_CONCURRENCY_CAPABILITY_VERSION);
    records = pipeline(adapter, storage.getStorageRepositories(owner));
    const repository = runtime.getHarvestRepositories(owner);
    service = new HarvestRunService({
      records,
      repository,
      storage: adapter,
      workflows: { get: () => of(stage) },
      config: {},
      log,
    });
    const active = db.collection('record'),
      deleted = db.collection('deletedrecord');
    const read = (harvestId, brand = local) =>
      active.findOne({ harvestId, 'metaMetadata.brandId': brand.id, 'metaMetadata.type': type.name });
    const submit = (sourceRunId, ...rows) =>
      service.submitChunk(
        local,
        type,
        { sourceName: 'fixture', sourceRunId, chunk: { index: 0 }, finalChunk: true, records: rows },
        user,
        context()
      );
    async function history(sourceRunId, guards = 0) {
      const run = await db.collection('harvestrun').findOne({ sourceRunId });
      assert.equal(run.brandId, local.id);
      assert.equal(run.activeSubmissions, guards);
      const runId = String(run._id);
      const attempts = await db.collection('harvestrunchunk').find({ runId }).sort({ attempt: 1 }).toArray();
      const events = await db.collection('harvestrecordevent').find({ runId }).sort({ _id: 1 }).toArray();
      for (const event of events) {
        assert.equal(event.sourceRunId, sourceRunId);
        assert.equal(event.brandId, local.id);
        assert.equal(event.recordType, type.name);
        assert.ok(attempts.some(row => String(row._id) === event.chunkId));
      }
      return { run, attempts, events };
    }
    async function seed(id) {
      const result = await submit('seed-' + id, item(id));
      assert.equal(result.chunk.created, 1, JSON.stringify(result));
      const row = await read(id);
      assert.equal(row.revision, 0);
      return row;
    }
    await t.test('legacy payload, brand scope, source replay and compatibility merge', async () => {
      const data = { title: 'First', owner: 'one', metadata: { nested: 'detail' } };
      async function legacy(payload, brand = local) {
        const [response] = await service.submitLegacyRecords(
          brand,
          type,
          { records: [{ harvest_id: 'legacy', metadata: { data: structuredClone(payload) } }] },
          false,
          user,
          context()
        );
        assert.equal(response.status, true, response.message);
        const row = await read('legacy', brand);
        assert.ok(response.oid);
        assert.equal(row.redboxOid, response.oid);
        // Initial workflow enrichment adds the missing edit form context as BSON null.
        // Replacement updates store exactly the supplied payload.
        assert.deepEqual(row.metadata, row.revision === 0 ? { ...payload, '@context': null } : payload);
        assert.deepEqual(row.harvestSource, {
          algorithm: 'redbox-legacy-harvest-source-v2',
          metadataHash: digest(payload),
          actorHash: digest(user),
          mode: 'replace',
        });
        return row;
      }
      const first = await legacy(data);
      assert.equal(first.revision, 0);
      assert.deepEqual(await legacy(data), first);
      const changed = { ...data, title: 'Second' };
      const second = await legacy(changed);
      assert.equal(second.redboxOid, first.redboxOid);
      assert.equal(second.revision, 1);
      const [merged] = await service.submitCompatibilityRecords(
        local,
        type,
        { records: [item('legacy', 'Merged')] },
        'merge',
        user,
        context()
      );
      assert.equal(merged.status, true, merged.message);
      assert.equal(merged.oid, first.redboxOid);
      const row = await read('legacy');
      assert.deepEqual(row.metadata, { ...data, title: 'Merged' });
      assert.ok(row.harvestSource == null);
      assert.equal(row.revision, 2);
      const restored = await legacy(changed);
      assert.equal(restored.revision, 3);
      assert.equal(restored.redboxOid, first.redboxOid);
      assert.notEqual((await legacy(data, foreign)).redboxOid, first.redboxOid);
      assert.deepEqual(await legacy(changed), restored);
      assert.equal(await active.countDocuments({ harvestId: 'legacy' }), 2);
    });
    await t.test('tracked batch outcomes, history and processed duplicate', async () => {
      const prior = await seed('update'),
        stable = await seed('stable');
      const batch = () =>
        submit(
          'batch',
          item('new'),
          item('update', 'changed', 'update'),
          // Submit the exact enriched value, including the initial JSON-LD context.
          { ...item('stable'), recordRequest: { metadata: structuredClone(stable.metadata) } },
          item('missing', 'missing', 'update')
        );
      const result = await batch();
      const before = await history('batch');
      const created = await read('new'),
        updated = await read('update');
      assert.equal(created.revision, 0);
      assert.equal(updated.redboxOid, prior.redboxOid);
      assert.equal((await batch()).chunk.duplicate, true);
      const after = await history('batch');
      assert.equal(before.run.duplicateChunks, 0);
      assert.equal(after.run.duplicateChunks, 1);
      assert.equal(after.run.chunksProcessed, 1);
      assert.deepEqual(counts(after.run), counts(before.run));
      assert.deepEqual(after.events, before.events);
      assert.deepEqual(after.attempts, before.attempts);
      for (const row of [created, updated, stable]) assert.deepEqual(await read(row.harvestId), row);
      assert.equal(updated.metadata.title, 'changed', JSON.stringify(before.events));
      assert.equal(updated.revision, 1);
      assert.deepEqual(await read('stable'), stable);
      assert.equal(await read('missing'), null);
      assert.equal(before.run.status, 'completed_with_errors');
      assert.deepEqual(
        before.attempts.map(a => [a.attempt, a.status]),
        [[1, 'processed']]
      );
      for (const row of [before.run, before.attempts[0], result.chunk, result.run])
        assert.deepEqual(counts(row), [4, 1, 1, 1, 1, 0]);
      assert.deepEqual(
        before.events.map(e => [e.harvestId, e.oid ?? '', e.outcome, e.status]),
        [
          ['new', created.redboxOid, 'created', true],
          ['update', prior.redboxOid, 'updated', true],
          ['stable', stable.redboxOid, 'unchanged', true],
          ['missing', '', 'failed', false],
        ]
      );
      assert.equal(before.events[3].errorCode, 'missing-record');
      const detail = await service.getRun(local, result.run.id);
      assert.deepEqual([detail.eventsTotal, detail.chunksTotal], [4, 1]);
      assert.deepEqual(counts(detail.aggregateCounts), counts(before.run));
    });
    await t.test('strict tracked delete finalizes a soft deletion', async () => {
      const created = await seed('to-delete');
      const removal = await submit('remove', item('to-delete', 'to-delete', 'delete'));
      const removed = await history('remove');
      assert.deepEqual(counts(removal.chunk), [1, 0, 0, 0, 0, 1], JSON.stringify(removed.events));
      assert.deepEqual(
        removed.events.map(e => [e.oid, e.outcome]),
        [[created.redboxOid, 'deleted']]
      );
      assert.equal(await read('to-delete'), null);
      const tombstone = await deleted.findOne({ redboxOid: created.redboxOid });
      assert.equal(tombstone.lifecycleState, 'deleted');
      assert.equal(tombstone.revision, 2);
    });

    for (const scenario of ['create', 'update', 'competing edit']) {
      await t.test('event append fails after ' + scenario, async () => {
        const id = 'failure-' + scenario.replace(' ', '-');
        const prior = scenario === 'create' ? null : await seed(id);
        let committed, winner;
        const failure = new Error('injected append failure ' + id);
        await intercept(
          repository.events,
          'appendEvents',
          async (_forward, events) => {
            assert.equal(committed, undefined);
            committed = await read(id);
            assert.equal(committed.metadata.title, 'candidate', JSON.stringify(events));
            assert.equal(committed.revision, prior ? 1 : 0);
            assert.equal(events[0].oid, committed.redboxOid);
            assert.equal((await history(id, 1)).events.length, 0);
            if (scenario === 'competing edit') {
              const oid = committed.redboxOid;
              const record = await records.getMeta(oid);
              record.metadata.title = 'winner';
              const response = await records.updateMetaInternal({
                actor: { kind: 'service', id: 'fixture.competitor' },
                authorization: { kind: 'service' },
                mutationClass: 'full-record',
                oid,
                record,
                triggerPreSaveTriggers: false,
                triggerPostSaveTriggers: false,
              });
              assert.equal(response.wasPersisted(), true, JSON.stringify(response));
              winner = await read(id);
              assert.equal(winner.revision, 2);
              assert.equal(winner.metadata.title, 'winner');
            }
            throw failure;
          },
          async () => {
            await assert.rejects(submit(id, item(id, 'candidate')), error => {
              assert.ok(error.message.includes(failure.message), error.stack);
              if (scenario === 'competing edit') assert.match(error.message, /Record rollback also failed/);
              else assert.equal(error.message, failure.message);
              t.diagnostic(error.message);
              return true;
            });
          }
        );
        const { attempts, events, run } = await history(id);
        assert.deepEqual(
          attempts.map(a => [a.attempt, a.status]),
          [[1, 'failed']]
        );
        assert.ok(attempts[0].errorMessage.includes(failure.message));
        assert.equal(events.length, 0);
        assert.equal(run.totalProcessed, 0);
        const current = await read(id);
        if (!prior) {
          assert.equal(current, null);
          const tombstone = await deleted.findOne({ redboxOid: committed.redboxOid });
          assert.equal(tombstone.lifecycleState, 'deleted');
          assert.equal(tombstone.revision, 2);
        } else if (winner) assert.deepEqual(current, winner);
        else {
          assert.equal(current.redboxOid, prior.redboxOid);
          assert.deepEqual(current.metadata, prior.metadata);
          assert.equal(current.revision, 2);
        }
      });
    }
    await t.test('event survives interruption before checkpoint and attempt two resumes at the suffix', async () => {
      const resume = () => submit('resume', item('prefix'), item('suffix'));
      let prefix;
      await intercept(
        repository.chunks,
        'reviseAttempt',
        async (forward, id, changes) => {
          if (changes.status || prefix) return forward();
          const held = await history('resume', 1);
          assert.equal(held.attempts[0].totalProcessed, 0);
          assert.equal(String(held.attempts[0]._id), id);
          prefix = await read('prefix');
          assert.equal(prefix.revision, 0);
          assert.deepEqual(
            held.events.map(e => e.oid),
            [prefix.redboxOid]
          );
          assert.equal(await read('suffix'), null);
          throw Error('interrupted before checkpoint');
        },
        () => assert.rejects(resume(), /interrupted before checkpoint/)
      );
      const failed = await history('resume');
      assert.equal(failed.attempts[0].status, 'failed');
      assert.equal(failed.events.length, 1);
      assert.equal(failed.run.totalProcessed, 0);
      await resume();
      const { run, events, attempts } = await history('resume');
      assert.deepEqual(
        attempts.map(a => [a.attempt, a.status]),
        [
          [1, 'failed'],
          [2, 'processed'],
        ]
      );
      assert.deepEqual(await read('prefix'), prefix);
      assert.equal((await read('suffix')).revision, 0);
      assert.deepEqual(
        events.map(e => [e.harvestId, e.chunkId, e.outcome]),
        [
          ['prefix', String(attempts[0]._id), 'created'],
          ['suffix', String(attempts[1]._id), 'created'],
        ]
      );
      assert.deepEqual(events[0], failed.events[0]);
      assert.equal(run.status, 'completed');
      assert.deepEqual(counts(run), [2, 2, 0, 0, 0, 0]);
      assert.deepEqual(counts(attempts[1]), counts(run));
    });
    await t.test('drain waits for admitted work, refuses new work and preserves reads', async () => {
      const entered = Promise.withResolvers(),
        release = Promise.withResolvers();
      await intercept(
        repository.chunks,
        'findAttempts',
        async forward => {
          entered.resolve();
          await release.promise;
          return forward();
        },
        async () => {
          const pending = submit('held', item('held'));
          let drained = false,
            draining;
          try {
            await Promise.race([entered.promise, pending.then(() => assert.fail('submission did not pause'))]);
            const held = await history('held', 1);
            draining = service.drain().then(() => {
              drained = true;
            });
            await assert.rejects(submit('blocked', item('blocked')), { statusCode: 503 });
            assert.equal((await service.getRun(local, String(held.run._id))).eventsTotal, 0);
            assert.equal(drained, false);
          } finally {
            release.resolve();
            await Promise.all([pending, draining]);
          }
          assert.equal(drained, true);
          const { run } = await history('held');
          assert.equal(run.created, 1);
          assert.equal((await service.getRun(local, String(run._id))).eventsTotal, 1);
          assert.equal(await read('blocked'), null);
        }
      );
    });
  } finally {
    try {
      await service?.drain();
      await records?.close();
    } finally {
      try {
        await runtime.cleanupPersistence(owner);
        assert.equal(Object.hasOwn(global, 'sails'), false);
        assert.equal(owner.config.beforeShutdown, undefined);
        assert.deepEqual(runtime.persistenceStatus(owner), {
          ready: false,
          cleanupPending: false,
          resources: [],
          operations: 0,
          prismaClients: 0,
          pools: 0,
        });
      } finally {
        await client.close();
      }
    }
  }
});
