import { BrandingModel } from '../../src/model/storage/BrandingModel.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { of } from 'rxjs';
import type { PortalApplicationContext } from '../../src/application/portal/application.js';
import { portalReporting } from '../../src/application/portal/reporting.js';
import { initializePersistence, cleanupPersistence, mongoDatabase } from '../../src/persistence/runtime.js';
import { postgresqlRecords } from '../../src/persistence/storage/postgresqlRecords.js';
import { hasViewAccess } from '../../src/records/access.js';
import { reportingProvider } from '../../src/persistence/storage/reporting.js';
import { reportingPrincipal } from '../../src/reporting/authorization.js';
import { runtimeInput, principal, registry, storedRecord } from './fixtures.js';

for (const [backend, url] of [
  ['Mongo', process.env.REDBOX_REPORTING_MONGO_URL],
  ['PostgreSQL', process.env.REDBOX_PRISMA_POSTGRESQL_TEST_URL],
] as const) {
  (url ? describe : describe.skip)(`Portal reporting with ${backend} storage`, function () {
    this.timeout(30000);
    const scope = randomUUID();
    const actor = reportingPrincipal(
      Object.assign(new BrandingModel(), principal.brand, { id: scope }),
      principal.user
    );
    const database = 'reporting_' + scope.replaceAll('-', '');
    const datastores =
      backend === 'Mongo' ? { redboxStorage: { url, database } } : { postgresql: { url, groups: ['record'] } };
    const owner = { config: { datastores }, log: nothingLogger };
    const records = new Map<string, ReturnType<typeof storedRecord>>();
    let service: ReturnType<typeof portalReporting>;
    let revoked: string | undefined;
    let cleanup: (() => Promise<void>) | undefined;
    before(async () => {
      if (backend === 'PostgreSQL') assert.equal(new URL(url!).pathname, '/redbox_prisma_test');
      await initializePersistence(owner);
      const input = runtimeInput();
      input.sources.forms.getFormByName = name =>
        of({
          id: name,
          name,
          branding: scope,
          configuration: {
            name,
            type: 'rdmp',
            componentDefinitions: ['faculty', 'tags', 'amount', 'sensitiveData'].map(key => ({
              name: key,
              component: { class: 'SimpleInputComponent' as const },
              model: { class: 'SimpleInputModel' as const, config: {} },
            })),
          },
        });
      const portal = {
        owner,
        log: nothingLogger,
        config: input.config,
        data: {
          reference: { registry: input.registry, forms: { get: () => input.sources.forms } },
          records: {
            get: () => ({
              getMeta: async (oid: string) => records.get(oid),
              hasViewAccess: (...args: Parameters<typeof hasViewAccess>) =>
                args[3].redboxOid !== revoked && hasViewAccess(...args),
            }),
          },
        },
      } as unknown as PortalApplicationContext;
      service = portalReporting(portal);
      assert.equal(portalReporting(portal), service);
      const add = (suffix: string) => {
        const row = storedRecord(scope + '-' + suffix);
        row.metaMetadata.brandId = scope;
        records.set(row.redboxOid, row);
        return row;
      };
      add('a').metadata['exact.key'] = 'literal';
      const b = add('b');
      b.workflow.stage = 'accepted';
      b.authorization.view = [];
      b.authorization.editRoles = ['Reporter'];
      b.metadata = { faculty: "O'Brien", tags: [], amount: 50, sensitiveData: false };
      b.metaMetadata.createdOn = '2026-02-01T00:30:00+01:00';
      add('hidden').authorization.view = ['bob'];
      add('different-case').authorization.view = ['ALICE'];
      add('foreign').metaMetadata.brandId = 'other-' + scope;
      add('different').metaMetadata.type = 'other';
      add('historical').metaMetadata.form = 'obsolete';
      if (backend === 'Mongo') {
        const db = await mongoDatabase(owner, 'redboxStorage');
        assert.equal(db.databaseName, database);
        cleanup = async () => {
          await db.dropDatabase();
        };
        const collection = await db.createCollection('record', { collation: { locale: 'en', strength: 2 } });
        await collection.insertMany([...records.values()]);
      } else {
        const db = (await postgresqlRecords(owner))!;
        cleanup = async () => {
          for (const redboxOid of records.keys()) {
            await db.active.deleteOne({ redboxOid });
            await db.identity.deleteOne({ redboxOid });
          }
        };
        for (const { id: _id, ...row } of records.values()) {
          await db.identity.insertOne({ redboxOid: row.redboxOid });
          await db.active.insertOne(row);
        }
      }
    });
    after(async () => {
      try {
        await cleanup?.();
      } finally {
        await cleanupPersistence(owner);
      }
    });
    it('applies brand, type, user, role and form scope before counting or grouping', async () => {
      assert.deepEqual(await service.count(actor, { recordType: 'rdmp' }), { count: 3 });
      assert.deepEqual(
        await service.count(actor, {
          recordType: 'rdmp',
          filters: [{ field: 'faculty', operator: 'eq', value: "O'Brien" }],
        }),
        { count: 1 }
      );
      const result = await service.group(actor, {
        recordType: 'rdmp',
        groupBy: ['faculty', 'sensitiveData'],
        metrics: [
          { operation: 'count' },
          { operation: 'sum', field: 'amount', id: 'total' },
          { operation: 'average', field: 'amount', id: 'mean' },
        ],
        sort: { by: 'total', direction: 'desc' },
      });
      assert.deepEqual(result, {
        total: 2,
        returned: 2,
        truncated: false,
        offset: 0,
        items: [
          { dimensions: { faculty: 'A', sensitiveData: true }, metrics: { count: 1, total: 100, mean: 100 } },
          { dimensions: { faculty: "O'Brien", sensitiveData: false }, metrics: { count: 1, total: 50, mean: 50 } },
        ],
      });
    });
    it('deduplicates array dimensions and preserves the missing bucket, offsets and UTC date ranges', async () => {
      const result = await service.group(actor, {
        recordType: 'rdmp',
        groupBy: ['tags'],
        pagination: { offset: 0, limit: 2 },
      });
      assert.deepEqual(result, {
        total: 3,
        returned: 2,
        truncated: true,
        offset: 0,
        items: [
          { dimensions: { tags: null }, metrics: { count: 1 } },
          { dimensions: { tags: 'ai' }, metrics: { count: 1 } },
        ],
      });
      assert.deepEqual(
        await service.count(actor, {
          recordType: 'rdmp',
          filters: [{ field: 'tags', operator: 'missing', value: true }],
        }),
        { count: 1 }
      );
      assert.deepEqual(
        await service.count(actor, {
          recordType: 'rdmp',
          filters: [{ field: 'tags', operator: 'in', values: ['ml', 'ai'] }],
        }),
        { count: 1 }
      );
      assert.deepEqual(
        await service.timeSeries(actor, {
          recordType: 'rdmp',
          dateHistogram: {
            field: 'created',
            interval: 'month',
            start: '2026-01-01',
            end: '2026-02-01',
          },
        }),
        {
          total: 1,
          returned: 1,
          truncated: false,
          offset: 0,
          items: [{ dimensions: { bucket: '2026-01' }, metrics: { count: 3 } }],
        }
      );
    });
    it('matches exact tokens and workflow/form pairs, and validates filters in storage', async () => {
      const provider = reportingProvider(owner, async (caller, type) => {
        const fields = await registry(caller, type);
        fields.fields.set('literal', {
          id: 'literal',
          label: 'Literal',
          path: 'metadata.exact.key',
          tokens: ['metadata', 'exact.key'],
          type: 'category',
          operations: ['filter', 'group'],
        });
        return { ...fields, variants: [{ workflowStage: 'draft', form: 'rdmp-view' }] };
      });
      const query = { recordType: 'rdmp', operation: 'count' } as const;
      assert.deepEqual(
        await provider.executeReporting(actor, {
          ...query,
          filters: [
            { field: 'literal', operator: 'eq', value: 'literal' },
            { field: 'amount', operator: 'in', values: [50, 100] },
            { field: 'sensitiveData', operator: 'eq', value: true },
            { field: 'created', operator: 'between', start: '2026-01-01', end: '2026-02-01' },
          ],
        }),
        { count: 1 }
      );
      assert.deepEqual(
        await provider.executeReporting(actor, {
          ...query,
          filters: [{ field: 'faculty', operator: 'missing', value: false }],
        }),
        { count: 1 }
      );
      await assert.rejects(
        provider.executeReporting(actor, {
          ...query,
          filters: [{ field: 'hidden', operator: 'missing', value: false }],
        }),
        { code: 'INVALID_QUERY' }
      );
    });
    it('reauthorizes the page and withholds metadata outside configured coverage', async () => {
      revoked = scope + '-a';
      const page = await service.execute(actor, { recordType: 'rdmp', operation: 'records' });
      assert.ok('items' in page);
      assert.equal(page.total, 3);
      assert.equal(page.returned, 2);
      assert.deepEqual(
        page.items.map(row => 'oid' in row && row.oid),
        [scope + '-b', scope + '-historical']
      );
      assert.ok('fields' in page.items[1] && page.items[1].fields.faculty === null);
      assert.deepEqual(
        await service.execute(actor, { recordType: 'rdmp', operation: 'records', pagination: { offset: 10 } }),
        { total: 3, returned: 0, truncated: false, offset: 10, items: [] }
      );
    });
  });
}
