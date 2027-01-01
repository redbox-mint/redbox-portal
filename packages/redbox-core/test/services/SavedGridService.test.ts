import assert from 'node:assert/strict';
import { SavedGrids, type SavedGridDependencies, type SavedGridRow } from '../../src/services/SavedGridService.js';
import { InvalidReadSchemaScopeError } from '../../src/record-graphql/schema-scope.js';
import { savedGridContext, savedGridFailure } from '../../src/http/actions/savedGrids.js';
import {
  explorerRecordType,
  publishedExplorations,
  namedQueryExplorerSources,
  validateExplorerReference,
} from '../../src/services/named-query/explorer-links.js';
import { referenceRepositories } from '../../src/persistence/reference/PrismaReferenceRepositories.js';

const actor = {
  id: 'admin',
  username: 'admin',
  name: 'Administrator',
  roles: [{ id: 'admin-role', name: 'Admin', brandId: 'brand' }],
};
const request = {
  context: { brand: { id: 'brand' }, actor, portal: 'one' },
  session: { passport: { user: 'admin' }, branding: 'ignored', portal: 'ignored' },
  headers: { 'x-redbox-api-version': '2.0' },
  params: {},
  query: {},
};
const { scope, caller } = savedGridContext(request);
const id = '0123456789abcdef01234567';
const visual = {
  version: 1,
  name: 'Titles',
  recordType: 'plan',
  columns: ['title'],
  filters: [],
  sort: null,
  pageSize: 25,
};
const raw = {
  version: 1 as const,
  mode: 'graphql' as const,
  name: 'Raw',
  document:
    'query Explore($type: String!, $cursor: String) { records(recordType: $type, after: $cursor) { nodes { oid } } }',
  variables: { type: 'plan', cursor: null },
  resultPath: ['records', 'nodes'],
};
const grid: SavedGridRow = { ...scope, id, revision: 2, definition: raw };
const unexpected = async (): Promise<never> => {
  throw new Error('unexpected write or read');
};

const link = (portal: string) => ({
  source: 'graphql' as const,
  graphql: {
    document: raw.document,
    variables: {},
    resultPath: raw.resultPath,
    provenance: { explorerId: id, explorerPortal: portal, explorerRevision: 1 },
  },
});

function fixture() {
  const field = {
    id: 'title',
    scalarType: 'STRING',
    selectable: true,
    repeating: true,
    cardinality: 'LIST',
    filterable: true,
    availableInAllVariants: true,
    operators: ['IPREFIX', 'EQ'],
    sortable: true,
  };
  const input: SavedGridDependencies = {
    get catalogue(): SavedGridDependencies['catalogue'] {
      throw new Error('Unexpected catalogue access');
    },
    recordTypes: { plan: { packageType: 'plan', labels: { name: 'Plan', namePlural: 'Plans' } } },
    graphql: {
      execute: async () => ({ status: 200, data: { data: { recordFields: { fields: [field] } } } }),
      describeReadSchema: async () => 'type Query { record: String }',
    },
    repository: {
      list: async () => [grid],
      findByIds: async () => [grid],
      create: async (tenant, values) => ({ ...tenant, ...values, id, revision: 1 }),
      update: async () => null,
      remove: async () => false,
    },
    publications: async () => [],
    warn: () => {},
  };
  return { input, service: new SavedGrids(input), field };
}

