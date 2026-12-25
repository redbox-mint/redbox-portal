import { recordRepresentationRevision } from '@researchdatabox/redbox-core';
import { expect } from 'chai';
import { randomUUID } from 'node:crypto';
import { MongoClient, ObjectId } from 'mongodb';
import { prismaStorage } from '../helpers/prismaStorage';
import type { PrismaStorage } from '../../src/persistence/PrismaStorage';

const mongoUrl = process.env.MONGO_TEST_URL;
const describeMongo = mongoUrl ? describe : describe.skip;

describeMongo('Record pagination with MongoDB', function () {
  this.timeout(30_000);

  const recordCount = 3068;
  const pageSize = 20;
  const brand = { id: 'pagination-test', name: 'Pagination test', css: '', roles: [] };
  const username = 'pagination-user';
  const databaseName = `redbox_pagination_test_${randomUUID().replace(/-/g, '')}`;
  let client: MongoClient;
  let service: Awaited<ReturnType<typeof prismaStorage>>;
  let originalExportPageSize: number;

  // Large groups of equal timestamps cross page boundaries. OIDs deliberately
  // run opposite to _id order so the tie-breaker is observable.
  const fixtures = Array.from({ length: recordCount }, (_, index) => ({
    _id: new ObjectId(index.toString(16).padStart(24, '0')),
    redboxOid: `record-${String(recordCount - index).padStart(4, '0')}`,
    dateCreated: index < recordCount / 2 ? '2026-08-02T00:00:00Z' : '2026-08-01T00:00:00Z',
    lastSaveDate: index < recordCount / 2 ? '2026-09-01T00:00:00Z' : '2026-09-02T00:00:00Z',
    metadata: { title: index < recordCount / 2 ? 'Zebra' : 'Alpha' },
    metaMetadata: { brandId: brand.id, type: 'rdmp', packageType: 'rdmp' },
    authorization: { view: [username] },
  }));
  const fixtureOids = fixtures.map(record => record.redboxOid);
  const expectedOids = [...fixtureOids.slice(recordCount / 2), ...fixtureOids.slice(0, recordCount / 2)];

  before(async function () {
    originalExportPageSize = sails.config.record.export.maxRecords;
    sails.config.record.export.maxRecords = pageSize;
    client = new MongoClient(mongoUrl!, { serverSelectionTimeoutMS: 5000 });
    await client.connect();
    const database = client.db(databaseName);
    service = await prismaStorage(client, databaseName);
    await database.collection('record').insertMany(fixtures);
    await database.collection('deletedrecord').insertMany(fixtures.map((record, index) => ({
      _id: record._id,
      redboxOid: record.redboxOid,
      dateDeleted: index < recordCount / 2 ? '2026-09-04T00:00:00Z' : '2026-09-03T00:00:00Z',
      // Match RecordsService.lifecycleSnapshot: physical IDs are not embedded
      // in the Json record snapshot.
      deletedRecordMetadata: Object.fromEntries(Object.entries(record).filter(([key]) => key !== '_id')),
    })));
  });

  after(async function () {
    await service?.testClose?.();
    sails.config.record.export.maxRecords = originalExportPageSize;
    if (client) {
      // Drop only the uniquely named database created by this test run.
      await client.db(databaseName).dropDatabase();
      await client.close();
    }
  });

  it('preserves absent, null and numeric revisions in active and deleted lists', async function () {
    const revisions = [undefined, null, 0, 1];
    for (const name of ['record', 'deletedrecord'] as const) {
      const collection = client.db(databaseName).collection(name);
      const documents = name === 'record' ? service.recordCol : service.deletedRecordCol;
      const prefix = randomUUID();
      const rows = revisions.map((revision, index) => {
        const metadata = { title: String(index) };
        return {
          _id: new ObjectId(),
          redboxOid: prefix + index,
          ...(name === 'record' ? { metadata } : { deletedRecordMetadata: { metadata } }),
          ...(revision === undefined ? {} : { revision }),
        };
      });
      const ids = rows.map(row => row._id);
      const oids = rows.map(row => row.redboxOid);
      const title = name === 'record' ? 'metadata.title' : 'deletedRecordMetadata.metadata.title';
      try {
        await collection.insertMany(rows);
        for (const field of [undefined, 'redboxOid', title]) {
          const result = await documents.list(
            { redboxOid: { $in: oids } },
            field ? { sort: { [field]: -1 }, limit: rows.length } : {}
          );
          expect(result.map(row => row.redboxOid)).to.have.members(oids);
          if (field) expect(result.map(row => row.redboxOid)).to.deep.equal([...oids].reverse());
          for (const row of result) {
            const revision = revisions[oids.indexOf(row.redboxOid)];
            expect(Object.hasOwn(row, 'revision')).to.equal(revision !== undefined);
            expect(row.revision).to.equal(revision);
            if (revision === null) {
              expect(() => recordRepresentationRevision(row)).to.throw(TypeError);
            } else {
              expect(recordRepresentationRevision(row)).to.equal(revision ?? 0);
            }
          }
        }
      } finally {
        await collection.deleteMany({ _id: { $in: ids } });
      }
    }
  });

  for (const method of ['getRecords', 'getDeletedRecords'] as const) {
    for (const sort of [undefined, 'lastSaveDate:1']) {
      it(`${method} returns every record once with ${sort ?? 'default sorting'}`, async function () {
        const oids: unknown[] = [];
        // Read the partial final page and the empty page after it.
        for (let start = 0; start < recordCount + pageSize; start += pageSize) {
          const result = await service[method](
            undefined, undefined, start, pageSize, username, [], brand,
            undefined, undefined, sort
          );
          expect(result.totalItems).to.equal(recordCount);
          oids.push(...result.items.map(record => record.redboxOid));
          if (start >= recordCount) expect(result.items).to.have.length(0);
        }
        expect(oids).to.have.length(recordCount);
        expect(new Set(oids).size).to.equal(recordCount);
        const expectedOrder = sort ? fixtureOids : expectedOids;
        expect(oids).to.deep.equal(expectedOrder);
      });
    }
  }

  for (const [sort, expected] of [
    ['metadata.title:1', expectedOids],
    ['dateDeleted:-1', fixtureOids],
    ['redboxOid:1', [...fixtureOids].reverse()],
    ['title:1', expectedOids],
    ['title:-1', fixtureOids],
    ['dateCreatedDisplay:1', expectedOids],
    ['dateCreatedDisplay:-1', fixtureOids],
    ['dateModifiedDisplay:1', fixtureOids],
    ['dateModifiedDisplay:-1', expectedOids],
    ['dateDeletedDisplay:1', expectedOids],
    ['dateDeletedDisplay:-1', fixtureOids],
  ] as const) {
    it(`sorts deleted records by the stored values for ${sort}`, async function () {
      const oids: unknown[] = [];
      for (let start = 0; start < recordCount; start += pageSize) {
        const result = await service.getDeletedRecords(
          undefined, undefined, start, pageSize, username, [], brand, undefined, undefined, sort
        );
        oids.push(...result.items.map(record => record.redboxOid));
      }
      expect(oids).to.deep.equal(expected);
    });
  }

  describe('deleted title filtering', function () {
    const filterPackage = 'deleted-title-filter-test';
    const titleFixtures = [
      { suffix: 'match', title: 'Title.[x]' },
      { suffix: 'regex-decoy', title: 'Titleax' },
      { suffix: 'brand-denied', title: 'Title.[x]', brandId: 'other-brand' },
      { suffix: 'access-denied', title: 'Title.[x]', viewer: 'other-user' },
      { suffix: 'type-denied', title: 'Title.[x]', type: 'publication' },
      { suffix: 'workflow-denied', title: 'Title.[x]', stage: 'submitted' },
      { suffix: 'package-denied', title: 'Title.[x]', packageType: 'other-package' },
    ].map(fixture => ({
      _id: new ObjectId(),
      redboxOid: `title-filter-${fixture.suffix}`,
      deletedRecordMetadata: {
        metadata: { title: fixture.title },
        metaMetadata: {
          brandId: fixture.brandId ?? brand.id,
          type: fixture.type ?? 'rdmp',
          packageType: fixture.packageType ?? filterPackage,
        },
        workflow: { stage: fixture.stage ?? 'draft' },
        authorization: { view: [fixture.viewer ?? username] },
      },
    }));

    before(async function () {
      await client.db(databaseName).collection('deletedrecord').insertMany(titleFixtures);
    });

    after(async function () {
      await client.db(databaseName).collection('deletedrecord').deleteMany({ _id: { $in: titleFixtures.map(fixture => fixture._id) } });
    });

    for (const field of ['title', 'deletedRecordMetadata.metadata.title']) {
      for (const mode of ['equal', 'regex']) {
        it(`finds only the authorized matching title using ${field} and ${mode}`, async function () {
          const result = await service.getDeletedRecords('draft', ['rdmp'], 0, 20, username, [], brand,
            undefined, [filterPackage], undefined, [field], 'Title.[x]', mode);
          expect(result.totalItems).to.equal(1);
          expect(result.items.map(record => record.redboxOid)).to.deep.equal(['title-filter-match']);
        });
      }
    }
  });

  for (const format of ['csv', 'json']) {
    it(`exports every record once as ${format} when timestamps tie`, async function () {
      let output = '';
      for await (const chunk of service.exportAllPlans(username, [], brand, format, null, null, 'rdmp')) {
        output += String(chunk);
      }
      let oids: string[];
      if (format === 'json') {
        const result: { records: { redboxOid: string }[] } = JSON.parse(output);
        oids = result.records.map(record => record.redboxOid);
      } else {
        // Fixture OIDs and column names contain no commas or line breaks.
        const [header, ...rows] = output.trim().split(/\r?\n/);
        const oidColumn = header.split(',').indexOf('"redboxOid"');
        expect(oidColumn).to.be.greaterThan(-1);
        oids = rows.map(row => JSON.parse(row.split(',')[oidColumn]));
      }
      expect(oids).to.have.length(recordCount);
      expect(new Set(oids).size).to.equal(recordCount);
      expect(oids).to.deep.equal(expectedOids);
    });
  }

  it('preserves absent wrapper brand and revision fields on deleted record reads', async function () {
    const collection = client.db(databaseName).collection('deletedrecord');
    const documents = service.deletedRecordCol;
    const otherBrand = { ...brand, id: randomUUID() };
    const combinations = [
      [brand.id, undefined],
      [undefined, 7],
      [undefined, undefined],
      [brand.id, null],
      [brand.id, 0],
      [brand.id, 7],
      [null, 7]
    ] as const;
    const rows = combinations.map(([brandId, revision]) => {
      const redboxOid = randomUUID();
      return {
        _id: new ObjectId(),
        redboxOid,
        ...(brandId === undefined ? {} : { brandId }),
        ...(revision === undefined ? {} : { revision }),
        deletedRecordMetadata: { redboxOid, metaMetadata: { brandId: brand.id }, revision: 41 }
      };
    });
    const scope = { _id: { $in: rows.map(row => row._id) } };
    try {
      await collection.insertMany(rows);
      const listed = await documents.list(scope);
      expect(listed).to.have.length(rows.length);
      expect(await documents.findOne({ _id: new ObjectId() })).to.equal(null);
      expect(await service.getTombstone(brand, randomUUID())).to.equal(null);
      for (const [index, row] of rows.entries()) {
        const [brandId, revision] = combinations[index];
        const single = await documents.findOne({ _id: row._id });
        expect(single?.redboxOid).to.equal(row.redboxOid);
        const item = listed.find(value => value.redboxOid === row.redboxOid);
        expect(item).to.deep.equal(single);
        const tombstone = await service.getTombstone(brand, row.redboxOid);
        expect(await service.getTombstone(otherBrand, row.redboxOid)).to.equal(null);
        if (brandId === null) expect(tombstone).to.equal(null);
        else expect(tombstone).to.deep.equal(single);
        for (const value of [single, item, tombstone]) {
          if (!value) continue;
          expect(Object.hasOwn(value, 'brandId')).to.equal(brandId !== undefined);
          expect(value.brandId).to.equal(brandId);
          expect(Object.hasOwn(value, 'revision')).to.equal(revision !== undefined);
          expect(value.revision).to.equal(revision);
          expect(value.deletedRecordMetadata.revision).to.equal(41);
          if (revision === null) expect(() => recordRepresentationRevision(value)).to.throw(TypeError);
          else expect(recordRepresentationRevision(value)).to.equal(revision ?? 0);
        }
      }
      expect(await collection.find(scope).toArray()).to.have.deep.members(rows);
    } finally {
      await collection.deleteMany(scope);
    }
  });
});
