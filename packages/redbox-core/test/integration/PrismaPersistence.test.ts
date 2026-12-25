import { prismaRecordSnapshot } from '../../src/persistence/prisma/recordOperations';
import assert from 'node:assert/strict';
import { GridFSBucket, MongoClient, ObjectId, type FindCursor } from 'mongodb';
import * as runtime from '../../src/persistence/runtime';
import { prismaIdentityRepositories } from '../../src/persistence/identity/PrismaIdentityRepositories';
import * as storageRuntime from '../../src/persistence/storage/runtime';
const persistence = { ...runtime, ...storageRuntime };
import { ensureCachePersistenceIndex } from '../../src/persistence/cache/preflight';
import { initializeCachePersistence, getCacheEntryRepository } from '../../src/persistence/cache/runtime';
import { inspectPersistenceIndex, ensurePersistenceIndex } from '../../src/persistence/indexes';
import { prepareSessionIndexes } from '../../src/persistence/sessions/indexes';
import { composeHttpSession } from '../../src/http/express/session';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import type { PersistenceOwner } from '../../src/persistence/owner';
import { initializeOwnedIdentityPersistence } from '../../src/persistence/identity/runtime';
import express from 'express';
import MongoStore from 'connect-mongo';
import { createServer } from 'node:http';
import * as sinon from 'sinon';
import { GridFSDriver } from '../../src/storage/GridFSDriver';
import { Services as LogoServices } from '../../src/services/BrandingLogoService';
import { executeNamedQuery } from '../../src/persistence/reference/NamedQueryExecution';
import { executeStorageQuery } from '../../src/persistence/storage/NamedQueryTargets';

