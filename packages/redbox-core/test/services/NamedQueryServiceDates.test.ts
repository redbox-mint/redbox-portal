import { randomUUID } from 'node:crypto';
import { expect } from 'chai';
import { MongoClient } from 'mongodb';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { NamedQueryConfig as QueryConfig, Services } from '../../src/queries/NamedQueries.js';
import {
  initializePersistence,
  cleanupPersistence,
  ensureStoragePersistenceIndexes,
} from '../../src/persistence/runtime.js';
import { initializeStoragePersistence } from '../../src/persistence/storage/runtime.js';
import { postgresqlDatabase, postgresqlPrismaDatabase } from '../../src/persistence/postgresqlRuntime.js';
import { postgresqlRecordDocuments } from '../../src/persistence/storage/PostgresqlRecordDocuments.js';
import { postgresqlRepositoryGroups } from '../../src/persistence/prisma/postgresqlSelection.js';
import { executeNamedQuery, namedQueryTarget } from '../../src/persistence/reference/NamedQueryExecution.js';

for (const [backend, url] of [
  ['MongoDB', process.env.NAMED_QUERY_TEST_MONGO_URL ?? process.env.PERSISTENCE_TEST_MONGO_URL],
  ['PostgreSQL', process.env.REDBOX_PRISMA_POSTGRESQL_TEST_URL],
] as const) {
  (url ? describe : describe.skip)(`Named query dates on ${backend}`, function () {
    this.timeout(30000);
    const postgres = backend === 'PostgreSQL';
    const brand = { id: randomUUID(), name: 'date-test-brand', css: '', roles: [] };
    const databaseName = 'dates_' + brand.id.replaceAll('-', '');
    const address = new URL(url ?? 'mongodb://localhost');
    if (!postgres) address.pathname = '/' + databaseName;
    const app = {
      config: {
        datastores: postgres
          ? { postgresql: { url, groups: [...postgresqlRepositoryGroups] } }
          : { mongodb: { url: address.href }, redboxStorage: { url: address.href } },
      },
      log: nothingLogger,
    };
    let client: MongoClient | undefined;
    const service = new Services.NamedQueryService({
      usage: async () => Object.create(null),
      get queries(): never {
        throw new Error('Unexpected saved query lookup');
      },
      config: {},
      log: nothingLogger,
      target: name => namedQueryTarget(app, name),
      execute: (request, count) => executeNamedQuery(app, request, count),
    });
    const cutoff = '2016-10-25T12:30:51.151+10:00';
    const equalIds = [
      'equal-local',
      'equal-z',
      'equal-utc-offset',
      'equal-other-offset',
      ...(postgres ? [] : ['equal-bson']),
    ];
    const fixtures = [
      { id: 'before', value: '2016-10-25T12:30:51.150+10:00' },
      { id: 'equal-local', value: cutoff },
      { id: 'equal-z', value: '2016-10-25T02:30:51.151Z' },
      { id: 'equal-utc-offset', value: '2016-10-25T02:30:51.151+00:00' },
      { id: 'equal-other-offset', value: '2016-10-25T13:30:51.151+11:00' },
      { id: 'equal-bson', value: new Date('2016-10-25T02:30:51.151Z') },
      { id: 'after', value: '2016-10-25T02:30:51.152Z' },
      { id: 'date-only', value: '2016-10-25' },
      { id: 'null', value: null },
      { id: 'missing' },
      { id: 'invalid', value: 'invalid-date' },
    ].filter(row => !postgres || !(row.value instanceof Date));

    const records = [...fixtures, { id: 'other-brand', value: cutoff }].map(({ id, value }) => ({
      redboxOid: brand.id + '-' + id,
      metadata: { title: id },
      metaMetadata: {
        brandId: id === 'other-brand' ? randomUUID() : brand.id,
        ...(value === undefined ? {} : { lastSaveDate: value }),
      },
      ...(value === undefined ? {} : { lastSaveDate: value }),
    }));
    before(async () => {
      if (postgres) expect(address.pathname).to.equal('/redbox_prisma_test');
      await initializePersistence(app);
      if (!postgres) await ensureStoragePersistenceIndexes(app);
      await initializeStoragePersistence(app);
      if (postgres) {
        const db = await postgresqlPrismaDatabase(app, url!);
        const identities = postgresqlRecordDocuments(db, 'recordidentity'),
          active = postgresqlRecordDocuments(db, 'record');
        for (const record of records) {
          await identities.insertOne({ redboxOid: record.redboxOid });
          await active.insertOne(record);
        }
      } else {
        client = await new MongoClient(address.href).connect();
        await client.db(databaseName).collection('record').insertMany(records);
      }
    });
    after(async () => {
      try {
        if (postgres && address.pathname === '/redbox_prisma_test') {
          const db = postgresqlDatabase(app, url!);
          const ids = records.map(record => record.redboxOid);
          await db.query('DELETE FROM redbox.record WHERE "redboxOid" = ANY($1::text[])', [ids]);
          await db.query('DELETE FROM redbox.recordidentity WHERE "redboxOid" = ANY($1::text[])', [ids]);
        } else if (client) await client.db(databaseName).dropDatabase();
      } finally {
        await client?.close();
        await cleanupPersistence(app);
      }
    });
    const query = async (
      operator: string,
      path = 'lastSaveDate',
      type: 'date' | 'string' = 'date',
      value: string | undefined = cutoff
    ) => {
      const result = await service.performNamedQuery(
        'metaMetadata.brandId',
        {},
        'record',
        { [path]: null },
        new QueryConfig({
          queryParams: { bound: { path, type, queryType: operator, format: 'ISODate', whenUndefined: 'ignore' } },
        }).queryParams,
        value === undefined ? {} : { bound: value },
        brand,
        0,
        100
      );
      expect(result.summary.numFound).to.equal(result.records.length);
      return result.records.map(record => record.title).sort();
    };

    it('includes equivalent ISO offsets and BSON dates at an inclusive lower bound, preserving the millisecond boundary and brand', async function () {
      expect(await query('>=')).to.deep.equal([...equalIds, 'after'].sort());
    });

    it('excludes missing, null and invalid dates from an upper bound', async function () {
      expect(await query('<=')).to.deep.equal([...equalIds, 'before', 'date-only'].sort());
    });

    it('preserves strict comparisons at the same instant', async function () {
      expect(await query('>')).to.deep.equal(['after']);
      expect(await query('<')).to.deep.equal(['before', 'date-only']);
    });

    it('compares scalar date equality as instants across ISO offsets and BSON dates', async function () {
      expect(await query('')).to.deep.equal([...equalIds].sort());
      expect(await query('', 'metaMetadata.lastSaveDate')).to.deep.equal([...equalIds].sort());
      expect(await query('', 'lastSaveDate', 'date', 'invalid-bound')).to.deep.equal([]);
    });

    it('compares explicit equality and inequality as instants, excluding invalid stored dates', async function () {
      expect(await query('$eq')).to.deep.equal([...equalIds].sort());
      expect(await query('!=')).to.deep.equal(['after', 'before', 'date-only']);
      expect(await query('$ne')).to.deep.equal(['after', 'before', 'date-only']);
    });

    it('retains ignored-filter semantics for a null scalar parameter', async function () {
      const mongoQuery = { lastSaveDate: null };
      const result = await service.performNamedQuery(
        'metaMetadata.brandId',
        {},
        'record',
        mongoQuery,
        new QueryConfig({
          queryParams: {
            bound: { path: 'lastSaveDate', type: 'date', queryType: '', format: 'ISODate', whenUndefined: 'ignore' },
          },
        }).queryParams,
        { bound: null },
        brand,
        0,
        100
      );
      expect(result.records.map(record => record.title).sort()).to.deep.equal(
        fixtures.map(fixture => fixture.id).sort()
      );
      expect(result.summary.numFound).to.equal(fixtures.length);
      expect(mongoQuery).not.to.have.property('lastSaveDate');
    });

    it('converts nested date fields without changing stored values', async function () {
      expect(await query('>=', 'metaMetadata.lastSaveDate')).to.deep.equal([...equalIds, 'after'].sort());
      const local = { redboxOid: brand.id + '-equal-local' };
      if (postgres) {
        const db = await postgresqlPrismaDatabase(app, url!);
        expect((await postgresqlRecordDocuments(db, 'record').findOne(local))?.lastSaveDate).to.equal(cutoff);
      } else {
        const collection = client!.db(databaseName).collection('record');
        expect((await collection.findOne(local))?.lastSaveDate).to.equal(cutoff);
        expect((await collection.findOne({ redboxOid: brand.id + '-equal-bson' }))?.lastSaveDate).to.be.instanceOf(
          Date
        );
      }
    });

    for (const reverse of [false, true]) {
      for (const scenario of [
        { name: 'only the lower bound', params: { lower: cutoff }, expected: [...equalIds, 'after'] },
        { name: 'only the upper bound', params: { upper: cutoff }, expected: [...equalIds, 'before', 'date-only'] },
        { name: 'both bounds', params: { lower: cutoff, upper: cutoff }, expected: equalIds },
        { name: 'neither bound', params: {}, expected: fixtures.map(fixture => fixture.id) },
      ]) {
        it(`applies ${scenario.name} on one field with ${reverse ? 'upper' : 'lower'} declared first`, async function () {
          const definitions = [
            [
              'lower',
              { path: 'lastSaveDate', type: 'date', queryType: '>=', format: 'ISODate', whenUndefined: 'ignore' },
            ],
            [
              'upper',
              { path: 'lastSaveDate', type: 'date', queryType: '<=', format: 'ISODate', whenUndefined: 'ignore' },
            ],
          ];
          if (reverse) definitions.reverse();
          const mongoQuery = { lastSaveDate: null };
          const result = await service.performNamedQuery(
            'metaMetadata.brandId',
            {},
            'record',
            mongoQuery,
            new QueryConfig({ queryParams: Object.fromEntries(definitions) }).queryParams,
            scenario.params,
            brand,
            0,
            100
          );
          expect(result.records.map(record => record.title).sort()).to.deep.equal([...scenario.expected].sort());
          expect(result.summary.numFound).to.equal(scenario.expected.length);
          if (Object.keys(scenario.params).length === 0) {
            expect(mongoQuery).not.to.have.property('lastSaveDate');
          }
        });
      }

      it(`preserves a static comparison alongside an omitted date bound with ${reverse ? 'upper' : 'lower'} declared first`, async function () {
        const definitions = [
          [
            'lower',
            { path: 'lastSaveDate', type: 'date', queryType: '>=', format: 'ISODate', whenUndefined: 'ignore' },
          ],
          [
            'upper',
            { path: 'lastSaveDate', type: 'date', queryType: '<=', format: 'ISODate', whenUndefined: 'ignore' },
          ],
        ];
        if (reverse) definitions.reverse();
        const queryParams = new QueryConfig({ queryParams: Object.fromEntries(definitions) }).queryParams;
        for (const params of [{ lower: cutoff }, {}]) {
          const result = await service.performNamedQuery(
            'metaMetadata.brandId',
            {},
            'record',
            { lastSaveDate: { '<': '2016-10-25T02:30:51.152Z' } },
            queryParams,
            params,
            brand,
            0,
            100
          );
          const expected = 'lower' in params ? equalIds : [...equalIds, 'before', 'date-only'];
          expect(result.records.map(record => record.title).sort()).to.deep.equal([...expected].sort());
          expect(result.summary.numFound).to.equal(expected.length);
        }
      });
    }

    it('retains lexical comparison when a parameter is configured as a string', async function () {
      expect(await query('>=', 'lastSaveDate', 'string')).to.deep.equal([
        'equal-local',
        'equal-other-offset',
        'invalid',
      ]);
    });

    it('does not add a date restriction for an omitted ignored parameter', async function () {
      const result = await service.performNamedQuery(
        'metaMetadata.brandId',
        {},
        'record',
        { lastSaveDate: null },
        new QueryConfig({
          queryParams: {
            bound: { path: 'lastSaveDate', type: 'date', queryType: '>=', format: 'ISODate', whenUndefined: 'ignore' },
          },
        }).queryParams,
        {},
        brand,
        0,
        100
      );
      expect(result.records.map(record => record.title).sort()).to.deep.equal(
        fixtures.map(fixture => fixture.id).sort()
      );
    });

    it('counts matching instants before limiting a page', async () => {
      const result = await service.performNamedQuery(
        'metaMetadata.brandId',
        {},
        'record',
        { lastSaveDate: null },
        new QueryConfig({ queryParams: { at: { path: 'lastSaveDate', type: 'date', queryType: '$eq' } } }).queryParams,
        { at: cutoff },
        brand,
        1,
        2
      );
      expect(result.summary.numFound).to.equal(equalIds.length);
      expect(result.records).to.have.length(2);
      for (const record of result.records) expect(equalIds).to.include(record.title);
    });

    it('returns no matches for an invalid date bound', async function () {
      expect(await query('>=', 'lastSaveDate', 'date', 'invalid-bound')).to.deep.equal([]);
    });
  });
}
