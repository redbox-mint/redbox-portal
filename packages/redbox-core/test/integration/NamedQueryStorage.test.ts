import { strict as assert } from 'node:assert';
import { ObjectId } from 'mongodb';
import { initializePersistence, cleanupPersistence } from '../../src/persistence/runtime.js';
import { getIdentityRepositories, initializeIdentityPersistence } from '../../src/persistence/identity/runtime.js';
import { executeNamedQuery } from '../../src/persistence/reference/NamedQueryExecution.js';
import { ensureReferencePersistenceIndexes } from '../../src/persistence/reference/preflight.js';
import { initializeReferencePersistence, getReferenceRepositories } from '../../src/persistence/reference/runtime.js';

for (const [provider, url] of [
  ['MongoDB', process.env.PERSISTENCE_TEST_MONGO_URL],
  ['PostgreSQL', process.env.REDBOX_PRISMA_POSTGRESQL_TEST_URL],
] as const) {
  (url ? describe : describe.skip)(provider + ' user named queries', function () {
    this.timeout(30000);
    const app = {
      config: {
        datastores: provider === 'PostgreSQL' ? { postgresql: { url, groups: ['identity'] } } : { mongodb: { url } },
      },
      log: { warn() {} },
    };
    const tenant = new ObjectId().toHexString();
    const query = (expression: Record<string, unknown>, target = 'user') =>
      executeNamedQuery(app, { target, tenant, expression, start: 0, select: ['id'] });
    const roleId = new ObjectId().toHexString();
    const userId = new ObjectId().toHexString();

    before(async () => {
      if (provider === 'MongoDB') await initializePersistence(app);
      await initializeIdentityPersistence(app);
      const repo = getIdentityRepositories(app);
      await repo.create('role', { id: roleId, name: 'Ada Readers', branding: tenant });
      await repo.create('user', {
        id: userId,
        username: userId,
        name: 'Dr Ada.Lovelace',
        email: userId + '@test.invalid',
        type: 'local',
        roles: [roleId],
      });
    });
    after(async () => {
      try {
        const repo = getIdentityRepositories(app);
        await repo.removeMemberships('user', userId, [roleId]);
        await repo.remove('user', { id: userId });
        await repo.remove('role', { id: roleId });
      } finally {
        await cleanupPersistence(app);
      }
    });

    it('matches partial user names case-insensitively within the tenant', async () => {
      const expression = { name: { contains: 'aDa' } };
      const hit = { total: 1, records: [{ id: userId }] };
      assert.deepEqual(await query(expression), hit);
      assert.deepEqual(
        await query({
          and: [{ name: { startsWith: 'dR aDA.' } }, { or: [{ name: { endsWith: 'LACE' } }, { name: 'other' }] }],
        }),
        hit
      );
      const other = new ObjectId().toHexString();
      assert.deepEqual(await executeNamedQuery(app, { target: 'user', tenant: other, expression, start: 0 }), {
        total: 0,
        records: [],
      });
    });

    it('keeps text literal and leaves equality, role queries and ordinary user reads case-sensitive', async () => {
      assert.equal((await query({ name: { contains: 'Ada.*' } })).total, 0);
      assert.equal((await query({ name: 'dr ada.lovelace' })).total, 0);
      assert.equal((await query({ name: { contains: 'aDa' } }, 'role')).total, 0);
      assert.deepEqual(await getIdentityRepositories(app).list('user', { id: userId, name: { contains: 'aDa' } }), []);
    });
  });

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
      const attempts = await Promise.all(
        ['a', 'b'].map(description =>
          queries.reviseDefinition(
            key,
            {
              source: 'graphql',
              description,
              graphql: operation,
              mongoQuery: null,
              queryParams: null,
              resultObjectMapping: null,
              collectionName: null,
            },
            reviewed
          )
        )
      );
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
