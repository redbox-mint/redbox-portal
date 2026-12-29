import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { MongoClient, ObjectId } from 'mongodb';
import { prepareSelectedPersistenceIndexes } from '../../src/persistence/maintenance';
import {
  initializePersistence,
  persistenceReady,
  cleanupPersistence,
  mongoDatabase,
  initializeSavedGridPersistence,
  getSavedGridRepository,
} from '../../src/persistence/runtime';
import { savedGridRepository, type SavedGridDefinition } from '../../src/queries/savedGrid';
import type { StorageIndexPreparation } from '../../src/persistence/maintenance';

describe('saved grid repository ownership', () => {
  it('maps missing and uninitialized owners to the public persistence error', () => {
    const failure = { status: 503, code: 'persistence-failed' };
    assert.throws(() => Reflect.apply(savedGridRepository, undefined, []), failure);
    assert.throws(() => savedGridRepository({ config: {}, log: { warn() {} } }), failure);
  });
});

const scope = { brandId: 'one', portal: 'rdmp' };
const raw: SavedGridDefinition = {
  version: 1,
  mode: 'graphql',
  name: 'A.*[x]',
  document: 'query Test { __typename }',
  resultPath: [],
  variables: JSON.parse(
    '{"a":[null,1.25,true,{"$oid":"literal","x.y":[false,{"__proto__":"data"}]}],"value":{"$date":"text"}}'
  ),
};
const visual: SavedGridDefinition = {
  version: 1,
  name: 'History',
  recordType: 'Plan',
  columns: ['record:oid'],
  filters: [],
  sort: null,
  pageSize: 25,
};