describe('Saved grid contracts', () => {
  it('derives scope from the route and requires its Admin role and matching browser session', () => {
    assert.deepEqual(scope, { brandId: 'brand', portal: 'one' });
    for (const invalid of [
      { ...request, session: undefined },
      { ...request, session: { passport: { user: 'other' } } },
      { ...request, headers: { authorization: 'Bearer ignored' } },
      { ...request, context: { ...request.context, brand: { id: 'other' } } },
      { ...request, context: { ...request.context, actor: { ...actor, roles: [] } } },
    ])
      assert.throws(() => savedGridContext(invalid), { status: 403, code: 'auth-required' });
    const failure = savedGridFailure(request, new Error('private details'));
    assert.equal(failure.status, 500);
    assert.equal(failure.headers['Cache-Control'], 'no-store');
    assert(!JSON.stringify(failure).includes('private details'));
  });

  it('validates raw reads in the caller context and refuses stored cursors and excess variable depth', async () => {
    const { service, input } = fixture();
    let reads = 0;
    input.graphql.execute = async (user, body) => {
      reads++;
      assert.equal(user, caller);
      assert.deepEqual(body, { query: raw.document, variables: raw.variables });
      return { status: 200, data: { data: { records: { nodes: [] } } } };
    };
    const saved = await service.create(scope, raw, caller);
    assert.deepEqual(saved.updatedBy, { username: 'admin', displayName: 'Administrator' });
    assert.equal(explorerRecordType(raw), 'plan');
    assert.equal(
      explorerRecordType({
        ...raw,
        document: '{a: records(recordType:"a"){nodes{oid}} b: records(recordType:"b"){nodes{oid}}}',
      }),
      null
    );
    for (const invalid of [
      { ...raw, variables: { cursor: 'old' } },
      { ...raw, document: raw.document.replace('$cursor: String', '$cursor: String = "old"') },
      { ...raw, document: raw.document.replace('after: $cursor', 'after: "old"') },
    ])
      await assert.rejects(service.create(scope, invalid, caller), { code: 'invalid-document' });
    let nested: unknown = 'leaf';
    for (let i = 0; i < 31; i++) nested = [nested];
    await assert.rejects(service.update(scope, id, 1, { ...raw, variables: { nested } }, caller), {
      code: 'invalid-definition',
    });
    assert.equal(reads, 1);
    input.graphql.execute = async () => ({ status: 200, data: { errors: [{ message: 'rejected' }] } });
    await assert.rejects(service.create(scope, raw, caller), { code: 'invalid-document' });
    input.graphql.execute = async () => ({ status: 403, data: {} });
    await assert.rejects(service.create(scope, raw, caller), { code: 'auth-required' });
  });

  it('rejects binding drift and malformed prefix operands on create and update', async () => {
    const { service, field } = fixture();
    const binding = { fieldId: field.id, expectedCardinality: 'LIST', expectedScalarType: 'STRING' };
    const filter = { ...binding, operator: 'iprefix', values: ['ALP'] };
    const sort = { ...binding, direction: 'asc' };
    const input = { ...visual, filters: [filter], sort };
    const saved = await service.create(scope, input, caller);
    assert(saved.mode !== 'graphql');
    assert.deepEqual(saved.filters, [filter]);
    for (const value of ['', '\ud800', '😀'.repeat(65)])
      await assert.rejects(service.create(scope, { ...input, filters: [{ ...filter, values: [value] }] }, caller), {
        code: 'invalid-definition',
      });
    field.cardinality = 'SCALAR';
    field.repeating = false;
    await assert.rejects(service.update(scope, id, 1, input, caller), { code: 'sort-cardinality-changed' });
    await assert.rejects(service.update(scope, id, 1, { ...input, sort: null }, caller), {
      code: 'filter-cardinality-changed',
    });
    field.scalarType = 'NUMBER';
    await assert.rejects(
      service.create(
        scope,
        { ...visual, sort: { fieldId: field.id, direction: 'desc', expectedScalarType: 'STRING' } },
        caller
      ),
      { code: 'sort-type-changed' }
    );
    field.selectable = false;
    await assert.rejects(service.create(scope, visual, caller), { code: 'schema-changed' });
  });

  it('bounds schema output and distinguishes invalid discovery scopes from outages', async () => {
    const { service, input } = fixture();
    input.graphql.describeReadSchema = async () => {
      throw new InvalidReadSchemaScopeError();
    };
    await assert.rejects(service.schema(caller), { status: 400, code: 'invalid-definition' });
    input.graphql.describeReadSchema = async () => 'x'.repeat(262145);
    await assert.rejects(service.schema(caller), { status: 503, code: 'schema-unavailable' });
  });

  it('applies literal search and mode before taking a 100-row page with a stable continuation', async () => {
    const { input } = fixture();
    const repository = referenceRepositories({
      find: unexpected,
      create: unexpected,
      update: unexpected,
      delete: unexpected,
      list: async (collection, where, page) => {
        assert.equal(collection, 'savedgrid');
        const literal = { $regex: 'A\\[B\\]', $options: 'i' };
        assert.deepEqual(where, {
          ...scope,
          _id: { $gt: id },
          'definition.mode': { $ne: 'graphql' },
          $or: [{ 'definition.name': literal }, { 'definition.recordType': literal }],
        });
        assert.deepEqual(page, { sort: { _id: 1 }, rows: 101 });
        return Array.from({ length: 101 }, (_, index) => ({
          ...scope,
          _id: 'f'.repeat(20) + String(index).padStart(4, '0'),
          definition: visual,
          revision: 1,
        }));
      },
    }).savedGrids;
    input.repository.list = repository.list.bind(repository);
    const service = new SavedGrids(input);
    const page = await service.list(scope, id, { q: ' A[B] ', mode: 'visual' });
    assert.equal(page.grids.length, 100);
    assert.equal(page.next, page.grids[99].id);
    await assert.rejects(service.list(scope, 'invalid'), { status: 400 });
  });

  it('tracks publication revisions, scopes links to one portal and preserves unchanged provenance after deletion', async () => {
    const { service, input } = fixture();
    const current = link('one'),
      other = link('two');
    input.publications = async brandId => {
      assert.equal(brandId, scope.brandId);
      return [current, other].map((row, index) => ({ name: 'plan' + index, graphql: JSON.stringify(row.graphql) }));
    };
    assert.deepEqual((await publishedExplorations(service, scope, [grid]))[0].publishedAs, [
      { name: 'plan0', publishedRevision: 1, changedSincePublished: true },
    ]);
    let reads = 0;
    input.repository.findByIds = async (where, ids) => {
      reads++;
      assert.deepEqual(where, scope);
      assert.deepEqual(ids, [id]);
      return [grid];
    };
    const rows = await namedQueryExplorerSources(service, scope, [current, current, other]);
    assert.equal(reads, 1);
    assert.equal(rows[0].sourceSavedQuery?.recordTypeLabel, 'Plan');
    assert.equal(rows[2].sourceSavedQuery, null);
    await assert.rejects(validateExplorerReference(service, current, caller), { status: 409 });
    await assert.rejects(validateExplorerReference(service, other, caller), { status: 403 });
    input.repository.findByIds = async () => [];
    await assert.rejects(validateExplorerReference(service, current, caller), { status: 404 });
    await validateExplorerReference(service, current, caller, {
      source: 'graphql',
      graphql: JSON.stringify(current.graphql),
    });
    const [deleted] = await namedQueryExplorerSources(service, scope, [current]);
    assert(deleted.sourceSavedQuery?.missing);
  });
});
