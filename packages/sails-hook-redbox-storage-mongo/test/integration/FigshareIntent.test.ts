import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { prismaStorage } from '../helpers/prismaStorage.js';
import type { PrismaStorage } from '../../src/persistence/PrismaStorage.js';
import { RecordWriteConflict, type RecordWriteOptions } from '@researchdatabox/redbox-core';

if (process.env.CI === 'true' && !process.env.MONGO_TEST_URL) {
  throw new Error('CI requires MONGO_TEST_URL; atomic Figshare intent tests must not be skipped');
}
const describeMongo = process.env.MONGO_TEST_URL ? describe : describe.skip;
describeMongo('Atomic Figshare source intent and guarded record writes', function () {
  this.timeout(20000);
  let client: MongoClient;
  let service: Awaited<ReturnType<typeof prismaStorage>>;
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
    client = new MongoClient(process.env.MONGO_TEST_URL!);
    await client.connect();
    service = await prismaStorage(client, database);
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
    await service?.testClose?.();
    await client.db(database).dropDatabase();
    await client.close();
  });
  it('commits a revision intent alongside Figshare and protects the newer save from a stale acknowledgement', async () => {
    const save = (token: string) =>
      service.updateMeta(brand, 'record', { metadata: { title: token } }, undefined, {
        ...request(token),
        savedRevisionHookIntent: { token, modes: ['onUpdate'], actor: { username: 'researcher' } },
      });
    assert.equal((await save('first')).committedRevision, 1);
    assert.deepEqual(await service.pendingSavedRevisionHooks(50, ''), []);
    assert.equal(await service.markSavedRevisionHooksReady('record', 'first', 1), true);
    const [old] = await service.pendingSavedRevisionHooks(50, '');
    assert.equal(old.revision, 1);
    assert.equal((await save('next')).committedRevision, 2);
    assert.equal(await service.markSavedRevisionHooksReady('record', 'first', 2), false);
    await service.acknowledgeSavedRevisionHooks(old);
    // Simulate recovery after a process exited before the release call.
    await service.recordCol.updateOne(
      { redboxOid: 'record' },
      { $set: { 'savedRevisionHookIntent.dispatchAfter': 1 } }
    );
    const [pending] = await service.pendingSavedRevisionHooks(50, '');
    assert.equal(pending.revision, 2);
    assert.equal(pending.intent.token, 'next');
    const record = await service.getMeta('record');
    assert.equal(record.savedRevisionHookIntent, undefined);
    assert.equal(record.figshareSyncIntent?.saveToken, 'next');
    await service.acknowledgeSavedRevisionHooks(pending);
    assert.deepEqual(await service.pendingSavedRevisionHooks(50, ''), []);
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
    await assert.rejects(service.setRecordFields('record', { metadata: {} }, 1, paths), /Unsupported/);
    await assert.rejects(
      service.setRecordFields('record', { 'metadata.__proto__.polluted': true }, 1, ['metadata.__proto__.polluted']),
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