(process.env.MONGO_TEST_URL ? describe : describe.skip)('saved grids on managed Mongo', function () {
  this.timeout(30000);
  it('rejects non-simple scope equality before any DDL and can restart after failed startup', async function () {
    // The recovery path prepares every selected group's indexes across both databases.
    this.timeout(120000);
    const url = new URL(process.env.MONGO_TEST_URL!);
    const client = new MongoClient(url.href);
    const name = 'grid_preflight_' + randomUUID().replaceAll('-', '');
    const db = client.db(name);
    const storage = client.db(name + '_storage');
    const datastore = (database: string) => {
      url.pathname = '/' + database;
      return { url: url.href };
    };
    const app = {
      config: { datastores: { mongodb: datastore(name), redboxStorage: datastore(storage.databaseName) } },
      log: { warn() {} },
    };
    const selected: { storage: StorageIndexPreparation } = {
      storage: require('@researchdatabox/sails-hook-redbox-storage-mongo/dist/persistence/preflight'),
    };
    try {
      const grids = await db.createCollection('savedgrid', { collation: { locale: 'en', strength: 2 } });
      const row = { _id: new ObjectId(), ...scope, revision: 1, definition: visual };
      await grids.insertOne(row);
      for (const mode of ['inspect', 'ensure'] as const) {
        await assert.rejects(prepareSelectedPersistenceIndexes(app, mode, selected), { code: 'collation' });
        assert.deepEqual(
          (await db.listCollections().toArray()).map(c => c.name),
          ['savedgrid']
        );
        assert.deepEqual(await storage.listCollections().toArray(), []);
      }
      await assert.rejects(initializeSavedGridPersistence(app), { code: 'collation' });
      assert.equal(persistenceReady(app), false);
      assert.throws(() => getSavedGridRepository(app), { code: 'not-initialized' });
      assert.deepEqual(await grids.findOne(), row);
      assert.deepEqual(
        (await grids.indexes()).map(index => index.name),
        ['_id_']
      );

      await grids.rename('incompatible_fixture');
      await initializeSavedGridPersistence(app);
      const first = getSavedGridRepository(app);
      assert.equal(savedGridRepository(app), first);
      assert.equal((await prepareSelectedPersistenceIndexes(app, 'ensure', selected)).ready, true);
      assert.equal(await db.listCollections({ name: 'savedgrid' }).hasNext(), false);
      await cleanupPersistence(app);

      const compatible = await db.createCollection('savedgrid');
      await compatible.insertOne(row);
      await initializeSavedGridPersistence(app);
      const id = row._id.toHexString();
      assert.notEqual(savedGridRepository(app), first);
      assert.equal(savedGridRepository(app), getSavedGridRepository(app));
      await assert.rejects(first.read(scope, id), { code: 'lifecycle' });
      assert.equal((await getSavedGridRepository(app).read(scope, id))?.id, id);
      assert.equal((await prepareSelectedPersistenceIndexes(app, 'inspect', selected)).ready, true);
      assert.deepEqual(
        (await compatible.indexes()).map(index => index.name),
        ['_id_']
      );
    } finally {
      try {
        await cleanupPersistence(app);
        await Promise.all([db.dropDatabase(), storage.dropDatabase()]);
      } finally {
        await client.close();
      }
    }
  });

  for (const upgrade of [false, true]) {
    it(
      upgrade
        ? 'adopts historical IDs and pages scoped legacy definitions'
        : 'round trips JSON, fences racing writes and drains',
      async () => {
        const url = new URL(process.env.MONGO_TEST_URL!);
        url.pathname = '/grid_test_' + randomUUID().replaceAll('-', '');
        const app = { config: { datastores: { mongodb: { url: url.href } } }, log: { warn() {} } };
        assert.throws(() => getSavedGridRepository(app), /not been initialized/);
        await initializePersistence(app);
        const db = await mongoDatabase(app, 'mongodb');
        const collection = db.collection('savedgrid');
        const history = Array.from({ length: 103 }, () => ({
          ...scope,
          _id: new ObjectId(),
          revision: 9,
          definition: visual,
        }));
        let active: ReturnType<typeof getSavedGridRepository> | undefined;
        try {
          if (upgrade) await collection.insertMany([...history].reverse());
          await initializeSavedGridPersistence(app);
          const repo = getSavedGridRepository(app);
          active = repo;
          const updatedBy = { username: 'creator', displayName: 'Original Author' };
          const createdAt = new Date().toISOString();
          const row = await repo.create({ ...scope, revision: 1, definition: raw, createdAt, updatedBy });
          assert.deepEqual(await repo.read(scope, row.id), row);
          assert.deepEqual(await repo.list(scope, undefined, { mode: 'graphql', q: 'a.*[X]' }), [row]);
          assert.deepEqual(await repo.list(scope, undefined, { q: 'A.*x' }), []);
          for (const foreign of [
            { ...scope, brandId: 'two' },
            { ...scope, portal: 'other' },
          ]) {
            assert.equal(await repo.read(foreign, row.id), null);
            assert.deepEqual(await repo.list(foreign, undefined, {}), []);
            assert.deepEqual(await repo.sources(foreign, [row.id]), []);
            assert.equal(await repo.update(foreign, row.id, 1, { definition: visual }), null);
            assert.equal(await repo.remove(foreign, row.id, 1), false);
          }
          if (upgrade) {
            const ids = history.map(doc => doc._id.toHexString());
            const first = await repo.list(scope, undefined, { mode: 'visual', q: 'PLAN' });
            assert.deepEqual(
              first.map(doc => doc.id),
              ids.slice(0, 101)
            );
            assert.deepEqual(
              (await repo.list(scope, first[99].id, { mode: 'visual' })).map(doc => doc.id),
              ids.slice(100)
            );
            assert.deepEqual(await repo.read(scope, ids[0]), { ...scope, id: ids[0], revision: 9, definition: visual });
            assert.equal((await repo.sources(scope, [ids[0], row.id])).length, 2);
            assert.deepEqual(await repo.update(scope, ids[0], 9, { definition: raw }), {
              ...scope,
              id: ids[0],
              revision: 10,
              definition: raw,
            });
          }
          const writes = await Promise.all(
            [visual, raw].map(definition => repo.update(scope, row.id, 1, { definition }))
          );
          assert.equal(writes.filter(Boolean).length, 1);
          const winner = writes.findIndex(Boolean);
          assert.deepEqual(writes[winner], { ...row, definition: [visual, raw][winner], revision: 2 });
          assert.equal(await repo.remove(scope, row.id, 1), false);
          const [updated, removed] = await Promise.all([
            repo.update(scope, row.id, 2, { definition: raw }),
            repo.remove(scope, row.id, 2),
          ]);
          assert.equal(!!updated, !removed);
          assert.deepEqual(await repo.read(scope, row.id), removed ? null : { ...row, revision: 3 });
          const duplicate = await repo.create({ ...scope, revision: 1, definition: raw });
          assert.equal(await repo.remove(scope, duplicate.id, 1), true);
          assert.equal(await repo.read(scope, duplicate.id), null);
          assert.deepEqual(
            (await collection.indexes()).map(index => index.name),
            ['_id_']
          );
        } finally {
          try {
            await db.dropDatabase();
          } finally {
            await cleanupPersistence(app);
          }
          if (active)
            await assert.rejects(active.read(scope, history[0]._id.toHexString()), /active saved-grid repository/);
        }
      }
    );
  }
});
