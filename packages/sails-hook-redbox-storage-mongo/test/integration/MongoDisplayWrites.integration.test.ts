import { stub } from 'sinon';
import { storageDoubles } from '../helpers/storagePorts';
import { MongoClient } from 'mongodb';
import { of, firstValueFrom } from 'rxjs';
import { rejects } from 'node:assert/strict';
const { expect } = require('chai');
import { prismaStorage } from '../helpers/prismaStorage';

const mongoUrl = process.env.MONGO_CONCURRENCY_TEST_URL;
(mongoUrl ? describe : describe.skip)('Mongo transient display batch persistence integration', function () {
  this.timeout(30_000);
  let client: MongoClient;
  let databaseName: string;
  let records: any;
  let identities: any;
  let service: any;
  const doubles = storageDoubles();
  const recordType = {
    name: 'plan',
    relatedTo: [
      {
        id: 'activity',
        recordType: 'activity',
        localField: 'metadata.activity',
        foreignField: 'redboxOid',
        resolution: { metadataFields: ['/title'] },
      },
    ],
  };
  before(async function () {
    doubles.RecordTypesService.get.callsFake((_brand: unknown, type: string) => of(type === 'plan' ? recordType : { name: type }));
    doubles.FormsService.getFormByName.callsFake(
      () =>
          of({
            configuration: {
              componentDefinitions: [
                {
                  name: 'display',
                  component: { class: 'SimpleInputComponent' },
                  relatedDisplay: { relationId: 'activity' },
                },
              ],
            },
          }),
    );
    doubles.WorkflowStepsService.getAllForRecordType.returns(of([{ name: 'draft', config: { form: 'plan-form' } }]));

    client = new MongoClient(mongoUrl!, { serverSelectionTimeoutMS: 5_000 });
    await client.connect();
    databaseName = `redbox_display_writes_${process.pid}_${Date.now()}`;
    const db = client.db(databaseName);
    records = db.collection('record');
    identities = db.collection('recordidentity');
    const tombstones = db.collection('deletedrecord');
    await records.createIndex({ redboxOid: 1 }, { unique: true });
    await identities.createIndex({ redboxOid: 1 }, { unique: true });
    await tombstones.createIndex({ redboxOid: 1 }, { unique: true });
    service = await prismaStorage(client, databaseName, doubles);
  });
  after(async function () {
    await service?.testClose();
    try {
      if (client && databaseName) await client.db(databaseName).dropDatabase();
    } finally {
      if (client) await client.close();
    }
  });
  beforeEach(async function () {
    await records.deleteMany({});
    await identities.deleteMany({});
  });
  const row = (oid: string, activity: any) => ({
    redboxOid: oid,
    metaMetadata: { brandId: 'test-brand' },
    metadata: { activity, display: 'local input' },
    relatedMetadata: { ignored: true },
  });
  it('rejects an active second row without inserting or claiming the first row', async function () {
    await rejects(
      () => service.createBatch('plan', [row('first', null), row('second', 'source')], ''),
      /related-display-batch-not-supported/
    );
    expect(await records.countDocuments({})).to.equal(0);
    expect(await identities.countDocuments({})).to.equal(0);
  });
  it('rejects a later non-workflow declared form before any native insert or identity claim', async function () {
    const forms = doubles.FormsService;
    const original = forms.getFormByName;
    const declared = await firstValueFrom(original());

    forms.getFormByName = stub().callsFake((name: string) =>
      of(name === 'declared-extra-form' ? declared : { configuration: { componentDefinitions: [] } }));
    try {
      const first = row('first', null),
        second = row('second', 'source');
      Object.assign(first.metaMetadata, { form: 'ordinary-form' });
      Object.assign(second.metaMetadata, { form: 'declared-extra-form' });
      await rejects(() => service.createBatch('plan', [first, second], ''), /related-display-batch-not-supported/);
      expect(await records.countDocuments({})).to.equal(0);
      expect(await identities.countDocuments({})).to.equal(0);
    } finally {
      forms.getFormByName = original;
    }
  });
  it('rejects an invalid second reference without any partial write', async function () {
    await rejects(
      () => service.createBatch('plan', [row('first', null), row('second', { bad: 'source' })], ''),
      /related-reference-invalid/
    );
    expect(await records.countDocuments({})).to.equal(0);
    expect(await identities.countDocuments({})).to.equal(0);
  });
  it('persists unlinked local input and strips runtime data through real native inserts', async function () {
    const result = await service.createBatch('plan', [row('first', null), row('second', '')], 'redboxOid');
    expect(result.applicationState).to.equal('applied');
    expect(await records.countDocuments({})).to.equal(2);
    for (const record of await records.find({}).toArray()) {
      expect(record.metadata.display).to.equal('local input');
      expect(record).not.to.have.property('relatedMetadata');
    }
  });
  it('preserves unconfigured batch behavior with selected reference-like data', async function () {
    const result = await service.createBatch('legacy', [row('first', 'source')], 'redboxOid');
    expect(result.applicationState).to.equal('applied');
    expect((await records.findOne({ redboxOid: 'first' })).metadata.display).to.equal('local input');
  });
});
