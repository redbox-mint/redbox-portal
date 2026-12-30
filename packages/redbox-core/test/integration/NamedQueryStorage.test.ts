import { strict as assert } from 'node:assert';
import { ObjectId } from 'mongodb';
import { initializePersistence, cleanupPersistence } from '../../src/persistence/runtime.js';
import { ensureReferencePersistenceIndexes } from '../../src/persistence/reference/preflight.js';
import { initializeReferencePersistence, getReferenceRepositories } from '../../src/persistence/reference/runtime.js';

for (const [provider, url] of [
  ['MongoDB', process.env.PERSISTENCE_TEST_MONGO_URL],
  ['PostgreSQL', process.env.REDBOX_PRISMA_POSTGRESQL_TEST_URL],
] as const) {
  (url ? describe : describe.skip)(provider + ' named query source transitions', function () {
    this.timeout(30000);
    const pg = provider === 'PostgreSQL';
    const app = {
      config: { datastores: pg ? { postgresql: { url, groups: ['reference'] } } : { mongodb: { url } } },
      log: { warn() {} },
    };
    const branding = new ObjectId().toHexString();
    const name = 'example';
    const key = branding + '_' + name;
    const database = { collectionName: 'record', mongoQuery: '{}', queryParams: '{}', resultObjectMapping: '{}' };
    const operation = JSON.stringify({ document: 'query Example { records { id } }' });
    before(async () => {
      if (!pg) await initializePersistence(app);
      await ensureReferencePersistenceIndexes(app);
      await initializeReferencePersistence(app);
    });
    after(async () => {
      await cleanupPersistence(app);
    });
    afterEach(async () => {
      await getReferenceRepositories(app).namedQueries.removeByKey(key);
    });

    it('requires database fields for legacy and explicit database queries', async () => {
      const queries = getReferenceRepositories(app).namedQueries;
      for (const fields of [{}, { source: 'database' }, { ...database, source: 'other' }]) {
        await assert.rejects(queries.createDefinition({ branding, name, ...fields }), /Invalid reference field/);
      }
    });

    it('accepts a GraphQL definition without database fields', async () => {
      const queries = getReferenceRepositories(app).namedQueries;
      await queries.createDefinition({ branding, name, source: 'graphql', graphql: operation, description: 'Example' });
      const saved = await queries.findByKey(key);
      assert.equal(saved?.graphql, operation);
      assert.equal(saved?.description, 'Example');
      assert.equal(saved?.source, 'graphql');
      assert.equal(saved?.mongoQuery ?? null, null);
    });

    it('permits one reviewed edit and clears the previous source properties', async () => {
      const queries = getReferenceRepositories(app).namedQueries;
      await queries.createDefinition({ branding, name, ...database });
      const reviewed = await queries.findByKey(key);
      assert.ok(reviewed);
      const attempts = await Promise.all(['a', 'b'].map(description => queries.reviseDefinition(key, {
        source: 'graphql', description, graphql: operation,
        mongoQuery: null, queryParams: null, resultObjectMapping: null, collectionName: null,
      }, reviewed)));
      assert.equal(attempts.filter(Boolean).length, 1);
      const updated = await queries.findByKey(key);
      assert.ok(updated);
      assert.equal(updated.source, 'graphql');
      assert.equal(updated.collectionName ?? null, null);
      const restored = await queries.reviseDefinition(key, { ...database, source: 'database', graphql: null }, updated);
      assert.equal(restored?.graphql ?? null, null);
      assert.equal(restored?.collectionName, 'record');
    });
  });
}
