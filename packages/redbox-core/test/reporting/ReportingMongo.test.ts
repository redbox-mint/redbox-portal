import { expect } from 'chai';
import { MongoClient, type Collection } from 'mongodb';
import { randomUUID } from 'node:crypto';
import { reportingMongoAuthorization } from '../../src/reporting/authorization';
import { compileReportingPipeline, MongoReportingProvider } from '../../src/reporting/mongo';
import type { MongoReportingQuery } from '../../src/reporting/query';
import { ReportingError } from '../../src/reporting/types';
import { validateReportingQuery } from '../../src/reporting/registry';
import { Services as ReportingServices } from '../../src/services/ReportingService';
import { installReportingTestSails, principal, registry, storedRecord } from './fixtures';

// Use an isolated real database. This suite never touches portal records or existing test databases.
(process.env.REDBOX_REPORTING_MONGO_URL ? describe : describe.skip)(
  'Reporting Mongo aggregation conformance',
  function () {
    this.timeout(15000);
    let client: MongoClient;
    let collection: Collection;
    let provider: MongoReportingProvider;
    const dbName = `redbox_reporting_test_${randomUUID().replaceAll('-', '')}`;
    before(async () => {
      client = await MongoClient.connect(process.env.REDBOX_REPORTING_MONGO_URL!);
      collection = client.db(dbName).collection('record');
      provider = new MongoReportingProvider(collection, registry);
      const records = [];
      for (let i = 0; i < 10; i++) {
        const record = storedRecord(`a-${i}`);
        record.metaMetadata.createdOn = i < 5 ? '2026-01-02T00:00:00Z' : '2026-02-02T00:00:00Z';
        records.push(record);
      }
      for (let i = 0; i < 5; i++) {
        const record = storedRecord(`hidden-${i}`);
        record.authorization.view = ['bob'];
        records.push(record);
      }
      for (let i = 0; i < 2; i++) {
        const record = storedRecord(`b-${i}`);
        record.authorization.view = [];
        record.authorization.edit = ['alice'];
        record.metadata = { faculty: 'B', sensitiveData: false, amount: 200 };
        record.workflow.stage = 'queued';
        record.metaMetadata.createdOn = '2026-03-02T00:00:00Z';
        records.push(record);
      }
      for (let i = 0; i < 4; i++) {
        const record = storedRecord(`c-${i}`);
        record.authorization.view = [];
        if (i < 3) record.authorization.viewRoles = ['Reporter'];
        else record.authorization.editRoles = ['Reporter'];
        record.metadata = { faculty: 'C', sensitiveData: false, amount: i < 3 ? 50 : null };
        record.workflow.stage = 'published';
        record.metaMetadata.createdOn = i < 3 ? '2026-04-02T00:00:00Z' : '2025-12-31T23:30:00-01:00';
        records.push(record);
      }
      const otherBrand = storedRecord('other-brand');
      otherBrand.metaMetadata.brandId = 'brand-b';
      records.push(otherBrand);
      const otherType = storedRecord('other-type');
      otherType.metaMetadata.type = 'party';
      records.push(otherType);
      const missing = storedRecord('missing');
      missing.metadata = { tags: [] };
      missing.metaMetadata.createdOn = 'invalid';
      records.push(missing);
      const pending = storedRecord('pending');
      pending.authorization.view = [];
      pending.authorization.viewPending = ['alice'];
      records.push(pending);
      const admin = storedRecord('admin');
      admin.authorization.view = [];
      admin.authorization.viewRoles = ['Admin'];
      records.push(admin);
      await collection.insertMany(records);
      // Include a native BSON date while exercising the same UTC histogram.
      await collection.updateOne(
        { redboxOid: 'a-0' },
        { $set: { 'metaMetadata.createdOn': new Date('2026-01-02T00:00:00Z') } }
      );
    });
    after(async () => {
      if (client) {
        await client.db(dbName).dropDatabase();
        await client.close();
      }
    });
    const run = (query: Omit<MongoReportingQuery, 'recordType'>) =>
      provider.executeReporting(principal, { ...query, recordType: 'rdmp' } as MongoReportingQuery);
    it('filters and groups exact colon, hyphen and dot keys only in configured workflow/form pairs', async () => {
      const isolated = client.db(dbName).collection('variant_exact_keys');
      const metadata = { 'dc:access-rights': { 'dot.key[0]': ['shared', '$literal'] } };
      const records = [
        storedRecord('matched', { metadata }),
        storedRecord('different-stage', { metadata, workflow: { stage: 'published', stageLabel: 'Published' } }),
        storedRecord('wrong-shape', { metadata: { 'dc:access-rights': [{ 'dot.key[0]': ['shared'] }] } }),
        storedRecord('wrong-key', { metadata: { 'dc:access-rights': { dot: { key: ['shared'] } } } }),
        storedRecord('hidden', { metadata }),
        storedRecord('other-brand', { metadata }),
      ];
      records[4].authorization.view = ['bob'];
      records[5].metaMetadata.brandId = 'brand-b';
      await isolated.insertMany(records);
      const provider = new MongoReportingProvider(isolated, async () => {
        const resolved = await registry();
        resolved.variants = [
          { workflowStage: 'draft', form: 'rdmp-view' },
          { workflowStage: 'published', form: 'publish-view' },
        ];
        const tokens = ['metadata', 'dc:access-rights', 'dot.key[0]'];
        resolved.fields.set('tags', { ...resolved.fields.get('tags')!, tokens, path: tokens.join('.') });
        return resolved;
      });
      const filters = [{ field: 'tags', operator: 'eq' as const, value: '$literal' }];
      expect(
        await provider.executeReporting(principal, { operation: 'count', recordType: 'rdmp', filters })
      ).to.deep.equal({ count: 1 });
      const grouped = await provider.executeReporting(principal, {
        operation: 'group',
        recordType: 'rdmp',
        groupBy: ['tags'],
      });
      expect(grouped)
        .to.have.property('items')
        .deep.include({ dimensions: { tags: 'shared' }, metrics: { count: 1 } });
    });

    it('returns the same unfiltered population for count and drilldown, with null metadata outside coverage', async () => {
      const isolated = client.db(dbName).collection('variant_drilldown');
      const covered = storedRecord('covered');
      const historical = storedRecord('historical');
      historical.metaMetadata.form = 'old-form';
      const excluded = storedRecord('excluded', { workflow: { stage: 'published', stageLabel: 'Published' } });
      await isolated.insertMany([covered, historical, excluded]);
      const loadRegistry = async () => ({
        ...(await registry()),
        variants: [{ workflowStage: 'draft', form: 'rdmp-view' }],
      });
      const provider = new MongoReportingProvider(isolated, loadRegistry);
      const records = new Map([covered, historical, excluded].map(record => [record.redboxOid, record]));
      const restoreSails = installReportingTestSails();
      try {
        const service = new ReportingServices.Reporting({
          registry: loadRegistry,
          provider: () => provider,
          records: { getMeta: async oid => records.get(oid)!, hasViewAccess: () => true },
          project: async (_principal, record) => {
            expect(record.redboxOid).to.equal('covered');
            return record.metadata;
          },
          search: async () => [],
        });
        const recordType = 'rdmp';
        expect(await service.execute(principal, { recordType, operation: 'count' })).to.deep.equal({ count: 3 });
        const listed = await service.execute(principal, { recordType, operation: 'records' });
        expect(listed).to.include({ total: 3, returned: 3 });
        expect(listed).to.have.nested.property('items[0].oid', 'covered');
        expect(listed).to.have.nested.property('items[0].fields.faculty', 'A');
        expect(listed).to.have.nested.property('items[1].oid', 'excluded');
        expect(listed).to.have.nested.property('items[1].fields.faculty', null);
        expect(listed).to.have.nested.property('items[2].oid', 'historical');
        expect(listed).to.have.nested.property('items[2].fields.faculty', null);

        const filters = [{ field: 'faculty', operator: 'eq' as const, value: 'A' }];
        expect(await service.execute(principal, { recordType, filters, operation: 'count' })).to.deep.equal({
          count: 1,
        });
        expect(await service.execute(principal, { recordType, filters, operation: 'records' }))
          .to.include({ total: 1, returned: 1 })
          .and.to.have.nested.property('items[0].oid', 'covered');
      } finally {
        restoreSails();
      }
    });

    it('counts only username/role view/edit records in the active brand/type', async () => {
      expect(await run({ operation: 'count' })).to.deep.equal({ count: 17 });
      const dateFilter = { field: 'created', operator: 'between' as const, start: '2026-01-01', end: '2027-01-01' };
      expect(
        await provider.executeReporting(principal, { operation: 'count', recordType: 'rdmp', filters: [dateFilter] })
      ).to.deep.equal({ count: 16 });
      const withoutRole = { ...principal, roles: [], user: { ...principal.user, roles: [] } };
      try {
        await provider.executeReporting(withoutRole, { operation: 'count', recordType: 'rdmp' });
        throw new Error('Expected role check');
      } catch (error) {
        expect(error).to.be.instanceOf(ReportingError);
      }
    });
    it('Faculty A has 10 visible records, unaffected by 5 hidden and a cross-brand record', async () => {
      const result = await provider.executeReporting(principal, {
        operation: 'group',
        recordType: 'rdmp',
        groupBy: ['faculty'],
        sort: { by: 'count', direction: 'desc' },
      });
      expect(result).to.deep.equal({
        total: 4,
        returned: 4,
        truncated: false,
        offset: 0,
        items: [
          { dimensions: { faculty: 'A' }, metrics: { count: 10 } },
          { dimensions: { faculty: 'C' }, metrics: { count: 4 } },
          { dimensions: { faculty: 'B' }, metrics: { count: 2 } },
          { dimensions: { faculty: null }, metrics: { count: 1 } },
        ],
      });
    });
    it('supports multiple dimensions, boolean/category/in filters and numeric opt-in metrics', async () => {
      const result = await provider.executeReporting(principal, {
        operation: 'group',
        recordType: 'rdmp',
        groupBy: ['faculty', 'workflowStage'],
        filters: [{ field: 'sensitiveData', operator: 'eq', value: true }],
        metrics: [
          { operation: 'count' },
          { operation: 'sum', field: 'amount', id: 'totalAmount' },
          { operation: 'average', field: 'amount', id: 'averageAmount' },
        ],
      });
      expect(result)
        .to.have.property('items')
        .deep.equal([
          {
            dimensions: { faculty: 'A', workflowStage: 'draft' },
            metrics: { count: 10, totalAmount: 1000, averageAmount: 100 },
          },
        ]);
      expect(
        await provider.executeReporting(principal, {
          operation: 'count',
          recordType: 'rdmp',
          filters: [{ field: 'faculty', operator: 'in', values: ['B', 'C'] }],
        })
      ).to.deep.equal({ count: 6 });
    });
    it('normalizes NaN and infinities to missing for numeric filters, dimensions, sums and averages', async () => {
      const isolated = client.db(dbName).collection('nonfinite_numbers');
      const values = [NaN, Infinity, -Infinity, null, 0, 42];
      await isolated.insertMany(
        values.map((amount, index) =>
          storedRecord(`numeric-${index}`, {
            metadata: { faculty: 'A', amount },
          })
        )
      );
      const numericRegistry = async () => {
        const fields = await registry();
        const amount = fields.fields.get('amount');
        if (!amount) throw new Error('Expected numeric field');
        amount.operations = [...amount.operations, 'group'];
        return fields;
      };
      const local = new MongoReportingProvider(isolated, numericRegistry);
      expect(
        await local.executeReporting(principal, {
          operation: 'count',
          recordType: 'rdmp',
          filters: [{ field: 'amount', operator: 'missing', value: true }],
        })
      ).to.deep.equal({ count: 4 });
      expect(
        await local.executeReporting(principal, {
          operation: 'records',
          recordType: 'rdmp',
          filters: [{ field: 'amount', operator: 'missing', value: false }],
        })
      )
        .to.have.property('items')
        .that.has.members(['numeric-4', 'numeric-5']);
      expect(
        await local.executeReporting(principal, {
          operation: 'group',
          recordType: 'rdmp',
          groupBy: ['amount'],
        })
      )
        .to.have.property('items')
        .that.deep.includes({ dimensions: { amount: null }, metrics: { count: 4 } });
      expect(
        await local.executeReporting(principal, {
          operation: 'group',
          recordType: 'rdmp',
          groupBy: ['faculty'],
          metrics: [
            { operation: 'sum', field: 'amount', id: 'sum' },
            { operation: 'average', field: 'amount', id: 'average' },
          ],
        })
      )
        .to.have.property('items')
        .that.deep.equals([{ dimensions: { faculty: 'A' }, metrics: { sum: 42, average: 21 } }]);
    });
    it('buckets UTC months, converting ISO offsets and BSON dates and excluding invalid/missing dates', async () => {
      const result = await provider.executeReporting(principal, {
        operation: 'time_series',
        recordType: 'rdmp',
        dateHistogram: { field: 'created', interval: 'month', start: '2026-01-01', end: '2027-01-01' },
      });
      expect(result)
        .to.have.property('items')
        .deep.equal(
          ['2026-01', '2026-02', '2026-03', '2026-04'].map((bucket, i) => ({
            dimensions: { bucket },
            metrics: { count: [6, 5, 2, 3][i] },
          }))
        );
    });
    it('deduplicates array values per record and retains empty arrays as a null group', async () => {
      const result = await provider.executeReporting(principal, {
        operation: 'group',
        recordType: 'rdmp',
        groupBy: ['tags'],
        sort: { by: 'tags', direction: 'asc' },
      });
      expect(result)
        .to.have.property('items')
        .deep.equal([
          { dimensions: { tags: null }, metrics: { count: 7 } },
          { dimensions: { tags: 'ai' }, metrics: { count: 10 } },
          { dimensions: { tags: 'ml' }, metrics: { count: 10 } },
        ]);
    });
    it('reconciles array missing filters and drilldown with the null grouping bucket', async () => {
      // Use a separate isolated collection so the shared conformance fixture stays stable.
      const isolated = client.db(dbName).collection('array_missing');
      const cases: Array<[string, unknown]> = [
        ['absent', undefined],
        ['null', null],
        ['empty', []],
        ['null-only', [null]],
        ['invalid-only', [42, false]],
        ['mixed', [null, 'ml']],
        ['populated', ['ai']],
        ['scalar', 'ml'],
      ];
      await isolated.insertMany(
        cases.map(([id, tags]) => {
          const record = storedRecord(id);
          if (tags === undefined) delete record.metadata.tags;
          else record.metadata.tags = tags;
          return record;
        })
      );
      const hidden = storedRecord('hidden-empty');
      hidden.metadata.tags = [];
      hidden.authorization.view = ['bob'];
      await isolated.insertOne(hidden);
      const local = new MongoReportingProvider(isolated, registry);
      const groups = await local.executeReporting(principal, {
        operation: 'group',
        recordType: 'rdmp',
        groupBy: ['tags'],
      });
      expect(groups)
        .to.have.property('items')
        .that.deep.includes({ dimensions: { tags: null }, metrics: { count: 5 } });
      const missing = { field: 'tags', operator: 'missing' as const, value: true };
      expect(
        await local.executeReporting(principal, { operation: 'count', recordType: 'rdmp', filters: [missing] })
      ).to.deep.equal({ count: 5 });
      const page = await local.executeReporting(principal, {
        operation: 'records',
        recordType: 'rdmp',
        filters: [missing],
      });
      expect(page).to.have.property('items').that.has.members(['absent', 'null', 'empty', 'null-only', 'invalid-only']);
      expect(
        await local.executeReporting(principal, {
          operation: 'count',
          recordType: 'rdmp',
          filters: [{ ...missing, value: false }],
        })
      ).to.deep.equal({ count: 3 });
    });
    for (const { field, path, malformed, valid, groupable } of [
      { field: 'faculty', path: 'metadata.faculty', malformed: [42, []], valid: ['', 'A'], groupable: true },
      {
        field: 'sensitiveData',
        path: 'metadata.sensitiveData',
        malformed: ['false', []],
        valid: [false, true],
        groupable: true,
      },
      { field: 'amount', path: 'metadata.amount', malformed: ['42', []], valid: [0, 42], groupable: false },
      {
        field: 'created',
        path: 'metaMetadata.createdOn',
        malformed: ['invalid', []],
        valid: ['2026-01-02T00:00:00Z', new Date('2026-01-02')],
        groupable: false,
      },
    ]) {
      it(`reconciles ${field} missing filters with normalized scalar values and null groups`, async () => {
        const isolated = client.db(dbName).collection(`scalar_missing_${field}`);
        const cases: Array<[string, unknown]> = [
          ['absent', undefined],
          ['null', null],
          ['malformed-0', malformed[0]],
          ['malformed-1', malformed[1]],
          ['valid-0', valid[0]],
          ['valid-1', valid[1]],
        ];
        const [container, key] = path.split('.');
        await isolated.insertMany(
          cases.map(([id, value]) => {
            const record = storedRecord(id);
            const target = Reflect.get(record, container);
            if (typeof target !== 'object' || target === null) throw new Error('Expected record field container');
            if (value === undefined) Reflect.deleteProperty(target, key);
            else Reflect.set(target, key, value);
            return record;
          })
        );
        const hidden = storedRecord('hidden-malformed');
        const hiddenTarget = Reflect.get(hidden, container);
        if (typeof hiddenTarget !== 'object' || hiddenTarget === null)
          throw new Error('Expected record field container');
        Reflect.set(hiddenTarget, key, malformed[0]);
        hidden.authorization.view = ['bob'];
        await isolated.insertOne(hidden);
        const local = new MongoReportingProvider(isolated, registry);
        if (groupable) {
          const groups = await local.executeReporting(principal, {
            operation: 'group',
            recordType: 'rdmp',
            groupBy: [field],
          });
          expect(groups)
            .to.have.property('items')
            .that.deep.includes({ dimensions: { [field]: null }, metrics: { count: 4 } });
        }
        const missing = { field, operator: 'missing' as const, value: true };
        expect(
          await local.executeReporting(principal, {
            operation: 'count',
            recordType: 'rdmp',
            filters: [missing],
          })
        ).to.deep.equal({ count: 4 });
        const page = await local.executeReporting(principal, {
          operation: 'records',
          recordType: 'rdmp',
          filters: [missing],
        });
        expect(page).to.have.property('items').that.has.members(['absent', 'null', 'malformed-0', 'malformed-1']);
        const present = await local.executeReporting(principal, {
          operation: 'records',
          recordType: 'rdmp',
          filters: [{ ...missing, value: false }],
        });
        expect(present).to.have.property('items').that.has.members(['valid-0', 'valid-1']);
      });
    }
    for (const [field, value, groupable] of [
      ['faculty', '$metadata.faculty', true],
      ['sensitiveData', false, true],
      ['amount', 0, false],
    ] as const) {
      it(`keeps ${field} equality drilldowns consistent with scalar groups`, async () => {
        const isolated = client.db(dbName).collection(`scalar_equality_${field}`);
        const records = ['valid', 'array', 'null', 'hidden'].map(id => {
          const record = storedRecord(id);
          record.metadata = { [field]: id === 'array' ? [value] : id === 'null' ? null : value };
          if (id === 'hidden') record.authorization.view = ['bob'];
          return record;
        });
        await isolated.insertMany(records);
        const local = new MongoReportingProvider(isolated, registry);
        if (groupable) {
          const groups = await local.executeReporting(principal, {
            operation: 'group',
            recordType: 'rdmp',
            groupBy: [field],
          });
          expect(groups)
            .to.have.property('items')
            .that.deep.includes({
              dimensions: { [field]: value },
              metrics: { count: 1 },
            });
        }
        for (const filter of [
          { field, operator: 'eq' as const, value },
          { field, operator: 'in' as const, values: [value] },
        ]) {
          expect(
            await local.executeReporting(principal, {
              operation: 'count',
              recordType: 'rdmp',
              filters: [filter],
            })
          ).to.deep.equal({ count: 1 });
          const page = await local.executeReporting(principal, {
            operation: 'records',
            recordType: 'rdmp',
            filters: [filter],
          });
          expect(page).to.have.property('items').that.deep.equals(['valid']);
        }
      });
    }
    it('clamps omitted Mongo page limits to configured caps while preserving offsets', async () => {
      const isolated = client.db(dbName).collection('small_page_limits');
      await isolated.insertMany(
        ['A', 'B', 'C', 'D'].map((faculty, index) => {
          const record = storedRecord(String(index));
          record.metadata.faculty = faculty;
          record.metaMetadata.createdOn = `2026-0${index + 1}-02T00:00:00Z`;
          return record;
        })
      );
      const fields = await registry();
      const small = { ...fields, limits: { ...fields.limits, maxPageSize: 2, maxGroups: 1 } };
      const local = new MongoReportingProvider(isolated, async () => small);
      for (const operation of ['records', 'group', 'time_series'] as const) {
        const input = {
          operation,
          recordType: 'rdmp',
          groupBy: ['faculty'],
          dateHistogram: { field: 'created', interval: 'month', start: '2026-01-01', end: '2027-01-01' },
        };
        const query =
          operation === 'records'
            ? { operation, recordType: 'rdmp' }
            : operation === 'group'
              ? { operation, recordType: 'rdmp', groupBy: input.groupBy }
              : {
                  operation,
                  recordType: 'rdmp',
                  dateHistogram: { ...input.dateHistogram, interval: 'month' as const },
                };
        for (const pagination of [undefined, {}, { offset: 1 }]) {
          const parsed = validateReportingQuery({ ...query, pagination }, small);
          if (parsed.operation === 'search' || parsed.operation === 'get_record')
            throw new Error('Expected Mongo query');
          const page = await local.executeReporting(principal, parsed);
          expect(page).to.include({
            returned: operation === 'records' ? 2 : 1,
            offset: pagination?.offset ?? 0,
            total: 4,
            truncated: true,
          });
        }
      }
    });
    it('reports pagination and empty results explicitly, and returns only authorized IDs for drilldown', async () => {
      const result = await provider.executeReporting(principal, {
        operation: 'group',
        recordType: 'rdmp',
        groupBy: ['faculty'],
        pagination: { limit: 1, offset: 0 },
      });
      expect(result).to.include({ total: 4, returned: 1, truncated: true });
      const empty = await provider.executeReporting(principal, {
        operation: 'group',
        recordType: 'rdmp',
        groupBy: ['faculty'],
        filters: [{ field: 'faculty', operator: 'eq', value: 'absent' }],
      });
      expect(empty).to.deep.equal({ total: 0, returned: 0, truncated: false, offset: 0, items: [] });
      const ids = await provider.executeReporting(principal, {
        operation: 'records',
        recordType: 'rdmp',
        filters: [{ field: 'faculty', operator: 'eq', value: 'A' }],
        pagination: { limit: 2, offset: 0 },
      });
      expect(ids).to.deep.equal({ total: 10, returned: 2, truncated: true, offset: 0, items: ['a-0', 'a-1'] });
      expect(
        await provider.executeReporting(principal, {
          operation: 'count',
          recordType: 'rdmp',
          filters: [{ field: 'faculty', operator: 'missing', value: true }],
        })
      ).to.deep.equal({ count: 1 });
    });
    it('treats missing metaMetadata.createdOn as missing in explicit mode even when dateCreated exists', async () => {
      const isolated = client.db(dbName).collection('explicit_created_on');
      const fallbackOnly = storedRecord('fallback-only', { dateCreated: '2026-06-15T00:00:00Z' });
      delete (fallbackOnly.metaMetadata as { createdOn?: string }).createdOn;
      const withCreatedOn = storedRecord('with-created', { dateCreated: '2026-01-01T00:00:00Z' });
      withCreatedOn.metaMetadata.createdOn = '2026-06-15T00:00:00Z';
      await isolated.insertMany([fallbackOnly, withCreatedOn]);

      const explicitProvider = new MongoReportingProvider(isolated, registry);
      const rangeFilter = { field: 'created', operator: 'between' as const, start: '2026-06-01', end: '2026-07-01' };
      expect(
        await explicitProvider.executeReporting(principal, {
          operation: 'count',
          recordType: 'rdmp',
          filters: [rangeFilter],
        })
      ).to.deep.equal({ count: 1 });
      expect(
        await explicitProvider.executeReporting(principal, {
          operation: 'count',
          recordType: 'rdmp',
          filters: [{ field: 'created', operator: 'missing', value: true }],
        })
      ).to.deep.equal({ count: 1 });
      expect(
        await explicitProvider.executeReporting(principal, {
          operation: 'time_series',
          recordType: 'rdmp',
          dateHistogram: { field: 'created', interval: 'month', start: '2026-06-01', end: '2026-07-01' },
        })
      )
        .to.have.property('items')
        .deep.equal([{ dimensions: { bucket: '2026-06' }, metrics: { count: 1 } }]);

      const catalogueProvider = new MongoReportingProvider(isolated, async () => {
        const resolved = await registry();
        const created = resolved.fields.get('created')!;
        resolved.fields.set('created', { ...created, catalogueId: 'record:createdOn' });
        return resolved;
      });
      expect(
        await catalogueProvider.executeReporting(principal, {
          operation: 'count',
          recordType: 'rdmp',
          filters: [rangeFilter],
        })
      ).to.deep.equal({ count: 2 });
    });
  }
);

