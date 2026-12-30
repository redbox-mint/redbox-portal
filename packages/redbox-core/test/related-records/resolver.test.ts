import assert from 'node:assert/strict';
import sinon from 'sinon';
import lodash from 'lodash';
const { cloneDeep } = lodash;
import { createRelatedRecordsFixtures } from '../fixtures/related-records.fixtures.js';
import {
  resolveRelatedMetadata,
  RELATED_RESOLUTION_LIMITS,
  RequiredRelatedMetadataError,
  UnsupportedCalculatedSource,
  type RelatedResolverDependencies,
} from '../../src/related-records/resolver.js';
import { normalizeRelatedReferences } from '../../src/related-records/references.js';
import { projectRelatedMetadata } from '../../src/related-records/projection.js';
import { relatedOutputBytes } from '../../src/related-records/output-size.js';
import type { RelatedRecordReadContext } from '../../src/related-records/types.js';
import type { RecordModel } from '../../src/model/index.js';
import type { RecordRelation } from '../../src/config/recordtype.config.js';

const asRecord = (value: unknown) => value as RecordModel;
describe('related output byte accounting', () => {
  it('counts serialized UTF-8, escaped keys/values, repeated objects and array holes exactly', () => {
    const shared = { value: 'é\n\u0000"\\', absent: undefined };
    const values = [
      {},
      [],
      { first: shared, second: shared },
      [null, undefined, NaN, Infinity, true],
      { 'é"': shared, date: new Date('2026-01-01T00:00:00Z') },
      [Object('escaped\ntext'), Object(7), Object(false)],
      Object.assign([], { length: 5 }),
    ];
    for (const value of values) {
      const bytes = Buffer.byteLength(JSON.stringify(value));
      assert.equal(relatedOutputBytes(value, bytes), bytes);
      assert.throws(() => relatedOutputBytes(value, bytes - 1), RangeError);
    }
  });
  it('detaches overlapping projection paths without mutating borrowed ancestors', () => {
    const nested = Object.freeze({ title: 'Current', hidden: 'Retained' });
    const metadata = Object.freeze({ nested });
    const projection = projectRelatedMetadata(metadata, ['/nested', '/nested/title']);
    assert.deepEqual(projection.metadata, metadata);
    assert.notEqual(projection.metadata.nested, nested);
  });
});

