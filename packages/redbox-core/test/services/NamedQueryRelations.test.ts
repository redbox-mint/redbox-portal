import assert from 'node:assert/strict';
import { namedQueryFixture } from './namedQueryFixture.js';
import { BrandingModel } from '../../src/model/storage/BrandingModel.js';
import type { NamedQueryRequest } from '../../src/persistence/reference/NamedQueryExecution.js';
import { RelatedRecordFilter } from '../../src/queries/NamedQueries.js';

describe('Named query declared relations', () => {
  const brand = Object.assign(new BrandingModel(), { id: 'one', name: 'default' });
  const actor = {
    username: 'reader',
    roles: [
      { name: 'Member', branding: { id: 'one' } },
      { name: 'Unrelated', branding: 'two' },
    ],
  };
  const filter = Object.assign(new RelatedRecordFilter(), {
    rootRecordType: 'project',
    relationId: 'people',
    mongoQuery: { 'metadata.active': true },
  });
  function fixture(sources: Record<string, unknown>[]) {
    const calls: NamedQueryRequest[] = [];
    const service = namedQueryFixture({
      async relations(resolved, type) {
        assert.equal(resolved.id, brand.id);
        assert.equal(type, 'project');
        return [
          {
            id: 'people',
            localField: 'redboxOid',
            foreignField: 'metadata.projects.id',
            recordType: 'person',
            direction: 'inbound',
            cardinality: 'many',
          },
        ];
      },
      async execute(request) {
        calls.push(request);
        return { total: 0, records: calls.length === 1 ? sources : [] };
      },
    });
    return {
      calls,
      query: (user: unknown, clause = filter) =>
        service.performNamedQuery(
          'metaMetadata.brandId',
          {},
          'record',
          {},
          {},
          {},
          brand,
          0,
          10,
          user,
          undefined,
          false,
          [clause]
        ),
    };
  }

  it('restricts both reads by brand and actor and deduplicates nested references', async () => {
    const { calls, query } = fixture([{ metadata: { projects: [{ id: 'project-1' }, { id: 'project-1' }] } }]);
    await query(actor);
    assert.equal(calls.length, 2);
    for (const request of calls) {
      assert.equal(request.tenant, brand.id);
      const match = (request.expression.$and as Record<string, unknown>[]).find(clause => '$or' in clause);
      assert.deepEqual(match?.$or, [
        { 'authorization.view': 'reader' },
        { 'authorization.edit': 'reader' },
        { 'authorization.viewRoles': { $in: ['Member'] } },
        { 'authorization.editRoles': { $in: ['Member'] } },
      ]);
    }
    assert.equal(calls[0].rows, 1001);
    assert.deepEqual((calls[1].expression.$and as unknown[]).at(-1), { redboxOid: { $in: ['project-1'] } });
    assert.deepEqual(calls[1].sort, [{ redboxOid: 'ASC' }]);
  });
  it('rejects a missing actor, undeclared relation or oversized join before reading root records', async () => {
    const { calls, query } = fixture(Array.from({ length: 1001 }, () => ({})));
    await assert.rejects(query(undefined), /authenticated/);
    await assert.rejects(
      query(actor, Object.assign(new RelatedRecordFilter(), filter, { relationId: 'missing' })),
      /Unknown declared relation/
    );
    assert.equal(calls.length, 0);
    await assert.rejects(query(actor), /limit exceeded/);
    assert.equal(calls.length, 1);
  });
});