const url = process.env.PERSISTENCE_TEST_MONGO_URL;
(url ? describe : describe.skip)('Prisma persistence regression contracts', function () {
  this.timeout(30_000);
  let app: PersistenceOwner, native: MongoClient;
  const brand = new ObjectId().toHexString();
  before(async () => {
    native = await new MongoClient(url!).connect();
    app = {
      config: {
        datastores: { mongodb: { url }, redboxStorage: { url: url!.replace(/\/([^/?]+)(\?|$)/, '/$1_storage$2') } },
      },
      log: nothingLogger,
    };
    await persistence.initializePersistence(app);
    await ensureCachePersistenceIndex(app);
    await persistence.ensureMigrationPersistenceIndex(app);
    await require('../../src/persistence/progress/preflight').ensureProgressPersistenceIndexes(app);
    await persistence.ensureReferencePersistenceIndexes(app);
    await persistence.ensureConfigurationPersistenceIndexes(app);
    await persistence.ensureHarvestPersistenceIndexes(app);
    await persistence.ensureSiemPersistenceIndexes(app);
    await persistence.ensureFigsharePersistenceIndexes(app);
    await persistence.ensureVocabularyPersistenceIndexes(app);
    await persistence.ensureBrandingPersistenceIndexes(app);
    await persistence.ensureIdentityPersistenceIndexes(app);
    await persistence.ensureStoragePersistenceIndexes(app);
    await initializeCachePersistence(app);
    await persistence.initializeMigrationPersistence(app);
    await persistence.initializeReferencePersistence(app);
    await persistence.initializeConfigurationPersistence(app);
    await persistence.initializeProgressPersistence(app);
    await persistence.initializeHarvestPersistence(app);
    await persistence.initializeSiemPersistence(app);
    await persistence.initializeFigsharePersistence(app);
    await persistence.initializeVocabularyPersistence(app);
    await persistence.initializeBrandingPersistence(app);
    await initializeOwnedIdentityPersistence(app);
    await persistence.initializeOwnedStoragePersistence(app, { log: nothingLogger });
  });
  after(async () => {
    if (!native) return;
    try {
      await persistence.cleanupPersistence(app);
      await native.db().dropDatabase();
      const storage = new URL(url!);
      storage.pathname += '_storage';
      await native.db(storage.pathname.slice(1)).dropDatabase();
    } finally {
      await native.close();
    }
  });
  it('reads legacy metadata dates without rewriting them or accepting other BSON values', async () => {
    const records = (await persistence.mongoDatabase(app, 'redboxStorage')).collection('record');
    const client = await persistence.prismaDatabase(app, 'redboxStorage');
    const where = { redboxOid: 'legacy-date' };
    const date = new Date('2026-01-02T00:00:00Z');
    await records.insertOne({ ...where, metadata: { nested: [date, null] } });
    try {
      assert.deepEqual((await prismaRecordSnapshot(client, where))?.metadata, { nested: [date.toISOString(), null] });
      assert.deepEqual((await records.findOne(where))?.metadata, { nested: [date, null] });
      await records.updateOne(where, { $set: { metadata: { unsupported: new ObjectId() } } });
      await assert.rejects(prismaRecordSnapshot(client, where), { code: 'storage-codec' });
    } finally {
      await records.deleteOne(where);
    }
  });
  it('recovers GridFS bytes after the first separately configured connection fails', async () => {
    const owner = { config: {}, log: { warn() {} } };
    await persistence.initializePersistence(owner);
    const driver = new GridFSDriver({ url, bucketName: 'recovery' }, undefined, undefined, owner);
    const connect = sinon.stub(MongoClient.prototype, 'connect').callThrough();
    connect.onFirstCall().rejects(new Error('server unavailable'));
    const close = sinon.spy(MongoClient.prototype, 'close');
    try {
      await assert.rejects(driver.put('recovered', 'bytes'));
      assert.equal(close.callCount, 1);
      await driver.put('recovered', 'bytes');
      assert.equal(await driver.get('recovered'), 'bytes');
      assert.equal(connect.callCount, 2);
    } finally {
      await persistence.cleanupPersistence(owner);
      connect.restore();
      close.restore();
    }
    assert.equal(close.callCount, 2);
  });
  it('closes the live chunk cursor after a malformed legacy logo download', async () => {
    const id = new ObjectId();
    await native.db().collection('fs.files').insertOne({
      _id: id,
      length: 300,
      chunkSize: 1,
      uploadDate: new Date(),
      filename: 'broken-logo',
    });
    // More than a default cursor batch; the missing initial chunk fails while
    // the server still has a live cursor rather than exhausting it naturally.
    await native
      .db()
      .collection('fs.chunks')
      .insertMany(Array.from({ length: 299 }, (_, index) => ({ files_id: id, n: index + 1, data: Buffer.from('x') })));
    const unexpected = (): never => assert.fail('Unexpected logo write or unrelated disk operation');
    const logo = new LogoServices.BrandingLogo({
      repository: persistence.getBrandingRepository(app),
      disk: () => ({
        getBytes: async () => { throw new Error('ENOENT'); },
        put: unexpected, delete: unexpected, listAll: unexpected, getMetaData: unexpected,
      }),
      registerLegacyReader(resource) {
        persistence.registerPersistenceResource(app, 'legacy-logo', resource);
        return true;
      },
      legacyDatabase: () => persistence.mongoDatabase(app, 'mongodb'),
      sanitize: unexpected,
      uploadImage: unexpected,
      config: {},
      log: nothingLogger,
    });
    const download = sinon.spy(GridFSBucket.prototype, 'openDownloadStream');
    try {
      assert.equal(await logo.getBinaryAsync(id.toHexString()), null);
      assert.equal(download.callCount, 1);
      const stream = download.firstCall.returnValue as unknown as {
        s: { cursor?: FindCursor & { session?: { hasEnded: boolean } } };
      };
      assert(stream.s.cursor, 'download must initialize its chunk cursor');
      assert.equal(stream.s.cursor.killed, true);
      assert.equal(stream.s.cursor.session?.hasEnded, true);
      assert.equal(
        await native
          .db()
          .command({ ping: 1 })
          .then(result => result.ok),
        1
      );
    } finally {
      download.restore();
    }
  });
  it('uses BSON ids and supplied-field patches without rewriting existing raw documents', async () => {
    const repo = persistence.getReferenceRepositories(app).forms;
    const created = await repo.createDefinition({
      name: 'raw-form',
      branding: brand,
      configuration: { list: [false, 0, null] },
    });
    const raw = await native.db().collection('form').findOne({ name: 'raw-form' });
    assert(raw!._id instanceof ObjectId);
    assert(raw!.branding instanceof ObjectId);
    assert.equal(raw!.key, undefined);
    assert.equal(typeof raw!.createdAt, 'string');
    assert.deepEqual((await repo.findByName('raw-form', brand))!.configuration, { list: [false, 0, null] });
    assert.equal(created.id, raw!._id.toHexString());
  });
  it('refuses fixture-only R/Q fields before writes or named-query execution', async () => {
    const forms = persistence.getReferenceRepositories(app).forms;
    const configs = persistence.getConfigurationRepositories(app).appConfigs;
    for (const field of ['syntheticUnknown', 'institutionUnknown', 'extension', 'unknown']) {
      await assert.rejects(
        forms.createDefinition({ name: 'rejected-fixture', branding: brand, [field]: 'fixture' }),
        /Undeclared reference field/
      );
      await assert.rejects(
        configs.createConfiguration({ configKey: 'rejected-fixture', branding: brand, [field]: 'fixture' }),
        /Undeclared Q field/
      );
      for (const target of ['form', 'recordtype', 'appconfig']) {
        await assert.rejects(
          executeNamedQuery(app, {
            target,
            tenant: brand,
            start: 0,
            expression: { [field]: 'fixture' },
          }),
          /Unsupported named-query/
        );
      }
    }
    assert.equal(await native.db().collection('form').countDocuments({ name: 'rejected-fixture' }), 0);
    assert.equal(await native.db().collection('appconfig').countDocuments({ configKey: 'rejected-fixture' }), 0);
    const form = await forms.createDefinition({ name: 'real-fields', branding: brand, attachmentFields: ['file'] });
    assert.deepEqual(form.attachmentFields, ['file']);
    await native
      .db()
      .collection('form')
      .deleteOne({ _id: new ObjectId(form.id) });
    const workspace = await persistence.getReferenceRepositories(app).workspaceTypes.createDefinition({
      name: 'real-fields',
      branding: brand,
      label: 'Workspace',
    });
    assert.equal(workspace.label, 'Workspace');
  });
  it('preserves cache JSON, duplicate classification and numeric timestamps', async () => {
    const cache = getCacheEntryRepository(app);
    await cache.create({ name: 'raw', data: { zero: 0, nil: null, flag: false }, ts_added: 42 });
    const raw = await native.db().collection('cacheentry').findOne({ name: 'raw' });
    assert.equal(raw!.ts_added, 42);
    assert.equal(typeof raw!.createdAt, 'string');
    await assert.rejects(
      cache.create({ name: 'raw', data: null, ts_added: 42 }),
      (error: any) => error.code === 'duplicate-cache-entry'
    );
  });
  it('keeps migration execution names and ordering durable', async () => {
    const repo = persistence.getMigrationLedgerRepository(app);
    await repo.recordExecution({ name: 'one', ranAt: 1 });
    assert.equal(await repo.isExecuted('one'), true);
    assert.deepEqual(await repo.executedNames(), ['one']);
    await repo.removeExecution('one');
    assert.equal(await repo.isExecuted('one'), false);
  });
  it('keeps configuration BSON references and fences dashboard revisions', async () => {
    const repos = persistence.getConfigurationRepositories(app);
    await repos.appConfigs.createConfiguration({
      branding: brand,
      configKey: 'test',
      configData: { secretReference: 'fixture', list: [0, false] },
    });
    assert((await native.db().collection('appconfig').findOne({ configKey: 'test' }))!.branding instanceof ObjectId);
    await repos.dashboards.createAggregate({ branding: brand, revision: 1, configData: {} as any });
    const patch = { revision: 2, configData: {} as any, updatedAt: new Date().toISOString() };
    const winners = await Promise.all(
      Array.from({ length: 8 }, () => repos.dashboards.compareAndSwap(brand, 1, patch))
    );
    assert.equal(winners.filter(Boolean).length, 1);
  });
  it('retains progress defaults and supplied JSON fields', async () => {
    const repo = persistence.getProgressRepositories(app).progress;
    const row = await repo.startProgress({ name: 'job', branding: brand, started_by: 'admin', metadata: { zero: 0 } });
    assert.equal(row.currentIdx, 0);
    assert.equal(row.branding, brand);
    assert.deepEqual((await repo.listProgress({ where: { id: row.id } }))[0].metadata, { zero: 0 });
  });
  it('atomically accumulates harvest counters under concurrent chunk completion', async () => {
    const repo = persistence.getHarvestRepositories(app).runs;
    const row = await repo.createRun({
      brandId: brand,
      recordType: 'data',
      sourceName: 'test',
      sourceRunId: 'one',
      startedAt: new Date().toISOString(),
    });
    const counters = { totalProcessed: 1, created: 1, updated: 0, deleted: 0, unchanged: 0, failed: 0 };
    await Promise.all(
      Array.from({ length: 20 }, () => repo.completeChunkCounters(row, counters, false, new Date().toISOString()))
    );
    const saved = await repo.findRun({ id: row.id });
    assert.equal(saved!.totalProcessed, 20);
    assert.equal(saved!.chunksProcessed, 20);
  });
  it('grants one SIEM lease and refuses stale delivery writes', async () => {
    const repo = persistence.getSiemRepository(app);
    const input = {
      eventId: 'event',
      brandId: brand,
      eventType: 'record.updated',
      category: 'recordLifecycle',
      severity: 'info',
      occurredAt: new Date().toISOString(),
      source: 'test',
      deliveryState: 'pending',
    } as any;
    await repo.capture(input);
    await repo.capture(input);
    const claims = (await Promise.all(Array.from({ length: 12 }, () => repo.claimDelivery(input, 30_000)))).filter(
      Boolean
    );
    assert.equal(claims.length, 1);
    assert.equal(
      await repo.saveDelivery({ ...claims[0]!, leaseToken: 'stale' }, { deliveryState: 'delivered' }),
      false
    );
    assert.equal(await repo.saveDelivery(claims[0]!, { deliveryState: 'delivered' }), true);
  });
  it('persists Figshare state with a single exclusive lease', async () => {
    const repo = persistence.getFigshareSyncRepository(app);
    await repo.initialise('record', brand);
    await repo.request('record', 'sync', Date.now());
    const claims = await Promise.all(
      Array.from({ length: 8 }, (_, i) => repo.claim('record', brand, `worker-${i}`, 30_000))
    );
    assert.equal(claims.filter(Boolean).length, 1);
    const raw = await native.db().collection('figsharesync').findOne({ oid: 'record' });
    assert.equal(typeof raw!.leaseUntil, 'number');
    assert.equal(typeof raw!.work.sync.requested, 'number');
  });
  it('keeps vocabulary normalization and branding drafts on model CRUD', async () => {
    const vocab = persistence.getVocabularyRepositories(app);
    const row = await vocab.createVocabulary({ name: 'Test', slug: 'test', branding: brand });
    const entry = await vocab.createEntry({ vocabulary: row.id, label: 'Value', value: 'Code' });
    assert.equal(entry.labelLower, 'value');
    assert.equal(entry.valueLower, 'code');
    assert(
      (await native
        .db()
        .collection('vocabularyentry')
        .findOne({ _id: new ObjectId(entry.id) }))!.vocabulary instanceof ObjectId
    );
    const branding = persistence.getBrandingRepository(app);
    const b = await branding.createBrand({ name: 'test-brand' });
    assert.equal(
      (await branding.reviseDraft(b.id, 0, { variables: { primary: '#112233' }, draftRevision: 1 }))!.draftRevision,
      1
    );
    assert.equal(await branding.reviseDraft(b.id, 0, { draftRevision: 1 }), null);
  });
  it('hashes credentials and never returns them through identity projections', async () => {
    const users = persistence.getIdentityRepositories(app);
    const row = await users.create('user', {
      username: 'credential-test',
      name: 'Test',
      type: 'local',
      email: 'test@example.invalid',
      password: 'fixture-password',
    });
    const raw = await native
      .db()
      .collection('user')
      .findOne({ _id: new ObjectId(row.id) });
    assert.notEqual(raw!.password, 'fixture-password');
    assert.equal(await users.verifyPassword(row.id, 'fixture-password'), true);
    assert.equal(row.password, undefined);
    assert.equal(row.token, undefined);
    assert.equal((await users.one('user', { id: row.id }))!.password, undefined);
  });
  it('updates descriptions only within the brand and conditionally replaces one membership', async () => {
    const repo = persistence.getIdentityRepositories(app);
    const tenant = new ObjectId().toHexString();
    const user = new ObjectId().toHexString();
    const role = await repo.create('role', { name: 'editor', branding: tenant });
    const guest = await repo.create('role', { name: 'guest', branding: tenant });
    assert.deepEqual(await repo.update('role', { id: role.id, branding: brand }, { description: 'foreign' }), []);
    await repo.update('role', { id: role.id, branding: tenant }, { description: 'Editorial access' });
    assert.equal((await repo.one('role', { id: role.id }))?.description, 'Editorial access');
    await repo.addMemberships('user', user, [role.id!]);
    assert.equal(await repo.changeMembership(user, String(role.id), String(guest.id)), true);
    assert.equal(await repo.changeMembership(user, String(role.id)), false);
    assert.deepEqual(await repo.memberships('role_users', [guest.id!]), [{user_roles: user, role_users: guest.id}]);
    assert.equal(await repo.changeMembership(user, String(guest.id)), true);
    assert.deepEqual(await repo.memberships('user_roles', [user]), []);
  });

  for (const replace of [true, false]) {
    it(`clears duplicate membership edges when ${replace ? 'assigning the default' : 'retaining another role'}`, async () => {
      const repo = persistence.getIdentityRepositories(app);
      const oid = () => new ObjectId().toHexString();
      const tenant = oid(), user = oid(), peer = oid();
      const editor = await repo.create('role', { name: 'Editor', branding: tenant });
      const other = await repo.create('role', { name: replace ? 'Guest' : 'Reader', branding: tenant });
      const outside = await repo.create('role', { name: 'Editor', branding: oid() });
      await repo.addMemberships('user', peer, [editor.id!]);
      await repo.addMemberships('user', user, [outside.id!, ...(replace ? [] : [other.id!])]);
      for (let i = 0; i < 2; i++) await repo.addMemberships('user', user, [editor.id!]);
      const roles = async (owner: string) =>
        (await repo.memberships('user_roles', [owner])).map(edge => edge.role_users).sort();
      assert.equal((await roles(user)).filter(role => role === editor.id).length, 2);
      const fallback = replace ? String(other.id) : undefined;
      assert.equal(await repo.changeMembership(user, String(editor.id), fallback), true);
      assert.equal(await repo.changeMembership(user, String(editor.id), fallback), false);
      assert.deepEqual(await roles(user), [outside.id, other.id].sort());
      assert.deepEqual(await roles(peer), [editor.id]);
    });
  }

  for (const copies of [1, 2]) {
    it(`preserves a later role regrant after exchanging one of ${copies} original edges`, async () => {
      const repo = persistence.getIdentityRepositories(app);
      const client = await persistence.prismaDatabase(app, 'mongodb');
      const junction = client.orm.role_users__user_roles;
      const oid = () => new ObjectId().toHexString();
      const user = oid(), tenant = oid();
      const editor = await repo.create('role', { name: 'Editor', branding: tenant });
      const guest = await repo.create('role', { name: 'Guest', branding: tenant });
      const outside = await repo.create('role', { name: 'Editor', branding: oid() });
      for (let i = 0; i < copies; i++) await repo.addMemberships('user', user, [editor.id!]);
      await repo.addMemberships('user', user, [outside.id!]);
      const roles = async () => (await repo.memberships('user_roles', [user])).map(row => row.role_users).sort();
      let replaced = false;
      // Only the first writer is instrumented. Both operations use the real Mongo model.
      const firstWriter = {
        where(predicate: Parameters<typeof junction.where>[0]) {
          const query = junction.where(predicate);
          const exchange = query.update.bind(query);
          sinon.stub(query, 'update').callsFake(async patch => {
            const result = await exchange(patch);
            assert.ok(result);
            assert.ok((await roles()).includes(String(guest.id)));
            await repo.replaceMemberships('user', user, [outside.id!, editor.id!]);
            replaced = true;
            return result;
          });
          return query;
        },
      };
      const first = prismaIdentityRepositories(
        { orm: { role_users__user_roles: firstWriter } } as unknown as typeof client,
        async () => undefined, async () => undefined
      );
      assert.equal(await first.changeMembership(user, String(editor.id), String(guest.id)), true);
      assert.equal(replaced, true);
      assert.deepEqual(await roles(), [outside.id, editor.id].sort());
    });
  }

  it('executes tenant-scoped user, role and path-rule named queries on string timestamps', async () => {
    const repo = persistence.getIdentityRepositories(app);
    const createdAt = '2026-01-01T00:00:00.000Z',
      updatedAt = '2026-02-01T00:00:00.000Z';
    const other = new ObjectId().toHexString();
    const role = await repo.create('role', { name: 'timestamp-role', branding: brand, createdAt, updatedAt });
    const foreignRole = await repo.create('role', { name: 'timestamp-other', branding: other, createdAt, updatedAt });
    const user = await repo.create('user', {
      username: 'timestamp-user',
      name: 'Timestamp',
      type: 'local',
      email: 'timestamp@example.invalid',
      createdAt,
      updatedAt,
    });
    const foreignUser = await repo.create('user', {
      username: 'timestamp-other',
      name: 'Other',
      type: 'local',
      email: 'other@example.invalid',
      createdAt,
      updatedAt,
    });
    await repo.addMemberships('user', user.id!, [role.id!]);
    await repo.addMemberships('user', foreignUser.id!, [foreignRole.id!]);
    const rule = await repo.create('pathrule', {
      path: '/timestamp',
      role: role.id,
      branding: brand,
      createdAt,
      updatedAt,
    });
    await repo.create('pathrule', { path: '/timestamp', role: foreignRole.id, branding: other, createdAt, updatedAt });
    for (const [target, expected] of [
      ['user', user],
      ['role', role],
      ['pathrule', rule],
    ] as const) {
      const page = await executeNamedQuery(
        app,
        {
          target,
          tenant: brand,
          start: 0,
          expression: { createdAt: { $gte: createdAt, $lt: '2026-01-02' }, updatedAt },
          select: ['id', 'createdAt', 'updatedAt'],
        },
        true
      );
      assert.equal(page.total, 1);
      assert.deepEqual(page.records, [{ id: expected.id, createdAt, updatedAt }]);
      const miss = await executeNamedQuery(
        app,
        {
          target,
          tenant: brand,
          start: 0,
          expression: { updatedAt: { $gt: updatedAt } },
        },
        true
      );
      assert.equal(miss.total, 0);
    }
  });
  it('allocates every Counter value exactly once under concurrent first use', async () => {
    const counter = persistence.getStorageRepositories(app).counters;
    const values = await Promise.all(Array.from({ length: 40 }, () => counter.incrementGlobal('global', brand)));
    assert.deepEqual(
      values.sort((a, b) => a - b),
      Array.from({ length: 40 }, (_, i) => i + 1)
    );
    const raw = await native.db().collection('counter').findOne({ name: 'global' });
    assert.equal(raw!.value, 40);
  });
  it('sorts identity JSON paths before tenant-scoped paging and retains safe populated rows', async () => {
    const repo = persistence.getIdentityRepositories(app);
    const tenant = new ObjectId().toHexString(),
      other = new ObjectId().toHexString();
    const roles = await Promise.all(
      [tenant, other].map(branding => repo.create('role', { name: `json-sort-${branding}`, branding }))
    );
    const departments = [undefined, null, 'A', 'A', 'B', ['A', 'Z'], 'AA', 'AB'];
    const documents = departments.map((department, index) => ({
      _id: new ObjectId(),
      username: `json-sort-${index}`,
      name: 'JSON sort',
      type: 'local',
      email: `json-sort-${index}@example.invalid`,
      password: 'fixture-secret',
      token: 'fixture-key',
      additionalAttributes: { ...(department === undefined ? {} : { department }), secret: 'nested-secret' },
    }));
    const ids = documents.map(row => row._id.toHexString());
    try {
      await native.db().collection('user').insertMany(documents);
      for (let index = 0; index < 7; index++)
        await repo.addMemberships('user', ids[index], [roles[index === 6 ? 1 : 0].id!]);
      // A linked alias is visible through the tenant's active link without a role.
      await repo.create('userlink', {
        primaryUserId: ids[0],
        primaryUsername: documents[0].username,
        secondaryUserId: ids[7],
        secondaryUsername: documents[7].username,
        brandId: tenant,
        status: 'active',
        createdBy: ids[0],
      });
      const visible = ids.filter((_, index) => index !== 6);
      for (const direction of ['ASC', 'DESC'] as const) {
        const expected = await native
          .db()
          .collection('user')
          .find({ _id: { $in: visible.map(value => new ObjectId(value)) } })
          .sort({ 'additionalAttributes.department': direction === 'ASC' ? 1 : -1, username: 1 })
          .toArray();
        const sort: Record<string, 'ASC' | 'DESC'>[] = [
          { 'additionalAttributes.department': direction },
          { username: 'ASC' },
        ];
        for (const count of [false, true]) {
          const pages = [];
          for (let start = 0; start < visible.length; start += 2) {
            const page = await executeNamedQuery(
              app,
              {
                target: 'user',
                tenant,
                expression: { id: { $in: ids } },
                sort,
                start,
                rows: 2,
              },
              count
            );
            assert.equal(page.total, visible.length);
            for (const row of page.records) {
              assert(Array.isArray(row.roles));
              assert.equal(row.password, undefined);
              assert.equal(row.token, undefined);
              assert.equal((row.additionalAttributes as any).secret, undefined);
              assert.equal(row.hasApiKey, true);
            }
            pages.push(...page.records);
          }
          assert.deepEqual(
            pages.map(row => row.id),
            expected.map(row => row._id.toHexString())
          );
        }
        // Repository paging uses the same typed sort and encodes nested ObjectId predicates.
        const direct = await repo.list(
          'user',
          { and: [{ id: visible }, { type: 'local' }] },
          {
            sort,
            skip: 1,
            limit: 2,
            populate: ['roles'],
          }
        );
        assert.deepEqual(
          direct.map(row => row.id),
          expected.slice(1, 3).map(row => row._id.toHexString())
        );
      }
      const projected = await executeNamedQuery(
        app,
        {
          target: 'user',
          tenant,
          expression: { id: { $in: ids } },
          start: 2,
          rows: 2,
          sort: [{ 'additionalAttributes.department': 'ASC' }, { username: 'ASC' }],
          select: ['id', 'additionalAttributes.department'],
        },
        true
      );
      assert.deepEqual(
        projected.records,
        [2, 3].map(index => ({ id: ids[index], additionalAttributes: { department: 'A' } }))
      );
      const workspaces = [];
      try {
        for (const [index, rank] of [2, 1].entries())
          workspaces.push(
            await repo.create('workspaceapp', { app: `json-sort-${index}`, user: ids[0], info: { rank } })
          );
        const ordered = await repo.list('workspaceapp', { user: ids[0] }, { sort: [{ 'info.rank': 'ASC' }], limit: 1 });
        assert.equal(ordered[0].id, workspaces[1].id);
      } finally {
        await repo.remove('workspaceapp', { user: ids[0] });
      }
    } finally {
      await native
        .db()
        .collection('user')
        .deleteMany({ _id: { $in: documents.map(row => row._id) } });
      for (const role of roles) {
        await repo.removeMemberships('role', role.id!, ids);
        await repo.remove('role', { id: role.id });
      }
      await repo.remove('userlink', { brandId: tenant });
    }
  });

  it('matches literal user text before tenant filtering and paging on both identity sort paths', async () => {
    const repo = persistence.getIdentityRepositories(app);
    const tenant = new ObjectId().toHexString();
    const other = new ObjectId().toHexString();
    const roles = await Promise.all([tenant, other].map(branding =>
      repo.create('role', { name: `Text-${branding}`, branding })));
    const names = ['A.MiX*End', 'B.mix*END', 'C.Mix*End', 'D.MIX*End', 'ExMixEnd', 'prefixA.MiX*End', 'A.MiX*EndExtra'];
    const docs = names.map((name, rank) => ({
      _id: new ObjectId(), username: new ObjectId().toHexString(), email: new ObjectId().toHexString(), name, type: 'local',
      additionalAttributes: { rank },
    }));
    const ids = docs.map(row => row._id.toHexString());
    try {
      await native.db().collection('user').insertMany(docs);
      for (const index of [0, 2, 4, 5, 6])
        await repo.addMemberships('user', ids[index], [roles[index === 2 ? 1 : 0].id!]);
      for (const index of [1, 3])
        await repo.create('userlink', {
          primaryUserId: ids[0], primaryUsername: docs[0].username,
          secondaryUserId: ids[index], secondaryUsername: docs[index].username, brandId: index === 1 ? tenant : other,
          status: 'active', createdBy: ids[0],
        });
      const expression = { and: [
        { id: { in: ids } },
        { or: [{ name: { startsWith: 'a.' } }, { name: { startsWith: 'b.' } },
          { name: { startsWith: 'c.' } }, { name: { startsWith: 'd.' } }, { name: { startsWith: 'e' } }] },
        { name: { contains: '.mIx*', endsWith: 'eND' } },
      ] };
      for (const sort of [[{ name: 'ASC' }], [{ 'additionalAttributes.rank': 'DESC' }]] as const) {
        const expected = 'name' in sort[0] ? ids.slice(0, 2) : ids.slice(0, 2).reverse();
        const query = { target: 'user', tenant, expression, sort: [...sort], select: ['id'], rows: 1 };
        for (const count of [false, true]) {
          for (const start of [0, 1, 2]) {
            const page = await executeNamedQuery(app, { ...query, start }, count);
            assert.equal(page.total, 2);
            assert.deepEqual(page.records, expected.slice(start, start + 1).map(id => ({ id })));
          }
        }
        const direct = await repo.list('user', { id: { in: ids }, name: { contains: '.mIx*' } }, { sort });
        assert.equal(direct.length, 0);
        const exact = await repo.list('user', { id: ids[0], name: { contains: '.MiX*' } }, { sort, limit: 1 });
        assert.equal(exact[0].id, ids[0]);
        await assert.rejects(repo.list('user', { name: { $regex: '.*', $options: 'i' } },
          { sort, caseInsensitiveUserText: true }));
        const equal = await executeNamedQuery(app, { ...query, expression: { name: names[0].toLowerCase() }, start: 0 });
        assert.equal(equal.total, 0);
      }
      const ordinary = await repo.list('role', { id: roles[0].id, name: { startsWith: 'text-' } },
        { caseInsensitiveUserText: true });
      assert.equal(ordinary.length, 0);
    } finally {
      await native.db().collection('user').deleteMany({ _id: { $in: docs.map(row => row._id) } });
      for (const role of roles) {
        await repo.removeMemberships('role', role.id!, ids);
        await repo.remove('role', { id: role.id });
      }
      for (const brandId of [tenant, other]) await repo.remove('userlink', { brandId });
    }
  });

  describe('Counter named queries', () => {
    const tenant = new ObjectId().toHexString();
    const ids = [new ObjectId(), new ObjectId(), new ObjectId()];
    const names = [`Alpha-${tenant}`, `alpha-${tenant}`, `Alpha-other-${tenant}`];
    const query = (expression: Record<string, unknown>) => ({ target: 'counter', tenant, expression, start: 0 });
    before(async () => {
      // Parent lifecycle tests deliberately drain repositories before nested suites run.
      await persistence.initializeStoragePersistence(app, { log: nothingLogger });
      await native
        .db()
        .collection('counter')
        .insertMany(
          ids.map((_id, index) => ({
            _id,
            name: names[index],
            value: index === 1 ? 3 : 2,
            branding: new ObjectId(index === 2 ? new ObjectId().toHexString() : tenant),
          }))
        );
    });
    after(async () => {
      await native
        .db()
        .collection('counter')
        .deleteMany({ _id: { $in: ids } });
    });

    it('maps ID predicates and sort keys before tenant-scoped count and paging', async () => {
      const ordered = ids
        .slice(0, 2)
        .map(id => id.toHexString())
        .sort();
      for (const direction of ['ASC', 'DESC'] as const) {
        const page = await executeNamedQuery(app, {
          ...query({ id: { in: ids.map(id => id.toHexString()) } }),
          sort: [{ id: direction }],
          start: 1,
          rows: 1,
          select: ['id'],
        });
        assert.equal(page.total, 2);
        assert.deepEqual(page.records, [{ id: direction === 'ASC' ? ordered[1] : ordered[0] }]);
      }
      const single = await executeNamedQuery(app, { ...query({ id: ids[0].toHexString() }), select: ['id'] });
      assert.equal(single.total, 1);
      assert.deepEqual(single.records, [{ id: ids[0].toHexString() }]);
    });

    it('coerces numeric strings in equality, membership and range predicates', async () => {
      for (const value of ['2', { in: ['2'] }, { '>=': '2', '<': '3' }]) {
        const page = await executeNamedQuery(app, { ...query({ value }), select: ['id', 'value'] });
        assert.equal(page.total, 1);
        assert.deepEqual(page.records, [{ id: ids[0].toHexString(), value: 2 }]);
      }
    });

    it('matches Counter text case-sensitively and retains empty and intersected modifiers', async () => {
      for (const name of [{ contains: 'Alpha' }, { startsWith: 'Alpha' }, { contains: 'Alpha', endsWith: tenant }]) {
        const page = await executeNamedQuery(app, { ...query({ name }), select: ['id'] });
        assert.equal(page.total, 1);
        assert.deepEqual(page.records, [{ id: ids[0].toHexString() }]);
      }
      const page = await executeNamedQuery(app, query({ name: { contains: '' } }));
      assert.equal(page.total, 2);
    });

    it('preserves internal ObjectId operands in equality and membership without count', async () => {
      for (const id of [ids[0], { $in: [ids[0]] }]) {
        const page = await executeStorageQuery(
          app,
          {
            ...query({ and: [{ id }, { branding: new ObjectId(tenant) }] }),
            select: ['id'],
          },
          false
        );
        assert.equal(page.total, 0);
        assert.deepEqual(page.records, [{ id: ids[0].toHexString() }]);
      }
    });
  });

  it('preserves native record regex options, JSON scalars and Mongo identity refusal', async () => {
    const tenant = new ObjectId().toHexString();
    const redboxOid = `native-query-${tenant}`;
    const collection = native.db(new URL(url!).pathname.slice(1) + '_storage').collection('record');
    await collection.insertOne({
      redboxOid,
      metaMetadata: { brandId: tenant },
      metadata: { title: 'Alpha', number: 2, when: new Date(0) },
    });
    const query = { target: 'record', tenant, start: 0 };
    try {
      const page = await executeNamedQuery(app, {
        ...query,
        expression: { redboxOid, 'metadata.title': { $regex: 'alpha', $options: 'i' }, 'metadata.number': 2 },
        select: ['redboxOid', 'metadata.title'],
      });
      assert.equal(page.total, 1);
      assert.deepEqual(
        page.records.map(({ _id, ...row }) => row),
        [{ redboxOid, metadata: { title: 'Alpha' } }]
      );
      assert.equal(
        (await executeNamedQuery(app, { ...query, expression: { redboxOid, 'metadata.number': '2' } })).total,
        0
      );
      const selected = (select: string[]) => executeNamedQuery(app, { ...query, expression: { redboxOid }, select });
      assert.deepEqual((await selected(['metadata.when'])).records[0].metadata, { when: new Date(0).toISOString() });
      assert.equal(Object.hasOwn((await selected(['redboxOid'])).records[0], 'metadata'), false);
      for (const key of ['id', '_id'])
        for (const extra of [
          { expression: { [key]: new ObjectId().toHexString() } },
          { expression: {}, sort: [{ [key]: 'ASC' as const }] },
          { expression: {}, select: [key] },
        ])
          await assert.rejects(
            executeNamedQuery(app, { ...query, ...extra }),
            error => error instanceof Error && Reflect.get(error, 'code') === 'named-query-compatibility'
          );
    } finally {
      await collection.deleteMany({ redboxOid });
    }
  });

  for (const [target, json, defaults] of [
    ['form', 'configuration', { name: 'json-sort' }],
    ['appconfig', 'configData', { configKey: 'json-sort' }],
    ['asynchprogress', 'metadata', { name: 'json-sort' }],
    ['brandingconfighistory', 'variables', { version: 1, hash: 'json-sort' }],
    [
      'figsharevocabularysyncrun',
      'summary',
      {
        scope: 'json-sort',
        taxonomyId: 'json-sort',
        normalizerVersion: '1',
        expiresAt: '2027-01-01',
        requestedBy: 'fixture',
      },
    ],
    ['record', 'metadata', {}],
  ] as const) {
    it(`retains dotted JSON sorting with tenant scope and paging for ${target}`, async () => {
      const tenant = new ObjectId().toHexString(),
        other = new ObjectId().toHexString();
      const database = ['brandingconfighistory', 'record'].includes(target)
        ? native.db(new URL(url!).pathname.slice(1) + '_storage')
        : native.db();
      const collection = database.collection(target);
      const documents = [undefined, null, 'A', 'B', 'C', 'AA'].map((department, index) => ({
        _id: new ObjectId(),
        ...defaults,
        ...(target === 'record'
          ? { redboxOid: `json-sort-${tenant}-${index}`, metaMetadata: { brandId: index === 5 ? other : tenant } }
          : { branding: new ObjectId(index === 5 ? other : tenant) }),
        [json]: { ...(department === undefined ? {} : { department }) },
      }));
      const identity = target === 'record' ? 'redboxOid' : 'id';
      const ids = documents.map(row => (target === 'record' ? Reflect.get(row, 'redboxOid') : row._id.toHexString()));
      try {
        await collection.insertMany(documents);
        for (const direction of ['ASC', 'DESC'] as const) {
          const expected = await collection
            .find({ _id: { $in: documents.slice(0, 5).map(row => row._id) } })
            .sort({
              [`${json}.department`]: direction === 'ASC' ? 1 : -1,
              [target === 'record' ? 'redboxOid' : '_id']: 1,
            })
            .skip(1)
            .limit(3)
            .toArray();
          const page = await executeNamedQuery(
            app,
            {
              target,
              tenant,
              expression: { [identity]: { $in: ids } },
              start: 1,
              rows: 3,
              sort: [{ [`${json}.department`]: direction }, { [identity]: 'ASC' }],
              select: [identity],
            },
            true
          );
          assert.equal(page.total, 5);
          assert.deepEqual(
            page.records.map(row => row[identity]),
            expected.map(row => (target === 'record' ? row.redboxOid : row._id.toHexString()))
          );
        }
      } finally {
        await collection.deleteMany({ _id: { $in: documents.map(row => row._id) } });
      }
    });
  }
  for (const datastore of ['mongodb', 'redboxStorage'] as const) {
    it(`audits unknown compound keys and excludes unmanaged duplicates in ${datastore}`, async () => {
      const descriptor = {
        datastore,
        collection: 'uncatalogued_definitions',
        name: 'refresh_managed_definition',
        keys: { tenant: 1, code: 1 } as const,
        unique: true,
      };
      const collection = (await runtime.mongoDatabase(app, datastore)).collection(descriptor.collection);
      const managed = { ...descriptor, partialFilter: { refreshManaged: true } };
      try {
        await collection.insertMany([
          { tenant: 'legacy' },
          { tenant: 'legacy', code: null },
          { tenant: 'a', refreshManaged: true },
          { tenant: 'b', code: null, refreshManaged: true },
        ]);
        assert.equal((await inspectPersistenceIndex(app, descriptor)).duplicateKeyGroups, 1);
        assert.equal((await inspectPersistenceIndex(app, managed)).duplicateKeyGroups, 0);
        await collection.insertOne({ tenant: 'a', code: null, refreshManaged: true });
        const before = await collection.find().sort({ _id: 1 }).toArray();
        assert.equal((await inspectPersistenceIndex(app, descriptor)).duplicateKeyGroups, 2);
        assert.equal((await inspectPersistenceIndex(app, managed)).duplicateKeyGroups, 1);
        await assert.rejects(ensurePersistenceIndex(app, managed), /Required persistence index/);
        assert.deepEqual(await collection.find().sort({ _id: 1 }).toArray(), before);
        assert.deepEqual(await collection.indexes().then(rows => rows.map(row => row.name)), ['_id_']);
      } finally {
        await collection.drop();
      }
    });
    for (const ttl of [0, 60])
      it(`creates TTL ${ttl} and hidden indexes and refuses drift in ${datastore}`, async () => {
        const nativeIndex = {
          key: { expires: 1 },
          name: 'institution-expiry',
          expireAfterSeconds: ttl,
          hidden: true,
          sparse: true,
        };
        const descriptor = {
          datastore,
          collection: 'index_options_regression',
          name: nativeIndex.name,
          keys: { expires: 1 as const },
          expireAfterSeconds: nativeIndex.expireAfterSeconds,
          hidden: nativeIndex.hidden,
          sparse: nativeIndex.sparse,
        };
        const database = native.db(new URL(url!).pathname.slice(1) + (datastore === 'redboxStorage' ? '_storage' : ''));
        const collection = database.collection(descriptor.collection);
        try {
          assert.equal((await inspectPersistenceIndex(app, descriptor)).index, 'missing');
          assert.equal((await ensurePersistenceIndex(app, descriptor)).index, 'ready');
          assert.equal((await ensurePersistenceIndex(app, descriptor)).index, 'ready');
          const actual = (await collection.listIndexes().toArray()).find(index => index.name === nativeIndex.name)!;
          assert.equal(actual.expireAfterSeconds, ttl);
          assert.equal(actual.hidden, true);
          assert.equal(actual.sparse, true);
          for (const change of [
            { expireAfterSeconds: 120 },
            { expireAfterSeconds: undefined },
            { hidden: false },
            { hidden: undefined },
          ]) {
            const changed = { ...descriptor, ...change };
            assert.equal((await inspectPersistenceIndex(app, changed)).index, 'conflicting');
            await assert.rejects(ensurePersistenceIndex(app, changed), /Required persistence index/);
          }
          const unchanged = (await collection.listIndexes().toArray()).find(index => index.name === nativeIndex.name)!;
          assert.equal(unchanged.expireAfterSeconds, ttl);
          assert.equal(unchanged.hidden, true);
        } finally {
          await collection.drop();
        }
      });
  }
  it('preserves configured partial, unique and collation options during native maintenance', async () => {
    const descriptor = {
      datastore: 'mongodb' as const,
      collection: 'index_filter_regression',
      name: 'institution-filter',
      keys: { value: 1 as const },
      unique: true,
      hidden: false,
      partialFilter: { active: true },
      collation: { locale: 'en', strength: 2, numericOrdering: true },
    };
    const collection = native.db().collection(descriptor.collection);
    try {
      assert.equal((await ensurePersistenceIndex(app, descriptor)).index, 'ready');
      const actual = (await collection.listIndexes().toArray()).find(index => index.name === descriptor.name)!;
      assert.equal(actual.unique, true);
      assert.deepEqual(actual.partialFilterExpression, descriptor.partialFilter);
      assert.equal(actual.collation?.numericOrdering, true);
      for (const change of [
        { unique: false },
        { partialFilter: { active: false } },
        {
          collation: { ...descriptor.collation, numericOrdering: false },
        },
      ]) {
        assert.equal((await inspectPersistenceIndex(app, { ...descriptor, ...change })).index, 'conflicting');
      }
    } finally {
      await collection.drop();
    }
  });
  it('inspects duplicate indexes without rewriting documents and only prepares explicit scopes', async () => {
    const descriptor = {
      datastore: 'mongodb' as const,
      collection: 'appconfig',
      name: 'config_key_unique',
      keys: { configKey: 1 as const },
      unique: true,
    };
    await native
      .db()
      .collection(descriptor.collection)
      .insertMany([{ configKey: 'same' }, { configKey: 'same' }]);
    assert.equal((await inspectPersistenceIndex(app, descriptor)).duplicateKeyGroups, 1);
    await assert.rejects(ensurePersistenceIndex(app, descriptor));
    assert.equal(await native.db().collection(descriptor.collection).countDocuments({ configKey: 'same' }), 2);
  });
  it('inspects sessions without creating a collection and only ensures a missing TTL', async () => {
    const config = { mongoUrl: url, collection: 'session_index_probe' };
    const database = native.db();
    const collection = database.collection(config.collection);
    const prepare = async (mode: 'inspect' | 'ensure') => (await prepareSessionIndexes(app, config, mode))[0].index;
    assert.equal(await prepare('inspect'), 'missing');
    assert.equal(await database.listCollections({ name: config.collection }).next(), null);
    try {
      assert.equal(await prepare('ensure'), 'ready');
      assert.equal(await prepare('ensure'), 'ready');
      const ttl = (await collection.indexes()).find(row => row.name === 'expires_1')!;
      assert.deepEqual(ttl.key, { expires: 1 });
      assert.equal(ttl.expireAfterSeconds, 0);
      await collection.dropIndex('expires_1');
      await collection.createIndex({ expires: 1 }, { name: 'custom', expireAfterSeconds: 60 });
      const before = await collection.indexes();
      assert.equal(await prepare('inspect'), 'conflicting');
      assert.equal(await prepare('ensure'), 'conflicting');
      assert.deepEqual(await collection.indexes(), before);
    } finally {
      await collection.drop();
    }
  });
  it('ensures the session TTL only in the database selected after inspection', async () => {
    const prefix = new ObjectId().toHexString();
    const first = native.db('first_' + prefix);
    const second = native.db('second_' + prefix);
    const config = { mongoUrl: url, collection: 'target_sessions', dbName: first.databaseName };
    const target = { ...config, dbName: second.databaseName };
    try {
      assert.equal((await prepareSessionIndexes(app, config, 'inspect'))[0].index, 'missing');
      assert.equal((await prepareSessionIndexes(app, target, 'ensure'))[0].index, 'ready');
      assert.equal((await prepareSessionIndexes(app, config, 'inspect'))[0].index, 'missing');
      assert.deepEqual(await first.listCollections().toArray(), []);
      const indexes = await second.collection(config.collection).indexes();
      const ttl = indexes.find(index => index.name === 'expires_1')!;
      assert.deepEqual(ttl.key, { expires: 1 });
      assert.equal(ttl.expireAfterSeconds, 0);
    } finally {
      await Promise.all([first.dropDatabase(), second.dropDatabase()]);
    }
  });
  it('shares session transport with the app runtime and closes it only after the store', async () => {
    const owner = { config: app.config, log: app.log };
    const sandbox = sinon.createSandbox();
    const web = express();
    const server = createServer(web);
    await persistence.initializePersistence(owner);
    try {
      const config = { adapter: 'mongo', mongoUrl: url, secret: 'fixture-secret', cookie: { secure: false } };
      assert.equal((await prepareSessionIndexes(owner, config, 'ensure'))[0].index, 'ready');
      const create = sandbox.spy(MongoStore, 'create');
      const session = composeHttpSession({ ...config, autoRemove: 'disabled' }, owner);
      await session.ready;
      sinon.assert.calledOnce(create);
      const closeStore = sandbox.spy(create.firstCall.returnValue, 'close');
      web.use(session.middleware);
      web.get('/', (req, res) => {
        Object.assign(req.session, { fixture: true });
        res.end('ok');
      });
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      const address = server.address();
      assert(address && typeof address !== 'string');
      const response = await fetch(`http://127.0.0.1:${address.port}/`);
      assert.equal(await response.text(), 'ok');
      const client = (await persistence.mongoSessionDatabase(owner, config)).client;
      assert.equal(client, (await persistence.mongoDatabase(owner, 'mongodb')).client);
      assert.equal(await native.db().collection('sessions').countDocuments(), 1);
      const closeClient = sandbox.spy(client, 'close');
      await new Promise<void>(resolve => server.close(() => resolve()));
      await persistence.cleanupPersistence(owner);
      sinon.assert.calledOnce(closeStore);
      sinon.assert.calledOnce(closeClient);
      sinon.assert.callOrder(closeStore, closeClient);
    } finally {
      try {
        if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
        await persistence.cleanupPersistence(owner);
      } finally {
        sandbox.restore();
      }
    }
  });
  it('fences retained repositories across shutdown and restart without rewriting stored data', async () => {
    const repo = persistence.getReferenceRepositories(app);
    await persistence.cleanupPersistence(app);
    await assert.rejects(repo.forms.list(brand));
    await persistence.initializeReferencePersistence(app);
    assert.equal((await persistence.getReferenceRepositories(app).forms.list(brand)).length, 1);
    await assert.rejects(repo.forms.list(brand));
  });
});
