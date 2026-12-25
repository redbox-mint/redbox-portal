const { current } = require('../../helpers/portalFixture.cjs');
import { expect } from 'chai';

describe('Mongo storage concurrency across service instances', function () {
  this.timeout(60_000);

  const createdOids: string[] = [];
  let recordCollection: any;
  let tombstoneCollection: any;
  let firstService: any;
  let secondService: any;

  before(async function () {
    const { prismaDatabase, mongoDatabase } = require('@researchdatabox/redbox-core/dist/persistence/runtime.js');
    const { PrismaStorage } = require('@researchdatabox/sails-hook-redbox-storage-mongo/dist/persistence/StorageProtocol.js');
    const { prismaRecordDocuments } = require('@researchdatabox/sails-hook-redbox-storage-mongo/dist/persistence/PrismaRecordDocuments.js');
    const db = await mongoDatabase(current().owner, 'redboxStorage');
    recordCollection = db.collection('record');
    tombstoneCollection = db.collection('deletedrecord');
    const client = await prismaDatabase(current().owner, 'redboxStorage');
    firstService = new PrismaStorage(current().owner, { log: current().log });
    secondService = new PrismaStorage(current().owner, { log: current().log });
    for (const service of [firstService, secondService]) {
      service.client = client;
      service.recordCol = prismaRecordDocuments(client, 'record');
      service.deletedRecordCol = prismaRecordDocuments(client, 'deletedrecord');
      service.recordIdentityCol = prismaRecordDocuments(client, 'recordidentity');
      service._requiredIndicesReady = true;
    }
  });

  afterEach(async function () {
    const oids = createdOids.splice(0, createdOids.length);
    if (oids.length === 0) return;
    await settle([recordCollection, tombstoneCollection].map(async collection =>
      collection.deleteMany({ redboxOid: { $in: oids } })
    ));
  });

  async function settle(work: Promise<any>[]) {
    const results = await Promise.allSettled(work);
    return results.map(result => {
      if (result.status === 'rejected') throw result.reason;
      return result.value;
    });
  }

  function record(oid: string, revision = 0) {
    return {
      redboxOid: oid,
      revision,
      metaMetadata: { brandId: 'default', type: 'rdmp' },
      metadata: { title: 'baseline' },
      workflow: { stage: 'draft' },
      authorization: {},
    };
  }

  it('allows exactly one CAS winner from one shared Mongo revision', async function () {
    const oid = `mongo-cas-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    createdOids.push(oid);
    await recordCollection.insertOne(record(oid));
    const brand = { id: 'default' };
    const options = { precondition: { expectedRevision: 0, requireRevision: true } };

    const results = await settle([
      firstService.updateMeta(
        brand,
        oid,
        { metaMetadata: { brandId: 'default', type: 'rdmp' }, metadata: { title: 'first' } },
        undefined,
        options
      ),
      secondService.updateMeta(
        brand,
        oid,
        { metaMetadata: { brandId: 'default', type: 'rdmp' }, metadata: { title: 'second' } },
        undefined,
        options
      ),
    ]);

    expect(results.filter(result => result.applicationState === 'applied')).to.have.length(1);
    expect(results.filter(result => result.nonApplicationReason === 'stale-revision')).to.have.length(1);
    const stored = await recordCollection.findOne({ redboxOid: oid });
    expect(stored.revision).to.equal(1);
    expect(['first', 'second']).to.include(stored.metadata.title);
  });

  it('allows only one update/removal winner from the same Mongo revision', async function () {
    const oid = `mongo-remove-race-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    createdOids.push(oid);
    await recordCollection.insertOne(record(oid));
    const brand = { id: 'default' };
    const options = { precondition: { expectedRevision: 0, requireRevision: true } };

    const results = await settle([
      firstService.removeActiveRecord(brand, oid, options),
      secondService.updateMeta(
        brand,
        oid,
        { metaMetadata: { brandId: 'default', type: 'rdmp' }, metadata: { title: 'racing update' } },
        undefined,
        options
      ),
    ]);

    expect(results.filter(result => result.applicationState === 'applied')).to.have.length(1);
    expect(results.filter(result => result.applicationState === 'not-applied')).to.have.length(1);
    const stored = await recordCollection.findOne({ redboxOid: oid });
    if (stored) expect(stored.revision).to.equal(1);
  });
});
