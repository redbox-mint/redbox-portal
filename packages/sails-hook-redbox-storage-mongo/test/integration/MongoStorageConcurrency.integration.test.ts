const { expect } = require('chai');

import { randomUUID } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { runRecordRevisionBackfill } from '../../src/persistence/recordRevisionBackfill';
import { prismaRecordRevisionBatches, prismaDatabase, cleanupPersistence } from '@researchdatabox/redbox-core';
import { prismaStorage } from '../helpers/prismaStorage';

const mongoUrl = process.env.MONGO_CONCURRENCY_TEST_URL;
const describeMongo = mongoUrl ? describe : describe.skip;

describeMongo('MongoStorageService shared Mongo integration', function () {
  this.timeout(30_000);

  let client: MongoClient;
  let databaseName: string;
  let firstService: any;
  let secondService: any;
  let records: any;
  let tombstones: any;
  let identities: any;

  before(async function () {
    client = new MongoClient(mongoUrl!, { serverSelectionTimeoutMS: 5_000 });
    await client.connect();
    databaseName = `redbox_concurrency_test_${process.pid}_${Date.now()}`;
    const db = client.db(databaseName);
    records = db.collection('record');
    tombstones = db.collection('deletedrecord');
    identities = db.collection('recordidentity');
    await records.createIndex({ redboxOid: 1 }, { unique: true });
    await tombstones.createIndex({ redboxOid: 1 }, { unique: true });
    await identities.createIndex({ redboxOid: 1 }, { unique: true });

    firstService = await prismaStorage(client, databaseName);
    secondService = await prismaStorage(client, databaseName);
  });

  after(async function () {
    await firstService?.testClose?.();
    await secondService?.testClose?.();
    if (client) {
      // This database is uniquely named and created only by this test run.
      try {
        if (databaseName) await client.db(databaseName).dropDatabase();
      } finally {
        await client.close();
      }
    }
  });

  it('deduplicates concurrent direct and recovery writes by physical audit identity', async () => {
    const event = {
      auditId: '0123456789abcdef01234567', redboxOid: 'audit-1', action: 'updated',
      occurredAt: '2026-12-01T00:00:00.000Z', record: { metadata: { title: 'Original' } },
    };
    const outcomes = await Promise.all([firstService, secondService].map(service => service.createRecordAudit(event)));
    for (const response of outcomes) {
      expect(response.success).to.equal(true);
      expect(response.oid).to.equal(event.auditId);
    }
    const rows = await client.db(databaseName).collection('recordaudit').find({redboxOid: event.redboxOid}).toArray();
    expect(rows).to.have.length(1);
    expect(rows[0]._id.toHexString()).to.equal(event.auditId);
    const undated = { ...event, auditId: '1123456789abcdef01234567', occurredAt: undefined };
    for (const service of [firstService, secondService]) {
      expect(await service.createRecordAudit(undated)).to.include({ success: true, oid: undated.auditId });
    }
    for (const mismatch of [{action: 'created'}, {redboxOid: 'other'}, {occurredAt: '2026-12-02T00:00:00.000Z'}, {auditId: 'invalid'}]) {
      expect(await secondService.createRecordAudit({...event, ...mismatch})).to.include({ success: false, retryable: false });
    }
  });

  it('reads scoped legacy metadata dates and returns atomic images without rewriting untouched BSON', async () => {
    const brand = { id: 'date-owner', roles: [] };
    const when = new Date('2026-01-01T00:00:00.123Z');
    const metadata = { when, nested: [{ when }, null, '2025-03-04'] };
    const expected = { when: when.toISOString(), nested: [{ when: when.toISOString() }, null, '2025-03-04'] };
    const row = (redboxOid: string, brandId: string, username: string) => ({
      redboxOid, revision: 3, metadata,
      metaMetadata: { brandId, type: 'activity' },
      authorization: { view: [username] },
    });
    const rows = [row('legacy', brand.id, 'actor'), row('denied', brand.id, 'other'), row('outside', 'other', 'actor')];
    await records.insertMany(rows);
    try {
      expect((await firstService.getMeta('legacy')).metadata).to.deep.equal(expected);
      const page = await firstService.getRecords(
        undefined, 'activity', 0, 10, 'actor', [], brand, undefined, undefined, undefined,
        undefined, undefined, undefined, undefined, { authorization: 'record-view' }
      );
      expect(page.totalItems).to.equal(1);
      expect(page.items.map((item: any) => item.redboxOid)).to.deep.equal(['legacy']);
      expect(page.items[0].metadata).to.deep.equal(expected);
      const options = { precondition: { expectedRevision: 3, requireRevision: true } };
      const update = () => firstService.updateMeta(brand, 'legacy', { workflow: { stage: 'review' } }, undefined, options);
      const committed = await update();
      expect(committed.success).to.equal(true);
      expect(committed.committedRecord.metadata).to.deep.equal(expected);
      expect((await update()).applicationState).to.equal('not-applied');
      const stored = await records.findOne({ redboxOid: 'legacy' });
      expect(stored.revision).to.equal(4);
      expect(stored.metadata).to.deep.equal(metadata);
      const removed = await firstService.removeActiveRecord(brand, 'legacy', {
        precondition: { expectedRevision: 4, requireRevision: true },
      });
      expect(removed.success).to.equal(true);
      expect(removed.removedRecord.metadata).to.deep.equal(expected);
      expect(removed.removedRecord.revision).to.equal(4);
      expect(await records.findOne({ redboxOid: 'legacy' })).to.equal(null);
    } finally {
      await records.deleteMany({ redboxOid: { $in: rows.map(row => row.redboxOid) } });
    }
  });

  function activeRecord(oid: string) {
    return {
      redboxOid: oid,
      revision: 0,
      metaMetadata: { brandId: 'brand-1', type: 'rdmp' },
      metadata: { title: 'baseline' },
      workflow: { stage: 'draft' },
      authorization: {},
    };
  }

  function lifecycleOperation(
    kind: 'delete' | 'restore' | 'purge',
    sourceRevision: number,
    targetRevision: number,
    operationId = randomUUID()
  ) {
    return {
      operationId,
      kind,
      requestId: randomUUID(),
      sourceRevision,
      targetRevision,
      startedAt: '2026-08-24T00:00:00.000Z',
      updatedAt: '2026-08-24T00:00:00.000Z',
      attempts: 1,
      resolution: 'direct',
    };
  }

  it('recovers a saved rendition intent across adapter instances and acknowledges only that revision', async function () {
    const writer = firstService;
    const restarted = secondService;
    const oid = `rendition-${randomUUID()}`;
    const initial = activeRecord(oid);
    const token = randomUUID();
    const intent = { token, modes: ['onCreate'], actor: { username: 'researcher' } };
    const create = await writer.create({ id: 'brand-1' }, initial, { name: 'rdmp' }, {}, {
      savedRevisionHookIntent: intent,
    });
    expect(create.success).to.equal(true);

    expect(await restarted.pendingSavedRevisionHooks(50, '')).to.deep.equal([]);
    expect(await writer.markSavedRevisionHooksReady(oid, token, 0)).to.equal(true);
    const [created] = (await restarted.pendingSavedRevisionHooks(50, '')).filter((row: any) => row.oid === oid);
    expect(created).to.include({ oid, brandId: 'brand-1', revision: 0 });
    expect(created.intent.token).to.equal(token);

    const next = await restarted.updateMeta({ id: 'brand-1' }, oid, initial, {}, {
      precondition: { expectedRevision: 0, requireRevision: true }, savedRevisionHookIntent: intent,
    });
    expect(next.success).to.equal(true);
    await writer.acknowledgeSavedRevisionHooks(created);
    expect(await writer.pendingSavedRevisionHooks(50, '')).to.deep.equal([]);
    expect(await writer.markSavedRevisionHooksReady(oid, token, 0)).to.equal(false);

    // The last chained save write survives a crash and becomes recoverable
    // when the initialising grace period expires.
    await records.updateOne({ redboxOid: oid }, { $set: { 'savedRevisionHookIntent.dispatchAfter': Date.now() - 1 } });
    const [updated] = (await writer.pendingSavedRevisionHooks(50, '')).filter((row: any) => row.oid === oid);
    expect(updated).to.include({ oid, brandId: 'brand-1', revision: 1 });

    await restarted.acknowledgeSavedRevisionHooks(updated);
    expect(await records.findOne({ redboxOid: oid })).not.to.have.property('savedRevisionHookIntent');
    await records.deleteOne({ redboxOid: oid });
  });

  it('never stores root runtime enrichment through native create, update or batch', async function () {
    const runtimeService = firstService;
    const oid = `runtime-${randomUUID()}`;
    const candidate = {
      ...activeRecord(oid),
      metadata: { relatedMetadata: { local: false }, title: 'Local' },
      relatedMetadata: { activities: { status: 'empty', records: [], issues: [] } },
      savedRevisionHookIntent: { token: 'incoming-value' },
      integration: { doi: 'retained' },
    };
    expect((await runtimeService.create({ id: 'brand-1' }, candidate, { name: 'rdmp' })).success).to.equal(true);
    let stored = await records.findOne({ redboxOid: oid });
    expect(stored).not.to.have.property('relatedMetadata');
    expect(stored).not.to.have.property('savedRevisionHookIntent');
    expect(stored.metadata).to.deep.equal(candidate.metadata);
    expect(stored.integration).to.deep.equal(candidate.integration);
    const updated = { ...candidate, metadata: { ...candidate.metadata, title: 'Local edit' } };
    expect((await runtimeService.updateMeta({ id: 'brand-1' }, oid, updated)).success).to.equal(true);
    stored = await records.findOne({ redboxOid: oid });
    expect(stored).not.to.have.property('relatedMetadata');
    expect(stored).not.to.have.property('savedRevisionHookIntent');
    expect(stored.metadata).to.deep.equal(updated.metadata);
    expect(stored.integration).to.deep.equal(candidate.integration);
    const batch = { ...candidate, redboxOid: `batch-${randomUUID()}` };
    expect((await runtimeService.createBatch('rdmp', [batch], 'metadata.title')).success).to.equal(true);
    stored = await records.findOne({ redboxOid: batch.redboxOid });
    expect(stored).not.to.have.property('relatedMetadata');
    expect(stored).not.to.have.property('savedRevisionHookIntent');
    expect(stored.metadata).to.deep.equal(candidate.metadata);
    expect(stored.integration).to.deep.equal(candidate.integration);
    expect(candidate).to.have.property('relatedMetadata');
  });

  it('has one winner across two service instances sharing one Mongo datastore', async function () {
    const oid = `cas-${randomUUID()}`;
    await records.insertOne(activeRecord(oid));
    const options = { precondition: { expectedRevision: 0, requireRevision: true } };

    const results = await Promise.all([
      firstService.updateMeta(
        { id: 'brand-1' },
        oid,
        { metaMetadata: { brandId: 'brand-1', type: 'rdmp' }, metadata: { title: 'first' } },
        undefined,
        options
      ),
      secondService.updateMeta(
        { id: 'brand-1' },
        oid,
        { metaMetadata: { brandId: 'brand-1', type: 'rdmp' }, metadata: { title: 'second' } },
        undefined,
        options
      ),
    ]);

    expect(results.filter(result => result.applicationState === 'applied')).to.have.length(1);
    expect(results.filter(result => result.nonApplicationReason === 'stale-revision')).to.have.length(1);
    const stored = await records.findOne({ redboxOid: oid });
    expect(stored.revision).to.equal(1);
  });

  it('gives one durable incarnation to simultaneous explicit-OID creates', async function () {
    const oid = `explicit-${randomUUID()}`;
    const candidate = {
      redboxOid: oid,
      revision: 99,
      metaMetadata: { brandId: 'brand-1', type: 'rdmp' },
      metadata: { title: 'created' },
      workflow: { stage: 'draft' },
      authorization: {},
    };

    const results = await Promise.all([
      firstService.create({ id: 'brand-1' }, { ...candidate }, { name: 'rdmp' }),
      secondService.create({ id: 'brand-1' }, { ...candidate }, { name: 'rdmp' }),
    ]);

    expect(results.filter(result => result.applicationState === 'applied')).to.have.length(1);
    expect(results.filter(result => result.nonApplicationReason === 'lifecycle-conflict')).to.have.length(1);
    expect(await records.countDocuments({ redboxOid: oid })).to.equal(1);
    expect(await identities.countDocuments({ redboxOid: oid })).to.equal(1);
    const active = await records.findOne({ redboxOid: oid });
    const owner = await identities.findOne({ redboxOid: oid });
    expect(active).to.include({ revision: 0, incarnationId: owner.incarnationId });
  });

  it('serializes explicit creation against a deleted incarnation and keeps ownership after purge', async function () {
    const oid = `deleted-create-${randomUUID()}`;
    const operation = lifecycleOperation('purge', 5, 6);
    await tombstones.insertOne({
      redboxOid: oid,
      revision: 6,
      brandId: 'brand-1',
      lifecycleState: 'purge-pending',
      lifecycleOperation: operation,
      deletedRecordMetadata: {
        ...activeRecord(oid),
        revision: undefined,
      },
    });
    const createCandidate = {
      ...activeRecord(oid),
      revision: 91,
      metadata: { title: 'must not recreate' },
    };

    const [createResult, purgeResult] = await Promise.all([
      firstService.create({ id: 'brand-1' }, createCandidate, { name: 'rdmp' }),
      secondService.removeTombstone({ id: 'brand-1' }, oid, {
        precondition: { expectedRevision: 6, requireRevision: true },
        lifecycle: { expectedState: 'purge-pending', operationId: operation.operationId },
      }),
    ]);

    expect(createResult).to.include({
      applicationState: 'not-applied',
      nonApplicationReason: 'lifecycle-conflict',
    });
    expect(purgeResult.applicationState).to.equal('applied');
    expect(await tombstones.findOne({ redboxOid: oid })).to.equal(null);
    expect(await identities.countDocuments({ redboxOid: oid })).to.equal(1);

    const recreate = await firstService.create({ id: 'brand-1' }, createCandidate, { name: 'rdmp' });
    expect(recreate).to.include({ applicationState: 'not-applied', nonApplicationReason: 'lifecycle-conflict' });
    expect(await records.findOne({ redboxOid: oid })).to.equal(null);
  });

  it('has one winner for an active update/removal race', async function () {
    const oid = `remove-${randomUUID()}`;
    await records.insertOne(activeRecord(oid));
    const options = { precondition: { expectedRevision: 0, requireRevision: true } };

    const results = await Promise.all([
      firstService.removeActiveRecord({ id: 'brand-1' }, oid, options),
      secondService.updateMeta(
        { id: 'brand-1' },
        oid,
        { metaMetadata: { brandId: 'brand-1', type: 'rdmp' }, metadata: { title: 'racing update' } },
        undefined,
        options
      ),
    ]);

    expect(results.filter(result => result.applicationState === 'applied')).to.have.length(1);
    expect(results.filter(result => result.applicationState === 'not-applied')).to.have.length(1);
    const stored = await records.findOne({ redboxOid: oid });
    if (stored) expect(stored.revision).to.equal(1);
  });

  it('atomically gives one winner to a legacy record with no revision', async function () {
    const oid = `legacy-${randomUUID()}`;
    const legacy = activeRecord(oid);
    delete legacy.revision;
    await records.insertOne(legacy);
    const options = { precondition: { expectedRevision: 0, requireRevision: true } };

    const results = await Promise.all([
      firstService.updateMeta({ id: 'brand-1' }, oid, { metadata: { title: 'first' } }, undefined, options),
      secondService.updateMeta({ id: 'brand-1' }, oid, { metadata: { title: 'second' } }, undefined, options),
    ]);

    expect(results.filter(result => result.applicationState === 'applied')).to.have.length(1);
    expect(results.filter(result => result.nonApplicationReason === 'stale-revision')).to.have.length(1);
    expect((await records.findOne({ redboxOid: oid })).revision).to.equal(1);
  });

  it('conditionally advances and removes a tombstone in the real dialect', async function () {
    const oid = `tombstone-${randomUUID()}`;
    const purgeOperation = lifecycleOperation('purge', 5, 6);
    await tombstones.insertOne({
      redboxOid: oid,
      revision: 5,
      brandId: 'brand-1',
      lifecycleState: 'deleted',
      deletedRecordMetadata: {
        redboxOid: oid,
        metaMetadata: { brandId: 'brand-1' },
        metadata: {},
      },
    });

    const purge = lifecycleOperation('purge', 5, 6);
    const claimed = await firstService.updateTombstone(
      { id: 'brand-1' },
      oid,
      { lifecycleState: 'purge-pending', lifecycleOperation: purgeOperation },
      { precondition: { expectedRevision: 5, requireRevision: true }, lifecycle: { expectedState: 'deleted' } }
    );
    const stale = await secondService.updateTombstone(
      { id: 'brand-1' },
      oid,
      { lifecycleState: 'restore-pending', lifecycleOperation: lifecycleOperation('restore', 5, 6) },
      { precondition: { expectedRevision: 5, requireRevision: true }, lifecycle: { expectedState: 'deleted' } }
    );
    const removed = await firstService.removeTombstone({ id: 'brand-1' }, oid, {
      precondition: { expectedRevision: 6, requireRevision: true },
      lifecycle: { expectedState: 'purge-pending', operationId: purgeOperation.operationId },
    });

    expect(claimed).to.include({ applicationState: 'applied', committedRevision: 6 });
    expect(stale).to.include({ applicationState: 'not-applied', nonApplicationReason: 'stale-revision' });
    expect(removed).to.include({ applicationState: 'applied', committedRevision: 6 });
    expect(await tombstones.findOne({ redboxOid: oid })).to.equal(null);
  });

  it('gives one durable owner to two competing lifecycle intents', async function () {
    const oid = `intent-${randomUUID()}`;
    await records.insertOne(activeRecord(oid));
    const firstOperation = lifecycleOperation('delete', 0, 1);
    const secondOperation = lifecycleOperation('delete', 0, 1);
    const tombstone = (operation: ReturnType<typeof lifecycleOperation>) => ({
      redboxOid: oid,
      revision: 1,
      brandId: 'brand-1',
      lifecycleState: 'delete-pending',
      lifecycleOperation: operation,
      deletedRecordMetadata: activeRecord(oid),
      dateDeleted: '2026-08-24T00:00:00.000Z',
    });

    const results = await Promise.all([
      firstService.createTombstone({ id: 'brand-1' }, oid, tombstone(firstOperation), {
        precondition: { expectedRevision: 0, requireRevision: true },
        lifecycle: { expectedState: 'delete-pending', operationId: firstOperation.operationId },
      }),
      secondService.createTombstone({ id: 'brand-1' }, oid, tombstone(secondOperation), {
        precondition: { expectedRevision: 0, requireRevision: true },
        lifecycle: { expectedState: 'delete-pending', operationId: secondOperation.operationId },
      }),
    ]);

    expect(results.filter(result => result.applicationState === 'applied')).to.have.length(1);
    expect(results.filter(result => result.nonApplicationReason === 'lifecycle-conflict')).to.have.length(1);
    const stored = await tombstones.findOne({ redboxOid: oid });
    expect(stored.revision).to.equal(1);
    expect([firstOperation.operationId, secondOperation.operationId]).to.include(stored.lifecycleOperation.operationId);
  });

  it('recovers dated tombstones without converting ACL values or rewriting the stored snapshot', async () => {
    const oid = `legacy-restore-${randomUUID()}`;
    const brand = { id: 'brand-1' };
    const operation = lifecycleOperation('restore', 5, 6);
    const when = new Date('2025-03-01T05:06:07Z');
    const deletedRecordMetadata = {
      ...activeRecord(oid),
      metadata: { children: [{ when }, null] },
      authorization: { view: ['actor'] },
      notification: null,
    };
    await tombstones.insertOne({
      redboxOid: oid, revision: 6, brandId: brand.id, lifecycleState: 'restore-pending',
      lifecycleOperation: operation, deletedRecordMetadata,
    });
    const filter = { redboxOid: oid };
    try {
      const snapshot = await firstService.getTombstone(brand, oid);
      expect(snapshot.deletedRecordMetadata.metadata.children).to.deep.equal([{ when: when.toISOString() }, null]);
      expect(snapshot.deletedRecordMetadata.notification).to.equal(null);
      expect(snapshot.deletedRecordMetadata).not.to.have.property('previousWorkflow');
      expect(await firstService.getTombstone({ id: 'other' }, oid)).to.equal(null);
      const pending = await firstService.getLifecycleTombstones(['restore-pending']);
      expect(pending.find((row: any) => row.redboxOid === oid)).to.deep.equal(snapshot);
      expect((await tombstones.findOne(filter)).deletedRecordMetadata).to.deep.equal(deletedRecordMetadata);
      const result = await firstService.createActiveRecordFromTombstone(brand, oid, snapshot.deletedRecordMetadata, {
        precondition: { expectedRevision: 6, requireRevision: true },
        lifecycle: { expectedState: 'restore-pending', operationId: operation.operationId },
      });
      expect(result).to.include({ applicationState: 'applied', committedRevision: 7 });
      expect((await records.findOne(filter)).metadata).to.deep.equal(snapshot.deletedRecordMetadata.metadata);
      await tombstones.updateOne(filter, { $set: { 'deletedRecordMetadata.authorization.view': [when] } });
      await require('node:assert/strict').rejects(firstService.getTombstone(brand, oid), { code: 'storage-codec' });
    } finally {
      await tombstones.deleteOne(filter);
      await records.deleteOne(filter);
    }
  });

  it('serializes restore/purge claims and idempotently delivers a claimed restore', async function () {
    const oid = `restore-${randomUUID()}`;
    const restoreOperation = lifecycleOperation('restore', 5, 6);
    const purgeOperation = lifecycleOperation('purge', 5, 6);
    await tombstones.insertOne({
      redboxOid: oid,
      revision: 5,
      brandId: 'brand-1',
      lifecycleState: 'deleted',
      deletedRecordMetadata: activeRecord(oid),
    });

    const claims = await Promise.all([
      firstService.updateTombstone(
        { id: 'brand-1' },
        oid,
        { lifecycleState: 'restore-pending', lifecycleOperation: restoreOperation },
        {
          precondition: { expectedRevision: 5, requireRevision: true },
          lifecycle: { expectedState: 'deleted' },
        }
      ),
      secondService.updateTombstone(
        { id: 'brand-1' },
        oid,
        { lifecycleState: 'purge-pending', lifecycleOperation: purgeOperation },
        {
          precondition: { expectedRevision: 5, requireRevision: true },
          lifecycle: { expectedState: 'deleted' },
        }
      ),
    ]);
    expect(claims.filter(result => result.applicationState === 'applied')).to.have.length(1);
    expect(claims.filter(result => result.applicationState === 'not-applied')).to.have.length(1);

    const claimed = await tombstones.findOne({ redboxOid: oid });
    if (claimed.lifecycleState !== 'restore-pending') {
      await tombstones.updateOne(
        { redboxOid: oid },
        { $set: { lifecycleState: 'restore-pending', lifecycleOperation: restoreOperation } }
      );
    }
    const options = {
      precondition: { expectedRevision: 6, requireRevision: true },
      lifecycle: { expectedState: 'restore-pending', operationId: restoreOperation.operationId },
    };
    const candidate = activeRecord(oid);
    const deliveries = await Promise.all([
      firstService.createActiveRecordFromTombstone({ id: 'brand-1' }, oid, candidate, options),
      secondService.createActiveRecordFromTombstone({ id: 'brand-1' }, oid, candidate, options),
    ]);

    expect(deliveries.every(result => result.applicationState === 'applied')).to.equal(true);
    expect(deliveries.every(result => result.committedRevision === 7)).to.equal(true);
    expect(await records.countDocuments({ redboxOid: oid })).to.equal(1);
    expect(await records.findOne({ redboxOid: oid })).to.include({
      revision: 7,
      lifecycleOperationId: restoreOperation.operationId,
    });
  });

  it('runs the revision backfill idempotently against the real Mongo API', async function () {
    const activeOid = `migration-active-${randomUUID()}`;
    const tombstoneOid = `migration-tombstone-${randomUUID()}`;
    const active = activeRecord(activeOid);
    delete active.revision;
    await records.insertOne(active);
    await tombstones.insertOne({ redboxOid: tombstoneOid, deletedRecordMetadata: { redboxOid: tombstoneOid } });
    const logger = { info: () => undefined, error: () => undefined };

    const first = await runRecordRevisionBackfill(prismaRecordRevisionBatches(await prismaDatabase(firstService.testApp, 'redboxStorage')), logger, {
      batchSize: 1,
    });
    const repeated = await runRecordRevisionBackfill(prismaRecordRevisionBatches(await prismaDatabase(firstService.testApp, 'redboxStorage')), logger);

    expect(first.activeUpdated).to.equal(1);
    expect(first.tombstonesUpdated).to.equal(1);
    expect(repeated).to.include({ activeUpdated: 0, tombstonesUpdated: 0, batches: 0 });
    expect((await records.findOne({ redboxOid: activeOid })).revision).to.equal(0);
    expect(await tombstones.findOne({ redboxOid: tombstoneOid })).to.include({
      revision: 0,
      lifecycleState: 'deleted',
    });
  });
});