describe('shared related metadata resolver', () => {
  let fixture: ReturnType<typeof createRelatedRecordsFixtures>;
  let context: RelatedRecordReadContext;
  let relations: RecordRelation[];
  let dependencies: RelatedResolverDependencies;
  let getMeta: sinon.SinonStub;
  const request: import('@researchdatabox/sails-ng-common').RelatedMetadataRequest = {
    relations: [{ relationId: 'primary-activity' }],
  };
  const run = (root?: unknown, selected = request) =>
    resolveRelatedMetadata(asRecord(root ?? fixture.root), context, selected, dependencies);
  beforeEach(() => {
    fixture = createRelatedRecordsFixtures();
    context = { brand: { id: fixture.tenants.primary } as never, user: fixture.users.reader as never, audience: 'api' };
    relations = fixture.relations.map(relation => ({
      ...relation,
      resolution: { metadataFields: ['/title'] },
    })) as RecordRelation[];
    getMeta = sinon
      .stub()
      .callsFake(async oid => cloneDeep(fixture.activeRecords.find(record => record.redboxOid === oid)));
    dependencies = {
      storage: { getMeta },
      relations: async () => relations,
      authorizeRoot: async () => true,
      canRead: record => record.authorization.view.includes(fixture.users.reader.username),
      sourceMetadata: async record => record.metadata,
    };
  });
  it('uses unsaved candidate references, returns detached minimal envelopes and does not mutate or save', async () => {
    const candidate = cloneDeep(fixture.root);
    candidate.metadata.primaryActivity = fixture.ids.activityB;
    Object.assign(candidate, { relatedMetadata: { stale: { metadata: 'untrusted' } } });
    const before = cloneDeep(candidate);
    const result = await run(candidate);
    assert.equal(result['primary-activity'].records[0].metadata.title, 'Activity B');
    assert.deepEqual(candidate, before);
    assert.deepEqual(Object.keys(result['primary-activity'].records[0]).sort(), [
      'metaMetadata',
      'metadata',
      'redboxOid',
      'revision',
    ]);
    assert.equal(getMeta.callCount, 1);
    assert.equal(getMeta.firstCall.args[0], fixture.ids.activityB);
  });
  it('deduplicates reads across relations and preserves first reference order', async () => {
    relations[0].cardinality = 'many';
    relations[0].oidProperty = 'oid';
    relations[1].oidProperty = 'oid';
    const candidate = {
      ...fixture.root,
      metadata: { primaryActivity: fixture.references.array, supportingActivities: fixture.references.array },
    };
    const result = await run(candidate, { relations: relations.map(relation => ({ relationId: relation.id! })) });
    for (const entry of Object.values(result))
      assert.deepEqual(
        entry.records.map(record => record.redboxOid),
        fixture.references.expectedOrder
      );
    assert.equal(getMeta.callCount, 2);
  });
  it('fetches current source data on each operation', async () => {
    assert.equal((await run())['primary-activity'].records[0].metadata.title, 'Activity A');
    fixture.activityA.metadata.title = 'Changed';
    assert.equal((await run())['primary-activity'].records[0].metadata.title, 'Changed');
  });
  for (const shape of ['denied', 'missing', 'deleted', 'crossTenant'] as const)
    it(`returns the identical safe unavailable result for ${shape}`, async () => {
      fixture.root.metadata.primaryActivity = fixture.ids[shape];
      assert.deepEqual((await run())['primary-activity'], {
        status: 'unavailable',
        records: [],
        issues: [{ code: 'unavailable', referenceIndex: 0 }],
      });
    });
  it('never grants source read access from service audience or service identity alone', async () => {
    context = { ...context, audience: 'service', serviceId: 'email' };
    fixture.root.metadata.primaryActivity = fixture.ids.denied;
    assert.equal((await run())['primary-activity'].status, 'unavailable');
  });

  it('does not expose wrong-type sources', async () => {
    fixture.activityA.metaMetadata.type = 'different';
    assert.equal((await run())['primary-activity'].status, 'unavailable');
  });
  it('reports partial results without inaccessible identifiers', async () => {
    relations[0].cardinality = 'many';
    const result = await run({
      ...fixture.root,
      metadata: { primaryActivity: [fixture.ids.activityA, fixture.ids.denied] },
    });
    assert.equal(result['primary-activity'].status, 'partial');
    assert.ok(!JSON.stringify(result).includes(fixture.ids.denied));
  });
  it('correlates unavailable direct references with every original position after normalization', async () => {
    relations[0].cardinality = 'many';
    relations[0].oidProperty = 'nested.oid';
    const references = [
      null,
      ` ${fixture.ids.denied} `,
      fixture.ids.activityB,
      '',
      { nested: { oid: fixture.ids.missing } },
      fixture.ids.denied,
      ' ',
      fixture.ids.activityA,
    ];
    const result = await run({ ...fixture.root, metadata: { primaryActivity: references } });
    const entry = result['primary-activity'];
    assert.equal(entry.status, 'partial');
    assert.deepEqual(
      entry.records.map(record => record.redboxOid),
      [fixture.ids.activityB, fixture.ids.activityA]
    );
    assert.deepEqual(entry.issues, [
      { code: 'unavailable', referenceIndex: 1 },
      { code: 'unavailable', referenceIndex: 4 },
      { code: 'unavailable', referenceIndex: 5 },
    ]);
    assert.equal(getMeta.callCount, 4); // Duplicate unavailable references still share a read.
    assert.ok(!JSON.stringify(result).includes(fixture.ids.denied));
    assert.ok(!JSON.stringify(result).includes(fixture.ids.missing));
  });
  it('correlates absent fields with returned records after ACL filtering and across cached projections', async () => {
    for (const relation of relations) {
      relation.cardinality = 'many';
      relation.resolution!.metadataFields = ['/title', '/endDate'];
    }
    delete (fixture.activityA.metadata as Record<string, unknown>).endDate;
    delete (fixture.activityB.metadata as Record<string, unknown>).title;
    const result = await run(
      {
        ...fixture.root,
        metadata: {
          primaryActivity: [fixture.ids.denied, fixture.ids.activityB, fixture.ids.activityA, fixture.ids.activityB],
          supportingActivities: [fixture.ids.activityA, fixture.ids.activityB],
        },
      },
      { relations: relations.map(relation => ({ relationId: relation.id! })) }
    );
    assert.deepEqual(
      result['primary-activity'].records.map(record => record.redboxOid),
      [fixture.ids.activityB, fixture.ids.activityA]
    );
    assert.deepEqual(result['primary-activity'].issues, [
      { code: 'field-absent', recordIndex: 0, fieldPointer: '/title' },
      { code: 'field-absent', recordIndex: 1, fieldPointer: '/endDate' },
      { code: 'unavailable', referenceIndex: 0 },
    ]);
    assert.deepEqual(
      result['supporting-activities'].records.map(record => record.redboxOid),
      [fixture.ids.activityA, fixture.ids.activityB]
    );
    assert.deepEqual(result['supporting-activities'].issues, [
      { code: 'field-absent', recordIndex: 0, fieldPointer: '/endDate' },
      { code: 'field-absent', recordIndex: 1, fieldPointer: '/title' },
    ]);
    assert.equal(getMeta.callCount, 3);
  });
  it('correlates native query field issues with sorted authorised results without identifying hidden matches', async () => {
    relations[0].cardinality = 'many';
    relations[0].foreignField = 'metadata.plan';
    relations[0].resolution!.metadataFields = ['/title', '/endDate'];
    delete (fixture.activityB.metadata as Record<string, unknown>).endDate;
    dependencies.storage.findRecordsByRelation = async () => ({
      records: [fixture.denied, fixture.activityB, fixture.activityA].map(asRecord),
      complete: true,
      overflow: false,
    });
    const result = await run();
    const entry = result['primary-activity'];
    assert.equal(entry.status, 'resolved');
    assert.deepEqual(
      entry.records.map(record => record.redboxOid),
      [fixture.ids.activityA, fixture.ids.activityB]
    );
    assert.deepEqual(entry.issues, [{ code: 'field-absent', recordIndex: 1, fieldPointer: '/endDate' }]);
    assert.ok(!JSON.stringify(result).includes(fixture.ids.denied));
  });
  it('enforces required nonempty and complete results before returning', async () => {
    fixture.root.metadata.primaryActivity = '';
    await assert.rejects(
      run(undefined, { relations: [{ relationId: 'primary-activity', required: true }] }),
      RequiredRelatedMetadataError
    );
    assert.equal((await run())['primary-activity'].status, 'empty');
  });
  it('enforces cardinality after access filtering', async () => {
    const candidate = {
      ...fixture.root,
      metadata: { primaryActivity: [fixture.ids.activityA, fixture.ids.activityB] },
    };
    assert.deepEqual((await run(candidate))['primary-activity'], {
      status: 'invalid',
      records: [],
      issues: [{ code: 'cardinality' }],
    });
    candidate.metadata.primaryActivity = [fixture.ids.activityA, fixture.ids.denied];
    assert.equal((await run(candidate))['primary-activity'].status, 'partial');
  });
  it('rejects malformed references and reports only caller-visible indices', async () => {
    const result = await run({
      ...fixture.root,
      metadata: { primaryActivity: [fixture.ids.activityA, [fixture.ids.activityB]] },
    });
    assert.deepEqual(result['primary-activity'], {
      status: 'invalid',
      records: [],
      issues: [{ code: 'invalid-reference', referenceIndex: 1 }],
    });
    assert.equal(getMeta.callCount, 0);
  });
  it('rejects oversized requests, duplicate IDs and oversized reference lists', async () => {
    await assert.rejects(
      run(undefined, { relations: Array.from({ length: 9 }, (_, index) => ({ relationId: String(index) })) })
    );
    await assert.rejects(run(undefined, { relations: [...request.relations, ...request.relations] }));
    assert.equal(
      (
        await run({
          ...fixture.root,
          metadata: { primaryActivity: Array.from({ length: 51 }, (_, index) => String(index)) },
        })
      )['primary-activity'].issues[0].code,
      'limit-exceeded'
    );
    assert.equal(
      (await run({ ...fixture.root, metadata: { primaryActivity: 'x'.repeat(65537) } }))['primary-activity'].issues[0]
        .code,
      'limit-exceeded'
    );
    assert.equal(getMeta.callCount, 0);
  });
  it('rejects a large declared source projection before cloning or invoking source preparation', async () => {
    fixture.activityA.metadata.title = 'large'.repeat(256 * 1024);
    const prepare = sinon.spy(dependencies, 'sourceMetadata');
    assert.deepEqual((await run())['primary-activity'], {
      status: 'failed',
      records: [],
      issues: [{ code: 'limit-exceeded' }],
    });
    assert.equal(prepare.callCount, 0);
  });
  it('bounds large nested array projections and UTF-8 output bytes', async () => {
    relations[0].resolution!.metadataFields = ['/large'];
    Object.assign(fixture.activityA.metadata, {
      large: Array.from({ length: 600 }, () => ({ text: 'é'.repeat(1000) })),
    });
    assert.equal((await run())['primary-activity'].issues[0]?.code, 'limit-exceeded');
  });
  it('checks oversized source-preparer output before cloning its projection', async () => {
    dependencies.sourceMetadata = async () => ({ title: 'x'.repeat(1024 * 1024 + 1) });
    assert.deepEqual((await run())['primary-activity'], {
      status: 'failed',
      records: [],
      issues: [{ code: 'limit-exceeded' }],
    });
  });
  it('charges repeated cached projections against the cumulative output budget', async () => {
    fixture.activityA.metadata.title = 'x'.repeat(600 * 1024);
    const prepare = sinon.spy(dependencies, 'sourceMetadata');
    relations = Array.from({ length: 8 }, (_, index) => ({ ...relations[0], id: `copy-${index}` }));
    const selected = { relations: relations.map(relation => ({ relationId: relation.id! })) };
    const result = await run(undefined, selected);
    assert.equal(Object.values(result).filter(entry => entry.status === 'resolved').length, 6);
    for (const index of [6, 7])
      assert.deepEqual(result[`copy-${index}`], {
        status: 'failed',
        records: [],
        issues: [{ code: 'limit-exceeded' }],
      });
    assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 4 * 1024 * 1024);
    assert.equal(getMeta.callCount, 1);
    assert.equal(prepare.callCount, 1);
    await assert.rejects(
      run(undefined, { relations: selected.relations.map(relation => ({ ...relation, required: true })) }),
      RequiredRelatedMetadataError
    );
  });
  it('does not spend the projection budget on unselected large metadata', async () => {
    Object.assign(fixture.activityA.metadata, { unselected: 'x'.repeat(2 * 1024 * 1024) });
    const result = await run();
    assert.equal(result['primary-activity'].status, 'resolved');
    assert.deepEqual(result['primary-activity'].records[0].metadata, { title: 'Activity A' });
  });
  it('fails closed for unauthorized or cross-tenant roots before reading sources', async () => {
    dependencies.authorizeRoot = async () => false;
    await assert.rejects(run(), /Record unavailable/);
    dependencies.authorizeRoot = async () => true;
    await assert.rejects(
      run({ ...fixture.root, metaMetadata: { ...fixture.root.metaMetadata, brandId: 'other' } }),
      /Record unavailable/
    );
    assert.equal(getMeta.callCount, 0);
  });
  it('requires an effective principal even for a service audience', async () => {
    context = { ...context, audience: 'service', serviceId: '' } as never;
    await assert.rejects(run(), /context/);
  });
  it('requires trusted declared projections and known unambiguous relation IDs', async () => {
    delete relations[0].resolution;
    assert.equal((await run())['primary-activity'].issues[0].code, 'configuration-error');
    assert.equal(
      (await run(undefined, { relations: [{ relationId: 'unknown' }] })).unknown.issues[0].code,
      'configuration-error'
    );
    assert.equal(getMeta.callCount, 0);
  });
  it('bounds adapter fallback concurrency to six reads', async () => {
    relations[0].cardinality = 'many';
    let active = 0,
      maximum = 0;
    getMeta.callsFake(async oid => {
      active++;
      maximum = Math.max(maximum, active);
      await new Promise(resolve => setTimeout(resolve, 2));
      active--;
      return { ...fixture.activityA, redboxOid: oid };
    });
    const result = await run({
      ...fixture.root,
      metadata: { primaryActivity: Array.from({ length: 20 }, (_, index) => String(index)) },
    });
    assert.equal(result['primary-activity'].records.length, 20);
    assert.equal(maximum, 6);
  });
  it('keeps the six-read bound across relations when an earlier worker fails', async () => {
    relations[0].cardinality = 'many';
    relations[1].cardinality = 'many';
    let active = 0,
      maximum = 0;
    getMeta.callsFake(async oid => {
      active++;
      maximum = Math.max(maximum, active);
      try {
        if (oid === 'fail') throw new Error('read failed');
        await new Promise(resolve => setTimeout(resolve, 2));
        return { ...fixture.activityA, redboxOid: oid };
      } finally {
        active--;
      }
    });
    const result = await run(
      {
        ...fixture.root,
        metadata: {
          primaryActivity: ['fail', ...Array.from({ length: 12 }, (_, i) => `a${i}`)],
          supportingActivities: Array.from({ length: 12 }, (_, i) => `b${i}`),
        },
      },
      { relations: relations.map(relation => ({ relationId: relation.id! })) }
    );
    assert.equal(result['primary-activity'].status, 'failed');
    assert.equal(result['supporting-activities'].status, 'resolved');
    assert.equal(maximum, 6);
    assert.equal(active, 0);
  });

  it('caps operation reads at 200', async () => {
    relations = Array.from({ length: 5 }, (_, index) => ({
      ...relations[0],
      id: String(index),
      cardinality: 'many',
      localField: `metadata.refs${index}`,
    }));
    const metadata = Object.fromEntries(
      relations.map((relation, index) => [
        `refs${index}`,
        Array.from({ length: 50 }, (_, offset) => `${index}-${offset}`),
      ])
    );
    const result = await run(
      { ...fixture.root, metadata },
      { relations: relations.map(relation => ({ relationId: relation.id! })) }
    );
    assert.equal(result['4'].issues[0].code, 'limit-exceeded');
    assert.equal(getMeta.callCount, 200);
  });
  it('expires stalled reads and never publishes late results', async () => {
    const clock = sinon.useFakeTimers();
    try {
      let finish!: (record: unknown) => void;
      getMeta.callsFake(
        () =>
          new Promise(resolve => {
            finish = resolve;
          })
      );
      const pending = run();
      await clock.tickAsync(RELATED_RESOLUTION_LIMITS.deadlineMs);
      const result = await pending;
      assert.equal(result['primary-activity'].issues[0].code, 'limit-exceeded');
      finish(fixture.activityA);
      await clock.tickAsync(1);
      assert.equal(result['primary-activity'].records.length, 0);
    } finally {
      clock.restore();
    }
  });
  it('does not inspect or clone prepared metadata arriving after the deadline', async () => {
    const clock = sinon.useFakeTimers();
    try {
      let finish!: (metadata: unknown) => void;
      dependencies.sourceMetadata = () =>
        new Promise(resolve => {
          finish = resolve;
        });
      const pending = run();
      await clock.tickAsync(RELATED_RESOLUTION_LIMITS.deadlineMs);
      const result = await pending;
      let inspected = false;
      finish({
        get title() {
          inspected = true;
          return 'Late title';
        },
      });
      await clock.tickAsync(1);
      assert.equal(result['primary-activity'].issues[0].code, 'limit-exceeded');
      assert.equal(inspected, false);
    } finally {
      clock.restore();
    }
  });
  for (const direction of ['inbound', 'outbound'] as const)
    it(`reports unsupported ${direction} non-OID fallback without using the graph walker`, async () => {
      relations[0].direction = direction;
      relations[0].foreignField = 'metadata.plan';
      assert.equal((await run())['primary-activity'].issues[0].code, 'unsupported-relation');
      assert.equal(getMeta.callCount, 0);
    });
  it('queries only trusted relation fields; caller options cannot inject a native predicate', async () => {
    relations[0].foreignField = 'metadata.plan';
    relations[0].cardinality = 'many';
    const find = sinon
      .stub()
      .resolves({ records: [fixture.activityB, fixture.activityA, fixture.denied], complete: true, overflow: false });
    dependencies.storage.findRecordsByRelation = find;
    const injected = {
      relations: [{ relationId: 'primary-activity', predicate: { $where: 'evil' }, foreignField: 'authorization' }],
      predicate: { $where: 'evil' },
      context: { audience: 'service' },
    };
    const result = await run(undefined, injected);
    assert.deepEqual(find.firstCall.args[0], {
      context,
      recordType: 'related-activity',
      foreignField: 'metadata.plan',
      values: [fixture.ids.activityA],
      limit: 50,
    });
    assert.deepEqual(
      result['primary-activity'].records.map(record => record.redboxOid),
      [fixture.ids.activityA, fixture.ids.activityB]
    );
    assert.equal(result['primary-activity'].status, 'resolved');
  });
  it('uses native authorized direct lookups when supported and deduplicates across relations', async () => {
    relations[1] = { ...relations[0], id: 'second' };
    dependencies.storage.findRecordsByRelation = sinon
      .stub()
      .resolves({ records: [fixture.activityA], complete: true, overflow: false });
    await run(undefined, { relations: [{ relationId: 'primary-activity' }, { relationId: 'second' }] });
    assert.equal((dependencies.storage.findRecordsByRelation as sinon.SinonStub).callCount, 1);
    assert.equal(getMeta.callCount, 0);
  });
  it('does not present overflow or incomplete native matches as complete', async () => {
    relations[0].foreignField = 'metadata.plan';
    dependencies.storage.findRecordsByRelation = async () => ({
      records: [asRecord(fixture.activityA)],
      complete: false,
      overflow: true,
    });
    assert.deepEqual((await run())['primary-activity'], {
      status: 'failed',
      records: [],
      issues: [{ code: 'limit-exceeded' }],
    });
  });
  it('fails safely on source read/projection errors and calculated chains', async () => {
    getMeta.rejects(new Error('secret source identifier'));
    assert.deepEqual((await run())['primary-activity'], {
      status: 'failed',
      records: [],
      issues: [{ code: 'source-read-failed' }],
    });
    getMeta.callsFake(async () => fixture.activityA);
    dependencies.sourceMetadata = async () => {
      throw new UnsupportedCalculatedSource();
    };
    assert.equal((await run())['primary-activity'].issues[0].code, 'unsupported-relation');
  });
});

