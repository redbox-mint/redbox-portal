import { createRecordYoga } from '../../src/record-graphql/schema';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { MongoClient, ObjectId } from 'mongodb';
import * as sinon from 'sinon';
import { Services } from '../../src/services/NamedQueryService';
import { NamedQueryDefinitionError } from '../../src/services/named-query/definition';
import { createMockSails, setupServiceTestGlobals, cleanupServiceTestGlobals } from './testHelper';

describe('named query source Mongo persistence', function () {
  this.timeout(30_000);
  const databaseName = `named_query_sources_${randomUUID().replace(/-/g, '')}`;
  const brand = { id: '0123456789abcdef01234567', name: 'source-test', css: '', roles: [] };
  const database = {
    collectionName: 'record',
    mongoQuery: { 'metadata.fixture': true },
    queryParams: {},
    resultObjectMapping: {},
  };
  const graphql = {
    source: 'graphql',
    description: 'Stale schema remains editable',
    graphql: {
      document:
        'query Lookup($search: String = "rdmp") { records(recordType: $search) { nodes { oid workflowStep } } }',
      operationName: 'Lookup',
      variables: {
        search: {
          ownership: 'consumer',
          parameter: 'search',
          inputType: 'String',
          required: false,
          defaultValue: null,
        },
      },
      resultPath: ['records', 'nodes'],
      mappings: { oid: ['oid'], title: ['workflowStep'] },
    },
  };
  const caller = { brand, portal: 'rdmp', user: { username: 'author' }, roles: [] };
  const schema = createRecordYoga([], { getRecord: async () => null, hasViewAccess: () => false }).schema;
  let service: Services.NamedQueryService;
  let usage: sinon.SinonStub;
  let client: MongoClient | undefined;
  let url: string;
  let bootstrapRoot: string | undefined;
  const mockSails = createMockSails();

  async function start() {
    client = await new MongoClient(url).connect();
    const { createCorePrismaClient } = require('../../src/persistence/prisma/client');
    const { prismaReferenceRepositories } = require('../../src/persistence/reference/PrismaReferenceRepositories');
    const refs = prismaReferenceRepositories(createCorePrismaClient(client!, databaseName));
    require('../../src/persistence/reference/runtime').getReferenceRepositories.callsFake(() => refs);
    service = new Services.NamedQueryService();
    usage = sinon.stub(service, 'getUsage').resolves({});
  }
  async function stop() {
    await client?.close();
  }
  before(async function () {
    const server = process.env.NAMED_QUERY_TEST_MONGO_URL;
    if (!server) this.skip();
    const parsed = new URL(server);
    parsed.pathname = `/${databaseName}`;
    url = parsed.toString();
    setupServiceTestGlobals(mockSails);
    Reflect.set(globalThis, 'RecordGraphqlService', {
      getReadSchema: async () => schema,
      getBootstrapReadSchema: async () => schema,
    });
    await start();
  });
  after(async () => {
    if (client) {
      await client.db(databaseName).dropDatabase();
      await client.close();
    }
    if (bootstrapRoot) await fs.rm(bootstrapRoot, { recursive: true, force: true });
    cleanupServiceTestGlobals();
    Reflect.deleteProperty(globalThis, 'RecordGraphqlService');
    sinon.restore();
  });

  it('pages mixed-case literal name matches through the active user named query', async () => {
    const { createCorePrismaClient }: typeof import('../../src/persistence/prisma/client') = require('../../src/persistence/prisma/client');
    const { prismaIdentityRepositories }: typeof import('../../src/persistence/identity/PrismaIdentityRepositories') = require('../../src/persistence/identity/PrismaIdentityRepositories');
    const repo = prismaIdentityRepositories(createCorePrismaClient(client!, databaseName),
      async () => undefined, async () => brand);
    const binding = sinon.stub(require('../../src/persistence/identity/runtime'), 'getIdentityRepositories').returns(repo);
    const users = client!.db(databaseName).collection('user');
    const docs = ['A.MIX*', 'B.mix*', 'C.Mix*', 'DxMix'].map((name, rank) => ({
      _id: new ObjectId(), name, type: 'local', username: randomUUID(), email: randomUUID(),
      additionalAttributes: { rank },
    }));
    const ids = docs.map(row => row._id.toHexString());
    try {
      const role = await repo.create('role', { name: randomUUID(), branding: brand.id });
      await users.insertMany(docs);
      await repo.addMemberships('role', role.id!, [ids[0], ids[3]]);
      await repo.create('userlink', {
        primaryUserId: ids[0], primaryUsername: docs[0].username,
        secondaryUserId: ids[1], secondaryUsername: docs[1].username,
        brandId: brand.id, status: 'active', createdBy: ids[0],
      });
      for (const sort of [[{ name: 'ASC' }], [{ 'additionalAttributes.rank': 'DESC' }]] as const) {
        const expected = 'name' in sort[0] ? docs.slice(0, 2) : docs.slice(0, 2).reverse();
        for (const start of [0, 1, 2]) {
          const page = await service.performNamedQuery('', {}, 'user', { name: null },
            { search: { path: 'name', type: 'string', queryType: 'contains', whenUndefined: 'ignore' } },
            { search: '.mIx*' }, brand, start, 1, undefined, [...sort]);
          assert.equal(page.summary.numFound, 2);
          assert.equal(page.summary.start, start);
          assert.deepEqual(page.records.map(row => Reflect.get(Object(row.metadata), 'name')),
            expected.slice(start, start + 1).map(row => row.name));
        }
        assert.equal((await repo.list('user', { name: { contains: '.mIx*' } }, { sort })).length, 0);
      }
    } finally {
      binding.restore();
    }
  });

  it('persists both sources, preserves legacy bytes, reloads after client restart and clears replaced source fields', async () => {
    await service.create(brand, 'legacy', database);
    await service.create(brand, 'explicit', { ...database, source: 'database' });
    await service.create(brand, 'graphql', graphql, caller);
    const before = await client!.db(databaseName).collection('namedquery').findOne({ key: `${brand.id}_legacy` });
    assert.ok(before);
    assert.equal(before.source, null);
    // Existing rows predate the source attribute entirely. A normal edit/save
    // must not backfill even a nullable discriminator into those Mongo records.
    assert.ok(client);
    const storedQueries = client.db(databaseName).collection('namedquery');
    await storedQueries.updateOne({ key: `${brand.id}_legacy` }, { $unset: { source: '' } });
    const rawBefore = await storedQueries.findOne({ key: `${brand.id}_legacy` });
    assert.ok(rawBefore);
    assert.equal(Object.hasOwn(rawBefore, 'source'), false);
    await service.update(brand, 'legacy', await service.getNamedQueryConfig(brand, 'legacy'));
    const rawAfter = await storedQueries.findOne({ key: `${brand.id}_legacy` });
    assert.ok(rawAfter);
    assert.equal(Object.hasOwn(rawAfter, 'source'), false);
    const after = await client!.db(databaseName).collection('namedquery').findOne({ key: `${brand.id}_legacy` });
    for (const field of ['mongoQuery', 'queryParams', 'resultObjectMapping', 'sort', 'relatedRecordFilters'] as const)
      assert.equal(after?.[field], before[field]);
    await stop();
    await start();
    const reloaded = await service.getNamedQueryConfig(brand, 'graphql');
    assert.ok(reloaded?.source === 'graphql');
    assert.deepEqual(reloaded.graphql, graphql.graphql);
    assert.equal(reloaded.branding, brand.id);
    assert.equal((await service.getNamedQueryConfig(brand, 'explicit'))?.source, 'database');
    const legacy = await service.getNamedQueryConfig(brand, 'legacy');
    assert.ok(legacy?.source !== 'graphql');
    assert.equal(legacy?.source, undefined);
    const renamed = { ...graphql, graphql: { ...graphql.graphql,
      operationName: 'Changed', document: graphql.graphql.document.replace('query Lookup', 'query Changed'),
    } };
    await service.update(brand, 'graphql', renamed, caller,
      (await service.reviewUpdate(brand, 'graphql', renamed, caller)).confirmation);
    await service.update(brand, 'explicit', graphql, caller, (await service.reviewUpdate(brand, 'explicit', graphql, caller)).confirmation);
    await service.update(brand, 'explicit', database, undefined, (await service.reviewUpdate(brand, 'explicit', database)).confirmation);
    assert.equal((await client!.db(databaseName).collection('namedquery').findOne({ key: `${brand.id}_explicit` }))?.graphql, null);
    assert.equal((await service.getNamedQueryConfig(brand, 'explicit'))?.source, undefined);
  });

  it('keeps database create requirements after making storage fields source-specific', async () => {
    await assert.rejects(
      service.create(brand, 'incompleteDb', { collectionName: 'record' }),
      /required for a database named query/
    );
    await assert.rejects(
      service.update(brand, 'graphql', { collectionName: 'record' }),
      /Invalid named query definition/
    );
  });

  it('requires a complete replacement to repair an unknown source and clears inactive execution fields', async () => {
    assert.ok(client);
    const storedQueries = client.db(databaseName).collection('namedquery');
    const name = 'repairUnknownSource';
    const key = `${brand.id}_${name}`;
    await storedQueries.insertOne({
      key, name, branding: new ObjectId(brand.id), source: 'retired-engine',
      mongoQuery: '{"stale":true}', queryParams: '{"stale":{}}',
      resultObjectMapping: '{"stale":"stale"}', graphql: '{"stale":true}',
    });
    await assert.rejects(
      service.update(brand, name, { source: 'database', collectionName: 'record' }),
      NamedQueryDefinitionError
    );
    assert.equal((await storedQueries.findOne({ key }))?.source, 'retired-engine');
    await service.update(brand, name, database, undefined, (await service.reviewUpdate(brand, name, database)).confirmation);
    const repaired = await storedQueries.findOne({ key });
    assert.equal(repaired?.source, null);
    assert.equal(repaired?.graphql, null);
    assert.deepEqual(JSON.parse(repaired?.mongoQuery), database.mongoQuery);
    assert.deepEqual(JSON.parse(repaired?.queryParams), database.queryParams);
    assert.deepEqual(JSON.parse(repaired?.resultObjectMapping), database.resultObjectMapping);
    const listed = (await service.list(brand)).find(item => item.name === name);
    assert.ok(listed && !('valid' in listed));
    assert.ok(await service.getNamedQueryConfig(brand, name));
  });

  it('lists a natively inserted unknown source safely alongside valid rows and permits deletion without execution', async () => {
    await service.create(brand, 'catalogueDatabase', database);
    await service.create(brand, 'catalogueGraphql', graphql, caller);
    assert.ok(client);
    const storedQueries = client.db(databaseName).collection('namedquery');
    const name = 'nativeUnknownSource';
    const key = `${brand.id}_${name}`;
    // Bypass Waterline's source enum, as an old/newer installation or manual
    // import can. A catalogue read must not let this one row hide the brand.
    await storedQueries.insertOne({
      key,
      name,
      branding: new ObjectId(brand.id),
      source: 'retired-engine',
      mongoQuery: '{"private":"must not be copied into recovery diagnostics"}',
      graphql: '{"document":"must not be copied into recovery diagnostics"}',
    });
    const list = await service.list(brand);
    assert.ok(list.some(item => item.name === 'catalogueDatabase' && item.source === undefined));
    assert.ok(list.some(item => item.name === 'catalogueGraphql' && item.source === 'graphql'));
    const invalid = list.find(item => item.name === name);
    assert.ok(invalid && 'valid' in invalid && invalid.valid === false);
    assert.deepEqual(invalid, {
      name,
      source: 'retired-engine',
      valid: false,
      diagnostics: [
        {
          code: 'INVALID_NAMED_QUERY_SOURCE',
          severity: 'error',
          capability: 'definition',
          field: 'source',
          reason: 'The saved named query has an unsupported source.',
          line: 0,
          column: 0,
        },
      ],
    });
    const execute = sinon.spy(service, 'performNamedQuery');
    // Only usage discovery is stubbed; deletion still uses real Waterline/Mongo
    // and must retain its existing in-use protection for all sources.
    usage.resetHistory();
    try {
      await assert.rejects(service.getNamedQueryConfig(brand, name), NamedQueryDefinitionError);
      await assert.rejects(service.performNamedQueryFromConfig(invalid, {}, brand, 0, 25), NamedQueryDefinitionError);
      await assert.rejects(
        service.performNamedQueryFromConfigResults(invalid, {}, brand, name),
        NamedQueryDefinitionError
      );
      assert.equal(execute.called, false);
      await service.delete(brand, name);
      assert.equal(usage.calledOnceWithExactly(brand), true);
    } finally {
      execute.restore();
    }
    assert.equal(await storedQueries.findOne({ key }), null);
    const remaining = await service.list(brand);
    assert.ok(remaining.some(item => item.name === 'catalogueDatabase'));
    assert.ok(remaining.some(item => item.name === 'catalogueGraphql'));
    assert.equal(
      remaining.some(item => item.name === name),
      false
    );
  });

  it('bootstraps valid sources despite invalid neighbours and recovers them after another restart', async () => {
    bootstrapRoot = await fs.mkdtemp(path.resolve('.tmp-t03-mongo-bootstrap-'));
    await fs.mkdir(path.join(bootstrapRoot, 'namedqueries'));
    const fixtures = {
      importedDb: database,
      importedGql: graphql,
      invalidSource: { ...database, source: 'unknown' },
      contradictory: { ...graphql, mongoQuery: {} },
    };
    for (const [name, value] of Object.entries(fixtures))
      await fs.writeFile(path.join(bootstrapRoot, 'namedqueries', `${name}.json`), JSON.stringify(value));
    mockSails.config.bootstrap = { bootstrapDataPath: bootstrapRoot };
    await service.bootstrapData(brand);
    assert.equal(mockSails.log.error.callCount, 2);
    await stop();
    await start();
    const list = await service.list(brand);
    assert.ok(list.some(item => item.name === 'importedDb' && item.source !== 'graphql'));
    assert.ok(list.some(item => item.name === 'importedGql' && item.source === 'graphql'));
    assert.equal(await service.getNamedQueryConfig(brand, 'invalidSource'), null);
    assert.equal(await service.getNamedQueryConfig(brand, 'contradictory'), null);
    await service.bootstrapData(brand);
    const imported = await service.getNamedQueryConfig(brand, 'importedGql');
    assert.ok(imported?.source === 'graphql');
    assert.deepEqual(imported.graphql, graphql.graphql);
  });
});
