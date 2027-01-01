import { expect } from 'chai';
import { randomUUID } from 'node:crypto';
import { MongoClient, ObjectId } from 'mongodb';
import { prismaStorage } from '../helpers/prismaStorage.js';
import type { PrismaStorage } from '../../src/persistence/PrismaStorage.js';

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
    client = new MongoClient(mongoUrl!, { serverSelectionTimeoutMS: 5000 });
    await client.connect();
    const database = client.db(databaseName);
    service = await prismaStorage(client, databaseName, pageSize);
    await database.collection('record').insertMany(fixtures);
    await database.collection('deletedrecord').insertMany(
      fixtures.map((record, index) => ({
        _id: record._id,
        redboxOid: record.redboxOid,
        dateDeleted: index < recordCount / 2 ? '2026-09-04T00:00:00Z' : '2026-09-03T00:00:00Z',
        // Match RecordsService.lifecycleSnapshot: physical IDs are not embedded
        // in the Json record snapshot.
        deletedRecordMetadata: Object.fromEntries(Object.entries(record).filter(([key]) => key !== '_id')),
      }))
    );
  });

  after(async function () {
    await service?.testClose?.();
    if (client) {
      // Drop only the uniquely named database created by this test run.
      await client.db(databaseName).dropDatabase();
      await client.close();
    }
  });

  it('applies literal dashboard OR filters inside brand, workflow and access constraints', async function () {
    const prefix = randomUUID();
    const collection = client.db(databaseName).collection('record');
    const rows = ['visible', 'hidden', 'foreign', 'archived'].map(kind => ({
      redboxOid: prefix + kind,
      metaMetadata: { brandId: kind === 'foreign' ? 'other' : brand.id, type: 'party' },
      workflow: { stage: kind === 'archived' ? 'archived' : 'draft' },
      authorization: { view: [kind === 'hidden' ? 'other' : username] },
      metadata: { fullName: prefix + ' Name', email: prefix + '@example.test' },
    }));
    await collection.insertMany(rows);
    try {
      const search = (text: string, mode?: string) =>
        service.getRecords(
          'draft',
          'party',
          0,
          25,
          username,
          [],
          brand,
          undefined,
          undefined,
          undefined,
          ['metadata.fullName', 'metadata.email'],
          text,
          mode
        );
      for (const mode of [undefined, 'all', 'regex', 'equal']) {
        expect((await search(prefix + ' Name', mode)).totalItems).to.equal(0);
      }
      expect((await search(prefix, 'all')).totalItems).to.equal(1);
      expect((await search(prefix + '.*', 'any')).totalItems).to.equal(0);
      for (const text of [prefix + ' name', prefix + '@example.test']) {
        const result = await search(text, 'any');
        expect(result.totalItems).to.equal(1);
        expect(result.items[0].redboxOid).to.equal(prefix + 'visible');
      }
    } finally {
      await collection.deleteMany({ redboxOid: { $in: rows.map(row => row.redboxOid) } });
    }
  });

  it('reads the committed source signature when looking up a harvested record', async () => {
    const harvestId = randomUUID();
    const harvestSource = {
      algorithm: 'redbox-legacy-harvest-source-v2',
      mode: 'replace',
      metadataHash: 'source',
      actorHash: 'actor',
    };
    const collection = client.db(databaseName).collection('record');
    const { insertedId } = await collection.insertOne({
      redboxOid: randomUUID(),
      harvestId,
      harvestSource,
      authorization: { view: [username] },
      metaMetadata: { brandId: brand.id, type: 'harvest-test' },
    });
    try {
      const records = await service.findHarvestRecords([harvestId], 'harvest-test', brand.id);
      expect(records).to.have.length(1);
      expect(records[0].harvestSource).to.deep.equal(harvestSource);
      const page = await service.getRecords('', 'harvest-test', 0, 10, username, [], brand);
      expect(page.items).to.have.length(1);
      expect(page.items[0]).not.to.have.property('harvestSource');
      for (const format of ['json', 'csv']) {
        const chunks: Buffer[] = [];
        for await (const chunk of service.exportAllPlans(username, [], brand, format, null, null, 'harvest-test')) {
          chunks.push(Buffer.from(chunk));
        }
        const output = Buffer.concat(chunks).toString('utf8');
        expect(output).to.include(harvestId);
        expect(output).not.to.include('harvestSource');
        expect(output).not.to.include('actorHash');
      }
    } finally {
      await collection.deleteOne({ _id: insertedId });
    }
  });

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
      await client
        .db(databaseName)
        .collection('deletedrecord')
        .deleteMany({ _id: { $in: titleFixtures.map(fixture => fixture._id) } });
    });

    for (const field of ['title', 'deletedRecordMetadata.metadata.title']) {
      for (const mode of ['equal', 'regex']) {
        it(`finds only the authorized matching title using ${field} and ${mode}`, async function () {
          const result = await service.getDeletedRecords(
            'draft',
            ['rdmp'],
            0,
            20,
            username,
            [],
            brand,
            undefined,
            [filterPackage],
            undefined,
            [field],
            mode === 'regex' ? 'tITLE.[X]' : 'Title.[x]',
            mode
          );
          expect(result.totalItems).to.equal(1);
          expect(result.items.map(record => record.redboxOid)).to.deep.equal(['title-filter-match']);
        });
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
            undefined,
            undefined,
            start,
            pageSize,
            username,
            [],
            brand,
            undefined,
            undefined,
            sort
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
          undefined,
          undefined,
          start,
          pageSize,
          username,
          [],
          brand,
          undefined,
          undefined,
          sort
        );
        oids.push(...result.items.map(record => record.redboxOid));
      }
      expect(oids).to.deep.equal(expected);
    });
  }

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
});