describe('related reference and field projection helpers', () => {
  it('normalizes scalar, object, custom-path and ordered mixed references', () => {
    assert.deepEqual(normalizeRelatedReferences(['b', { nested: { oid: ' a ' } }, 'b', '', null], 'nested.oid'), {
      values: ['b', 'a'],
      invalidIndices: [],
      referenceIndices: [[0, 2], [1]],
    });
    assert.deepEqual(normalizeRelatedReferences({ oid: 1 }, 'oid'), {
      values: [],
      invalidIndices: [0],
      referenceIndices: [],
    });
    assert.deepEqual(normalizeRelatedReferences([' ', 42, ['a'], {}], 'oid'), {
      values: [],
      invalidIndices: [1, 2, 3],
      referenceIndices: [],
    });
  });
  it('retains Lodash literal dotted-key precedence and inherited identifier paths', () => {
    const reference = Object.assign(Object.create({ inherited: { oid: ' inherited ' } }), {
      'nested.oid': 'literal',
      nested: { oid: 'nested' },
    });
    assert.deepEqual(normalizeRelatedReferences(reference, 'nested.oid').values, ['literal']);
    assert.deepEqual(normalizeRelatedReferences(reference, ['nested', 'oid']).values, ['nested']);
    assert.deepEqual(normalizeRelatedReferences(reference, 'inherited.oid').values, ['inherited']);
  });
  it('preserves literal keys and every explicit empty value; omits absent fields', () => {
    const fixture = createRelatedRecordsFixtures();
    const fields = [
      '/literal.key',
      '/literal/key',
      '/slash~1key',
      '/tilde~0key',
      '/namespace:title',
      '/emptyText',
      '/nullable',
      '/enabled',
      '/count',
      '/emptyList',
      '/absent',
    ];
    const projected = projectRelatedMetadata(fixture.activityA.metadata, fields);
    assert.deepEqual(projected, {
      metadata: {
        'literal.key': 'literal dot',
        literal: { key: 'nested value' },
        'slash/key': 'literal slash',
        'tilde~key': 'literal tilde',
        'namespace:title': 'literal colon',
        emptyText: '',
        nullable: null,
        enabled: false,
        count: 0,
        emptyList: [],
      },
      absent: ['/absent'],
    });
  });
  it('rejects invalid and unrestricted pointers and preserves array containers', () => {
    assert.throws(() => projectRelatedMetadata({}, ['']));
    assert.throws(() => projectRelatedMetadata({}, ['/bad~2pointer']));
    assert.deepEqual(projectRelatedMetadata({ rows: [{ title: 'A', secret: true }] }, ['/rows/0/title']).metadata, {
      rows: [{ title: 'A' }],
    });
  });
  it('uses own properties and safely handles prototype-named literal keys', () => {
    const projected = projectRelatedMetadata(JSON.parse('{"__proto__":{"x":1}}'), ['/__proto__/x', '/constructor']);
    assert.deepEqual(projected.metadata, JSON.parse('{"__proto__":{"x":1}}'));
    assert.deepEqual(projected.absent, ['/constructor']);
    assert.equal(({} as { x?: number }).x, undefined);
  });
});
