const assert = require('node:assert/strict');
const { test } = require('node:test');
const { MongoClient, ObjectId } = require('mongodb');
const { of } = require('rxjs');
const { nothingLogger: log } = require('@researchdatabox/sails-ng-common');
// Initialize the compiled application exports before loading the service modules.
require('../../dist/application');
const runtime = require('../../dist/persistence/runtime');
const storage = require('../../dist/persistence/storage/runtime');
const { ensureStoragePersistenceIndexes } = require('../../dist/persistence/storage/preflight');
const { Records } = require('../../dist/records/Records').Services;
const { FigshareSourceIntents } = require('../../dist/records/FigshareSourceIntents');
const { record } = require('../../dist/config/record.config');
const { jsonld } = require('../../dist/config/jsonld.config');
const { RECORD_STORAGE_CONCURRENCY_CAPABILITY_VERSION } = require('../../dist/RecordStorageConcurrency');

const local = { id: String(new ObjectId()), name: 'local' };
const type = { name: 'plan', searchable: false, concurrentModification: { mode: 'strict' } };
const stage = {
  name: 'draft',
  starting: true,
  config: { form: 'edit', authorization: { editRoles: [], viewRoles: [] } },
};

function pipeline(storageService, repository, attachments, datastreamService) {
  const brand = id => [local].find(item => item.id === id);
  const intents = new FigshareSourceIntents({ log, config: () => ({ processing: { enabled: false } }) });
  return new Records({
    log,
    config: { record: structuredClone(record), jsonld },
    storageService,
    repository,
    branding: { getDefault: () => local, getBrandById: brand, getBrand: brand },
    recordTypes: { get: () => of(type) },
    workflows: {
      getFirst: () => of(stage),
      get: () => of(stage),
      getAllForRecordType: () => of([stage]),
      getAllForRecordTypeIncludingHidden: () => of([stage]),
    },
    forms: {
      getFormByName: (name, _active, brandId) =>
        of({
          name,
          branding: brandId,
          configuration: { name, componentDefinitions: [] },
          attachmentFields: ['attachments'],
        }),
      getForm: async () => ({
        name: 'edit',
        configuration: { attachmentFields: ['attachments'], componentDefinitions: [] },
      }),
    },
    validation: {
      resolve: async () => ({ status: 'unresolved', shouldBlock: false, mode: 'shadow', diagnostics: [] }),
    },
    searchService: { index: async () => true },
    attachments,
    datastreamService,
    translation: { t: key => key },
    evaluateContextVariables: () => ({}),
    emitSecurityEvent: async () => {},
    prepareSourceIntent: intents.prepareSourceIntent.bind(intents),
    wakeFigshareRecord: async () => {},
  });
}

const { mkdtemp, readFile, rm } = require('node:fs/promises');
const { join } = require('node:path');
const { randomUUID } = require('node:crypto');
const { Readable } = require('node:stream');
const { buffer } = require('node:stream/consumers');
const { Upload } = require('@tus/server');
const { createRecordSaveContext } = require('../../dist/RecordSaveResponse');
const { StorageManager } = require('../../dist/storage/StorageManager').Services;
const { StandardDatastream } = require('../../dist/storage/StandardDatastream').Services;
const { TusStorageManagerDataStore } = require('../../dist/storage/TusStorageManagerDataStore');
const { AttachmentMetadataService } = require('../../dist/services/AttachmentMetadataService').Services;
const actor = { id: String(new ObjectId()), username: 'operator' };
const context = { actorId: actor.id, brandId: local.id, username: actor.username };

