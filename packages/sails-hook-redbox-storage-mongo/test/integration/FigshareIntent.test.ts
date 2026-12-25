import { storagePorts } from '../helpers/storagePorts';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { figshareStorage } from '../helpers/figshareStorage';
import { PrismaStorage } from '../../src/persistence/PrismaStorage';
import { mongoDatabase } from '@researchdatabox/redbox-core';
import { Decimal128, Double, Int32, Long, MongoClient, type CommandStartedEvent } from 'mongodb';
import { RecordWriteConflict, type RecordWriteOptions } from '@researchdatabox/redbox-core';

if (process.env.CI === 'true' && !process.env.MONGO_TEST_URL) {
  throw new Error('CI requires MONGO_TEST_URL; atomic Figshare intent tests must not be skipped');
}
const describeMongo = process.env.MONGO_TEST_URL ? describe : describe.skip;
describeMongo('Atomic Figshare source intent and guarded record writes', function () {
  this.timeout(20000);
  let client: MongoClient;
  let fixture: Awaited<ReturnType<typeof figshareStorage>>;
  let service: PrismaStorage;
  const database = `figshare_storage_${randomUUID().replaceAll('-', '')}`;
  const brand = { id: 'brand', name: 'brand', css: '', roles: [] };
  const request = (saveToken: string, kind: 'sync' | 'cleanup' = 'sync'): RecordWriteOptions => ({
    figshareIntent: {
      saveToken,
      readiness: 'ready',
      requestedBy: 'researcher',
      intents: [{ kind, policyId: kind, condition: '' }],
    },
  });
  before(async () => {
    client = await MongoClient.connect(process.env.MONGO_TEST_URL!);
    fixture = await figshareStorage(database);
    service = fixture.service;
  });
  beforeEach(async () => {
    await client.db(database).collection('record').deleteMany({});
    await service.recordCol.insertOne({
      redboxOid: 'record',
      recordVersion: 0,
      metadata: { title: 'original', figshare_article_id: '51' },
      metaMetadata: { brandId: 'brand' },
      workflow: { stage: 'queued' },
    });
  });
  after(async () => {
    await fixture?.close();
    await client.db(database).dropDatabase();
    await client.close();
  });
  it('checks scoped legacy references with a single bounded projection and no record bodies', async () => {
    const path = 'metadata.figshare_article_id';
    const scopes = [
      { path, brandId: brand.id },
      { path: 'metadata.other', brandId: 'foreign' },
    ];
    await client
      .db(database)
      .collection('record')
      .insertMany(
        Array.from({ length: 275 }, (_, i) => ({
          redboxOid: 'hidden-' + i,
          metaMetadata: { brandId: 'foreign' },
          metadata: { figshare_article_id: '51', other: 50 },
          authorization: { edit: [], view: [] },
        }))
      );
    const reads: CommandStartedEvent[] = [];
    const capture = (event: CommandStartedEvent) => {
      if (event.commandName === 'find') reads.push(event);
    };
    const owner = (await mongoDatabase(fixture.app, 'redboxStorage')).client;
    owner.on('commandStarted', capture);
    try {
      assert.equal(await service.hasFigshareArticleReference('50', 'record', scopes), true);
      assert.equal(await service.hasFigshareArticleReference('51', 'record', scopes), false);
      assert.equal(await service.hasFigshareArticleReference('51', 'another', scopes), true);
      assert.equal(
        await service.hasFigshareArticleReference('51', 'record', [{ path, excludeBrandIds: ['brand'] }]),
        true
      );
      await assert.rejects(
        service.hasFigshareArticleReference('51', 'record', [{ path: '$where', brandId: brand.id }])
      );
      assert.equal(reads.length, 4);
      for (const { command } of reads) {
        assert.deepEqual(command.projection, { _id: 1 });
        assert.equal(command.limit, 1);
        assert.equal(command.maxTimeMS, 5000);
      }
    } finally {
      owner.off('commandStarted', capture);
    }
  });
  it('matches exact legacy BSON integers and fails closed on ambiguous article IDs', async () => {
    const path = 'metadata.figshare_article_id';
    const scopes = [{ path, brandId: brand.id }];
    for (const [id, stored, conflict] of [
      ['55', '55', true],
      ['55', '055', true],
      ['55', new Int32(55), true],
      ['55', new Double(55), true],
      ['55', new Double(55.1), true],
      ['55', new Double(2 ** 53), true],
      ['55', '55\n', true],
      ['9007199254740991', Long.fromString('9007199254740991'), true],
      ['9007199254740991', Long.fromString('9007199254740990'), false],
      ['55', Long.fromString('9007199254740992'), true],
      ['55', '9007199254740992', true],
      ['55', Decimal128.fromString('56'), true],
      ['55', Decimal128.fromString('99999999999999999999'), true],
    ] as const) {
      await client
        .db(database)
        .collection('record')
        .updateOne({ redboxOid: 'record' }, { $set: { [path]: stored } });
      assert.equal(await service.hasFigshareArticleReference(id, 'other', scopes), conflict, String(stored));
      assert.equal((await service.findFigshareArticleRecords(path, id)).length, conflict ? 1 : 0);
    }
    await assert.rejects(service.hasFigshareArticleReference('055', 'other', scopes));
  });
  it('commits source content and obligation together and atomically increments concurrent generations', async () => {
    await Promise.all(
      Array.from({ length: 15 }, (_, n) =>
        service.updateMeta(brand, 'record', { metadata: { title: `save-${n}` } }, undefined, request(`save-${n}`))
      )
    );
    const record = await service.recordCol.findOne({ redboxOid: 'record' });
    assert.equal(record!.figshareSyncIntent.generation, 15);
    assert.equal(record!.recordVersion, 15);
    assert.equal(record!.metadata.title, record!.figshareSyncIntent.saveToken);
    assert.equal((await service.pendingFigshareIntents(100)).length, 1);
  });
  it('paginates pending intents without skipping records when earlier entries remain pending', async () => {
    await client
      .db(database)
      .collection('record')
      .insertMany(
        ['a', 'b', 'c'].map(redboxOid => ({ redboxOid, figshareSyncIntent: { pending: true, readiness: 'ready' } }))
      );
    const first = await service.pendingFigshareIntents(2);
    const second = await service.pendingFigshareIntents(2, first[first.length - 1].redboxOid);
    assert.deepEqual(
      first.map(record => record.redboxOid),
      ['a', 'b']
    );
    assert.deepEqual(
      second.map(record => record.redboxOid),
      ['c']
    );
    assert.equal(await service.recordCol.count({ 'figshareSyncIntent.pending': true }), 3);
  });
  it('cannot erase or forge protected intent or version with ordinary snapshot writes', async () => {
    await service.updateMeta(brand, 'record', { metadata: { title: 'authorised' } }, undefined, request('one'));
    await service.updateMeta(brand, 'record', {
      figshareSyncIntent: { generation: 999, pending: false },
      recordVersion: 999,
      metadata: { title: 'maintenance' },
    });
    const record = await service.recordCol.findOne({ redboxOid: 'record' });
    assert.equal(record!.figshareSyncIntent.generation, 1);
    assert.equal(record!.figshareSyncIntent.pending, true);
    assert.equal(record!.recordVersion, 2);
  });
  it('preserves simultaneous sync and cleanup obligations before import', async () => {
    await service.updateMeta(brand, 'record', {}, undefined, request('one'));
    await service.updateMeta(brand, 'record', {}, undefined, request('two', 'cleanup'));
    const record = await service.recordCol.findOne({ redboxOid: 'record' });
    assert.deepEqual(record!.figshareSyncIntent.intents.map((i: { kind: string }) => i.kind).sort(), [
      'cleanup',
      'sync',
    ]);
    assert.equal(await service.acknowledgeFigshareIntent('record', 1), false);
    assert.equal(await service.acknowledgeFigshareIntent('record', 2), true);
  });
  it('preserves the ready overlap after a lost acknowledgement and a failed cleanup hook', async () => {
    await service.updateMeta(brand, 'record', {}, undefined, request('imported'));
    const [imported] = await service.pendingFigshareIntents(1);
    const failed = request('failed', 'cleanup');
    failed.figshareIntent!.readiness = 'initialising';
    await service.updateMeta(brand, 'record', {}, undefined, failed);
    await service.updateMeta(brand, 'record', {}, undefined, request('newer'));
    assert.equal(await service.acknowledgeFigshareIntent('record', imported.figshareSyncIntent!.generation), false);
    assert.equal((await service.pendingFigshareIntents(1)).length, 0);
    assert.equal(await service.abandonFigshareIntent('record', 'failed'), true);
    const [ready] = await service.pendingFigshareIntents(1);
    assert.equal(ready.figshareSyncIntent!.generation, 3);
    assert.deepEqual(
      ready.figshareSyncIntent!.intents.map(intent => intent.kind),
      ['sync']
    );
    assert.equal(await service.acknowledgeFigshareIntent('record', 3), true);
    assert.equal((await service.pendingFigshareIntents(1)).length, 0);
  });
  it('hides incomplete create/finalisation work and only readies the matching save', async () => {
    const options = request('incomplete');
    options.figshareIntent!.readiness = 'initialising';
    await service.updateMeta(brand, 'record', {}, undefined, options);
    assert.equal((await service.pendingFigshareIntents(10)).length, 0);
    assert.equal(await service.readyFigshareIntent('record', 'stale'), false);
    assert.equal(await service.readyFigshareIntent('record', 'incomplete'), true);
    assert.equal((await service.pendingFigshareIntents(10)).length, 1);
  });
  it('recovers only stale initialising intents left by an interrupted save', async () => {
    const options = request('interrupted');
    options.figshareIntent!.readiness = 'initialising';
    await service.updateMeta(brand, 'record', {}, undefined, options);
    assert.equal(await service.recoverStaleFigshareIntents(new Date(Date.now() - 60000).toISOString()), 0);
    assert.equal((await service.pendingFigshareIntents(10)).length, 0);
    assert.equal(await service.recoverStaleFigshareIntents(new Date(Date.now() + 1000).toISOString()), 1);
    assert.equal((await service.pendingFigshareIntents(10)).length, 1);
  });
  it('never recovers an intent abandoned by a failed save, and lets the next save supersede it', async () => {
    const options = request('failed');
    options.figshareIntent!.readiness = 'initialising';
    await service.updateMeta(brand, 'record', {}, undefined, options);
    assert.equal(await service.abandonFigshareIntent('record', 'other'), false);
    assert.equal(await service.abandonFigshareIntent('record', 'failed'), true);
    const abandoned = await service.recordCol.findOne({ redboxOid: 'record' });
    assert.equal(abandoned!.figshareSyncIntent.readiness, 'abandoned');
    assert.equal(abandoned!.figshareSyncIntent.pending, false);
    assert.equal(await service.recoverStaleFigshareIntents(new Date(Date.now() + 1000).toISOString()), 0);
    assert.equal((await service.pendingFigshareIntents(10)).length, 0);
    await service.updateMeta(brand, 'record', {}, undefined, request('next'));
    const record = await service.recordCol.findOne({ redboxOid: 'record' });
    assert.equal(record!.figshareSyncIntent.readiness, 'ready');
    assert.equal(record!.figshareSyncIntent.generation, 2);
  });
  it('drops only the abandoned save policies and restores policies inherited from earlier saves', async () => {
    await service.updateMeta(brand, 'record', {}, undefined, request('earlier'));
    const failed = request('failed', 'cleanup');
    failed.figshareIntent!.readiness = 'initialising';
    await service.updateMeta(brand, 'record', {}, undefined, failed);
    assert.equal(await service.abandonFigshareIntent('record', 'failed'), true);
    let record = await service.recordCol.findOne({ redboxOid: 'record' });
    assert.equal(record!.figshareSyncIntent.readiness, 'ready');
    assert.deepEqual(
      record!.figshareSyncIntent.intents.map((i: { kind: string }) => i.kind),
      ['sync']
    );
    const transition = request('transition', 'cleanup');
    transition.figshareIntent!.readiness = 'initialising';
    await service.recordCol.updateOne({ redboxOid: 'record' }, { $set: { 'figshareSyncIntent.pending': false } });
    await service.updateMeta(brand, 'record', {}, undefined, transition);
    await service.abandonFigshareIntent('record', 'transition');
    await service.updateMeta(brand, 'record', {}, undefined, request('later'));
    record = await service.recordCol.findOne({ redboxOid: 'record' });
    assert.deepEqual(
      record!.figshareSyncIntent.intents.map((i: { kind: string }) => i.kind),
      ['sync']
    );
  });
  it('keeps overlapping saves initialising until every merged save finishes its synchronous hooks', async () => {
    const initialising = (token: string, kind: 'sync' | 'cleanup' = 'sync') => {
      const options = request(token, kind);
      options.figshareIntent!.readiness = 'initialising';
      return options;
    };
    await service.updateMeta(brand, 'record', {}, undefined, initialising('earlier'));
    await service.updateMeta(brand, 'record', {}, undefined, initialising('later', 'cleanup'));
    assert.equal(await service.abandonFigshareIntent('record', 'later'), true);
    let record = await service.recordCol.findOne({ redboxOid: 'record' });
    assert.equal(record!.figshareSyncIntent.readiness, 'initialising');
    assert.deepEqual(
      record!.figshareSyncIntent.intents.map((i: { kind: string }) => i.kind),
      ['sync']
    );
    await service.updateMeta(brand, 'record', {}, undefined, request('ready-save', 'cleanup'));
    assert.equal((await service.pendingFigshareIntents(10)).length, 0);
    assert.equal(await service.readyFigshareIntent('record', 'earlier'), true);
    record = await service.recordCol.findOne({ redboxOid: 'record' });
    assert.equal(record!.figshareSyncIntent.readiness, 'ready');
    assert.deepEqual(record!.figshareSyncIntent.intents.map((i: { kind: string }) => i.kind).sort(), [
      'cleanup',
      'sync',
    ]);
  });
  it('rejects both primary and secondary background writes after an intervening user edit', async () => {
    await service.updateMeta(brand, 'record', { metadata: { title: 'user edit' } });
    await assert.rejects(
      service.updateMeta(brand, 'record', { metadata: { title: 'stale' } }, undefined, { expectedVersion: 0 }),
      RecordWriteConflict
    );
    const primary = await service.updateMeta(brand, 'record', { workflow: { stage: 'published' } }, undefined, {
      expectedVersion: 1,
    });
    assert.equal(primary.success, true);
    await service.updateMeta(brand, 'record', { metadata: { title: 'second user edit' } });
    await assert.rejects(
      service.updateMeta(brand, 'record', { metadata: { title: 'stale post hook' } }, undefined, {
        expectedVersion: Number(primary.committedRecord!.recordVersion),
      }),
      RecordWriteConflict
    );
    assert.equal((await service.recordCol.findOne({ redboxOid: 'record' }))!.metadata.title, 'second user edit');
  });
  it('projects only allowed fields and defers a stale projection without clobbering user data', async () => {
    const paths = ['metadata.figshare_article_id'];
    assert.equal(
      (await service.setRecordFields('record', { 'metadata.figshare_article_id': '52' }, 0, paths)).updated,
      true
    );
    assert.equal(
      (await service.setRecordFields('record', { 'metadata.figshare_article_id': '53' }, 0, paths)).updated,
      false
    );
    // The owner validates paths before IO. The public guard redacts supplied paths.
    const owner = new PrismaStorage(fixture.app, storagePorts(fixture.app));
    await assert.rejects(owner.setRecordFields('record', { metadata: {} }, 1, paths), /Unsupported/);
    await assert.rejects(service.setRecordFields('record', { metadata: {} }, 1, paths), { code: 'storage-unknown' });
    await assert.rejects(
      owner.setRecordFields('record', { 'metadata.__proto__.polluted': true }, 1, ['metadata.__proto__.polluted']),
      /Unsupported/
    );
    assert.equal((await service.recordCol.findOne({ redboxOid: 'record' }))!.metadata.title, 'original');
  });
  it('documents the accepted master limit: a later ordinary stale save can undo a transition', async () => {
    await service.updateMeta(brand, 'record', { workflow: { stage: 'published' } }, undefined, { expectedVersion: 0 });
    await service.updateMeta(brand, 'record', { workflow: { stage: 'queued' } });
    assert.equal((await service.recordCol.findOne({ redboxOid: 'record' }))!.workflow.stage, 'queued');
  });
});