describe('Reporting Mongo token and variant plans', () => {
  it('uses exact object keys for literal category array filters and preserves ACL/type ordering', async () => {
    const resolved = await registry();
    resolved.variants = [
      { workflowStage: 'draft', form: 'rdmp-view' },
      { workflowStage: 'published', form: 'publish-view' },
    ];
    const tokens = ['metadata', 'dc:access-rights', 'dot.key[0]'];
    const tags = resolved.fields.get('tags')!;
    resolved.fields.set('tags', { ...tags, path: tokens.join('.'), tokens });
    const pipeline = compileReportingPipeline(
      principal,
      {
        operation: 'group',
        recordType: 'rdmp',
        groupBy: ['tags'],
        filters: [{ field: 'tags', operator: 'in', values: ['literal', '$not-an-expression'] }],
      },
      resolved
    );
    const matches = pipeline[0].$match.$and;
    expect(matches[0]).to.deep.equal(reportingMongoAuthorization(principal));
    expect(matches[1]).to.deep.equal({ 'metaMetadata.type': 'rdmp' });
    expect(matches[2]).to.deep.equal({
      $or: [
        { 'workflow.stage': 'draft', 'metaMetadata.form': 'rdmp-view' },
        { 'workflow.stage': 'published', 'metaMetadata.form': 'publish-view' },
      ],
    });
    expect(matches[3]).to.have.property('$expr');
    const source = JSON.stringify(pipeline);
    for (const token of tokens)
      expect(source).to.include(JSON.stringify({ $getField: { input: '$$parent', field: { $literal: token } } }));
    expect(source).to.include(JSON.stringify({ $eq: [{ $type: '$$parent' }, 'object'] }));
    expect(source).to.include(JSON.stringify({ $literal: ['literal', '$not-an-expression'] }));
  });

  it('applies the dateCreated fallback only for catalogue record:createdOn fields and not explicit mode', async () => {
    const query: MongoReportingQuery = {
      operation: 'count',
      recordType: 'rdmp',
      filters: [{ field: 'created', operator: 'between', start: '2026-01-01', end: '2026-02-01' }],
    };
    const explicit = await registry();
    const explicitPipeline = JSON.stringify(compileReportingPipeline(principal, query, explicit));
    expect(explicitPipeline).not.to.include('$dateCreated');
    expect(explicitPipeline).to.include(JSON.stringify({ $literal: 'createdOn' }));

    const catalogue = await registry();
    const created = catalogue.fields.get('created')!;
    catalogue.fields.set('created', { ...created, catalogueId: 'record:createdOn' });
    const cataloguePipeline = JSON.stringify(compileReportingPipeline(principal, query, catalogue));
    expect(cataloguePipeline).to.include(JSON.stringify({ $ifNull: ['$metaMetadata.createdOn', '$dateCreated'] }));
  });
});