async function fixture(driver, root, owner, db, adapter) {
  const disk = name => ({
    driver,
    config: driver === 'fs' ? { root: join(root, name) } : { bucketName: name, datastore: 'mongodb' },
  });
  const disks = new StorageManager({
    owner,
    log,
    config: {
      keyPrefix: 'files',
      defaultDisk: 'primary',
      primaryDisk: 'primary',
      stagingDisk: 'stage',
      disks: { primary: disk('primary'), stage: disk('stage') },
    },
  });
  await disks.initialize();
  const primary = disks.primaryDisk(),
    staging = disks.stagingDisk();
  assert.notEqual(primary, staging);
  const tus = new TusStorageManagerDataStore({ disk: staging, logger: log });
  const repository = storage.getStorageRepositories(owner);
  const attachments = new AttachmentMetadataService(repository.attachments);
  const streams = new StandardDatastream({ disks, forms: {}, log, attachments });
  const metadata = db.collection('attachmentmetadata');
  const read = redboxOid => db.collection('record').findOne({ redboxOid });
  const journal = (oid, mutationFileId) => metadata.findOne({ oid, mutationFileId, isJournal: true });
  const audits = (oid, fileId) =>
    db.collection('attachmentaccessaudit').find({ oid, fileId }).sort({ action: -1 }).toArray();
  const writes = [];
  let compete = false;
  // Snapshot the actual durable journal before dispatch. The competing edit uses
  // the guarded adapter directly so it cannot reconcile the in-flight journal.
  const observed = Object.create(adapter);
  for (const method of ['create', 'updateMeta']) {
    observed[method] = async (...args) => {
      const [brand, , , user, options] = args;
      const candidate = args[method === 'create' ? 1 : 2];
      const oid = candidate.redboxOid;
      const file = candidate.metadata.attachments.at(-1);
      const row = await journal(oid, file.fileId);
      const write = {
        oid,
        brand: brand.id,
        actor: user.id,
        username: user.username,
        meta: { ...candidate.metaMetadata },
        file: { ...file },
        row,
        expected: options?.precondition?.expectedRevision,
      };
      writes.push(write);
      if (compete) {
        compete = false;
        const current = await records.getMeta(oid);
        current.metadata.title = 'winning edit';
        write.winner = await adapter.updateMeta(
          local,
          oid,
          current,
          { username: 'competitor' },
          {
            ...options,
            requestId: randomUUID(),
          }
        );
      }
      write.result = await adapter[method](...args);
      write.durable = await read(oid);
      return write.result;
    };
  }
  const records = pipeline(observed, repository, attachments, streams);

  async function physical(name, key) {
    if (driver === 'fs') return readFile(join(root, name, key));
    const files = await db
      .collection(name + '.files')
      .find({ filename: key })
      .toArray();
    assert.equal(files.length, 1, key);
    const chunks = await db
      .collection(name + '.chunks')
      .find({ files_id: files[0]._id })
      .sort({ n: 1 })
      .toArray();
    return Buffer.concat(chunks.map(chunk => chunk.data.value()));
  }
  async function upload(oid, label, binding = oid, overrides = {}, incomplete = false) {
    const fileId = driver + '-' + label;
    const body = Buffer.from([0, 255, 128, 1, ...Buffer.from(fileId)]);
    const info = '.tus/' + fileId + '/info.json';
    // The native backend sees Flydrive's normalized key, without the leading dot.
    const source = incomplete ? 'tus/' + fileId + '/parts/00000000000000000000' : fileId;
    const tags = { redboxActor: actor.id, redboxBrand: local.id, redboxRecord: binding, ...overrides };
    await tus.create(new Upload({ id: fileId, size: body.length + Number(incomplete), offset: 0, metadata: tags }));
    assert.equal(await tus.write(Readable.from([body]), fileId, 0), body.length);
    const snapshot = await staging.get(info);
    async function intact() {
      assert.equal(await staging.get(info), snapshot);
      const upload = await tus.getUpload(fileId);
      assert.equal(upload.offset, body.length);
      assert.equal(upload.size, body.length + Number(incomplete));
      assert.deepEqual(upload.metadata, tags);
      assert.deepEqual(await physical('stage', source), body);
    }
    await intact();
    return {
      oid,
      fileId,
      body,
      intact,
      info,
      key: 'files/' + oid + '/' + fileId,
      entry: {
        fileId,
        attachmentId: randomUUID(),
        pending: true,
        uploadedBy: actor.username,
        location: '/records/' + binding + '/' + fileId,
      },
    };
  }

  async function save(item, previous, conflict = false) {
    const { oid, fileId, entry } = item;
    const tenant = { ...local },
      user = { ...actor };
    const current = previous && (await records.getMeta(oid));
    const fields = { title: 'submitted', attachments: [...(current?.metadata.attachments ?? []), entry] };
    const start = writes.length;
    compete = conflict;
    const saving = current
      ? records.updateMeta(
          tenant,
          oid,
          current,
          user,
          false,
          false,
          {},
          { mode: 'replace', metadata: fields },
          createRecordSaveContext({ concurrency: { expectedRevision: current.revision } })
        )
      : records.create(tenant, { redboxOid: oid, metadata: fields }, type, user, false, false);
    tenant.id = user.id = user.username = 'later';
    const result = await saving;
    await records.drain();
    const attempts = writes.slice(start);
    assert.ok(attempts.length, JSON.stringify(result));
    const first = attempts[0];
    assert.equal(first.row.mutationState, 'prepared');
    assert.ok(first.row.generation);
    assert.equal(first.expected, current?.revision);
    const row = await journal(oid, fileId);
    for (const write of attempts) {
      assert.deepEqual(
        [
          write.oid,
          write.brand,
          write.actor,
          write.username,
          write.meta.brandId,
          current ? write.meta.lastSavedBy : write.meta.createdBy,
        ],
        [oid, local.id, actor.id, actor.username, local.id, actor.username]
      );
      assert.equal(write.file.attachmentId, entry.attachmentId);
      assert.equal(write.file.fileId, fileId);
      assert.equal(write.row.generation, row.generation);
      assert.equal(write.durable.metaMetadata.brandId, local.id);
      assert.equal(write.durable.redboxOid, oid);
    }
    assert.deepEqual(
      [row.attachmentId, row.operation, row.stagingActorId, row.stagingBrandId],
      [entry.attachmentId, 'finalize', actor.id, local.id]
    );
    assert.equal(first.file.pending, true);
    assert.equal(result.wasPersisted(), !conflict, JSON.stringify(result));
    if (conflict) {
      assert.equal(attempts.length, 1);
      assert.equal(first.winner.committedRevision, previous.revision + 1);
      assert.equal(first.result.applicationState, 'not-applied');
      assert.equal(first.result.nonApplicationReason, 'stale-revision');
      assert.equal(row.mutationState, 'cancelled');
      assert.equal(row.lastSafeErrorCode, 'primary-not-applied');
      assert.equal(first.durable.metadata.title, 'winning edit');
      assert.deepEqual(first.durable.metadata.attachments, previous.metadata.attachments);
      assert.equal(first.durable.revision, previous.revision + 1);
      return;
    }
    const revision = previous ? previous.revision + 1 : 0;
    assert.equal(first.result.committedRevision, revision);
    assert.equal(first.durable.revision, revision);
    assert.equal(first.durable.metaMetadata[current ? 'lastSavedBy' : 'createdBy'], actor.username);
    assert.deepEqual(first.durable.metadata.attachments.at(-1), first.file);
    const completion = result.completion.attachments;
    assert.equal(completion.items.length, 1);
    assert.equal(completion.items[0].attachmentId, entry.attachmentId);
    assert.equal(completion.items[0].fileId, fileId);
    assert.equal(completion.items[0].status, completion.status);
    return { completion, attempts, row };
  }
  async function promoted(item, previous, expected = item.body) {
    const { oid, fileId, entry, key } = item;
    const { completion, attempts, row } = await save(item, previous);
    assert.equal(completion.status, 'completed', JSON.stringify(completion));
    assert.equal(row.mutationState, 'applied');
    assert.equal(row.attemptCount, 1);
    assert.equal(attempts.length, 2);
    const [first, last] = attempts;
    assert.equal(last.expected, first.durable.revision);
    assert.equal(last.row.mutationState, 'applied');
    assert.equal(last.file.pending, false);
    assert.equal(last.result.committedRevision, last.expected + 1);
    const saved = await read(oid);
    assert.equal(saved.revision, last.result.committedRevision);
    assert.deepEqual(saved._id, first.durable._id);
    assert.equal(saved.metaMetadata[previous ? 'lastSavedBy' : 'createdBy'], actor.username);
    assert.deepEqual(saved.metadata.attachments, [
      ...(previous?.metadata.attachments ?? []),
      { ...entry, pending: false, location: '/records/' + oid + '/' + fileId },
    ]);
    assert.deepEqual(await physical('primary', key), expected);
    const stored = await metadata.findOne({ storageKey: key });
    assert.deepEqual(
      [
        stored.oid,
        stored.fileId,
        stored.attachmentId,
        stored.generation,
        stored.mutationState,
        stored.contentLength,
        stored.uploadedBy,
      ],
      [oid, fileId, entry.attachmentId, row.generation, 'applied', expected.length, actor.username]
    );
    assert.deepEqual(await buffer((await streams.getDatastream(oid, fileId, context)).readstream), expected);
    const access = await audits(oid, fileId);
    assert.deepEqual(
      access.map(a => [a.action, a.accessedBy, a.storageKey]),
      [
        ['upload', actor.username, key],
        ['download', actor.username, key],
      ]
    );
    assert.ok(access[0].accessedAt <= access[1].accessedAt);
    if (expected === item.body) {
      assert.equal(await staging.exists(fileId), false);
      assert.equal(await staging.exists(item.info), true);
    } else await item.intact();
    return saved;
  }

  async function untouched(item) {
    await item.intact();
    assert.equal(await primary.exists(item.key), false);
    assert.equal(await metadata.findOne({ storageKey: item.key }), null);
    assert.deepEqual(await audits(item.oid, item.fileId), []);
  }

  async function qualify(t) {
    await t.test(
      driver + ' promotes pending and record-bound uploads with revision-bound reference writes',
      async () => {
        const oid = driver + '-plan';
        const initial = await upload(oid, 'initial', 'pending-oid');
        const created = await promoted(initial);
        const next = await upload(oid, 'next');
        const updated = await promoted(next, created);
        assert.equal(updated.revision, 3);
        assert.notEqual((await journal(oid, initial.fileId)).generation, (await journal(oid, next.fileId)).generation);
        assert.deepEqual(await physical('primary', initial.key), initial.body);
      }
    );
    for (const [label, tags] of [
      ['actor', { redboxActor: 'another' }],
      ['brand', { redboxBrand: 'foreign' }],
      ['record', { redboxRecord: 'another-plan' }],
      ['incomplete', {}],
    ]) {
      await t.test(driver + ' saves the pending reference but rejects ' + label + ' staging', async () => {
        const oid = driver + '-reject-' + label;
        const item = await upload(oid, label, oid, tags, label === 'incomplete');
        const { completion, row, attempts } = await save(item);
        assert.equal(attempts.length, 1);
        assert.equal(completion.status, 'unknown');
        assert.equal(completion.items[0].code, 'attachment-operation-unknown');
        assert.equal(row.mutationState, 'unknown');
        assert.equal(row.lastSafeErrorCode, 'attachment-operation-unknown');
        await untouched(item);
      });
    }
    await t.test(driver + ' repairs metadata without replacing confirmed primary bytes', async () => {
      const item = await upload(driver + '-repair', 'repair', 'pending-oid', { redboxActor: 'other' });
      const original = Buffer.from([255, 0, 9, 4]);
      await primary.put(item.key, original, { contentLength: original.length });
      assert.deepEqual(await physical('primary', item.key), original);
      await promoted(item, undefined, original);
    });
    await t.test(driver + ' cancels stale writes and only cleans expired, owned staging', async () => {
      const oid = driver + '-race';
      const anchor = await upload(oid, 'anchor', 'pending-oid');
      let current = await promoted(anchor);
      const eligible = await upload(oid, 'eligible');
      const protectedItem = await upload(oid, 'protected', oid, { redboxActor: 'another' });
      const unrelated = await upload(oid, 'unrelated');
      for (const item of [eligible, protectedItem]) {
        await save(item, current, true);
        await untouched(item);
        current = await read(oid);
      }
      assert.deepEqual(await records.cleanupAbandonedAttachmentStaging(new Date()), {
        claimed: 0,
        removed: 0,
        failed: 0,
        retained: 0,
      });
      await eligible.intact();
      const future = new Date(Date.now() + record.attachments.stagingExpiryMs + 60000);
      assert.deepEqual(await records.cleanupAbandonedAttachmentStaging(future), {
        claimed: 2,
        removed: 1,
        failed: 1,
        retained: 0,
      });
      assert.equal(await streams.stagingDatastreamExists(eligible.fileId), false);
      assert.equal((await journal(oid, eligible.fileId)).mutationState, 'cleaned');
      const coordinator = mutationFileId =>
        metadata.findOne({ mutationFileId, storageKey: /^journal\/staging-coordinator\// });
      assert.equal((await coordinator(eligible.fileId)).mutationState, 'staging-available');
      assert.equal((await journal(oid, protectedItem.fileId)).mutationState, 'cleanup-removing');
      assert.equal((await coordinator(protectedItem.fileId)).mutationState, 'staging-cleanup');
      await untouched(protectedItem);
      await unrelated.intact();
      assert.deepEqual(await physical('primary', anchor.key), anchor.body);
      assert.deepEqual(await read(oid), current);
    });
  }
  return { records, qualify };
}

test('owned Records attachment storage on private Mongo', { timeout: 30000 }, async t => {
  const url = process.env.RB_RECORD_ATTACHMENTS_MONGO_URL;
  assert.match(url, /^mongodb:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/rb_record_attachments$/);
  assert.equal(new URL(url).href, url);
  assert.equal(url, process.env.HARVEST_MONGO_TEST_URL + '/rb_record_attachments');
  const client = new MongoClient(url);
  const db = client.db();
  assert.equal(db.databaseName, 'rb_record_attachments');
  const ready = [];
  const owner = {
    config: { datastores: { mongodb: { url }, redboxStorage: { url } } },
    log,
    emit: name => ready.push(name),
  };
  assert.equal(Object.hasOwn(global, 'sails'), false);
  assert.equal(Object.hasOwn(global, '_'), false);
  const root = await mkdtemp(join(process.env.T, 'attachment-'));
  try {
    await client.connect();
    assert.deepEqual(await db.listCollections().toArray(), []);
    // Only the legacy storage hook needs these host globals.
    global.sails = { log };
    global._ = require('lodash');
    const { createPrismaStorage } = require('../../../sails-hook-redbox-storage-mongo/dist/persistence/PrismaStorage');
    const {
      ensurePrismaStagedStorageIndexes,
    } = require('../../../sails-hook-redbox-storage-mongo/dist/persistence/preflight');
    runtime.initializeOwnedPersistence(owner);
    for (const ensure of [ensurePrismaStagedStorageIndexes, ensureStoragePersistenceIndexes]) {
      const reports = await ensure(owner);
      assert.ok(reports.length && reports.every(r => r.index === 'ready'));
    }
    await storage.initializeOwnedStoragePersistence(owner);
    const adapter = await createPrismaStorage(owner);
    assert.deepEqual(ready, ['hook:redbox:storage:ready', 'hook:redbox:datastream:ready']);
    assert.equal(adapter.getCapabilities().recordConcurrency, RECORD_STORAGE_CONCURRENCY_CAPABILITY_VERSION);
    for (const driver of ['fs', 'gridfs']) {
      const { records, qualify } = await fixture(driver, root, owner, db, adapter);
      try {
        await qualify(t);
      } finally {
        await records.close();
      }
    }
  } finally {
    try {
      await runtime.cleanupPersistence(owner);
      assert.deepEqual(runtime.persistenceStatus(owner), {
        ready: false,
        cleanupPending: false,
        resources: [],
        operations: 0,
        prismaClients: 0,
        pools: 0,
      });
    } finally {
      delete global.sails;
      delete global._;
      try {
        await client.close();
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }
  }
});
