import { generationOwner } from './generation-run-fixture';
import { initializePersistence, ensureGenerationRunPersistenceIndexes, initializeGenerationRunPersistence, cleanupPersistence } from '../../src/persistence/runtime';
import { expect } from 'chai';
import { getGenerationRunRepository } from '../../src/persistence/generation-run/runtime';
import { mongoDatabase } from '../../src/persistence/runtime';
import { Services as PersistenceServices } from '../../src/services/GenerationPersistenceService';

const mongoUrl = process.env.GENERATION_RUN_TEST_MONGO_URL || process.env.REDBOX_GENERATION_MONGO_URL;
const mongoDescribe = mongoUrl ? describe : describe.skip;
mongoDescribe('Generation artifact retention with native Mongo', function () {
  this.timeout(90000);
  const suffix = `${process.pid}_${Date.now()}`;
  const tableName = 'generationrunartifact';
  let owner: ReturnType<typeof generationOwner>;
  let app: ReturnType<typeof generationOwner>['persistence'] & Pick<ReturnType<typeof generationOwner>, 'config' | 'services'>;
  let manager: any;
  let collection: any;
  before(async () => {
    const url = new URL(mongoUrl!);
    url.pathname = '/generation_retention_' + suffix;
    owner = generationOwner();
    Object.assign(owner.config, { datastores: { mongodb: { url: url.href } } });
    app = Object.assign(owner.persistence, { config: owner.config, services: owner.services });
    owner.config.generation.enabled = true;
    await initializePersistence(app);
    await ensureGenerationRunPersistenceIndexes(app);
    await initializeGenerationRunPersistence(app);
    manager = await mongoDatabase(app, 'mongodb');
    collection = manager.collection(tableName);
  });

  after(async () => {
    try {
      if (manager) await manager.dropDatabase();
    } finally {
      if (app) await cleanupPersistence(app);
    }
  });

  beforeEach(async () => {
    await collection.deleteMany({});
  });

  function artifact(runId: string, expiresAt: string) {
    return {
      brandId: 'retention-test',
      runId,
      expiresAt,
      payloadVersion: 1 as const,
      encryptionKeyId: 'test',
      iv: 'iv',
      authTag: 'tag',
      ciphertext: 'encrypted',
      contentKinds: ['candidate' as const],
    };
  }

  it('stores BSON dates through the actual adapter and synchronizes update expiry', async () => {
    const expiresAt = new Date(Date.now() + 60000).toISOString();
    const repository = getGenerationRunRepository(app);
    const input = artifact('native-date', expiresAt);
    await repository.createArtifact(input);
    const raw = await collection.findOne({ runId: 'native-date' });
    expect(raw.expiresAt).to.equal(expiresAt);
    expect(raw.expiresAtDate).to.be.instanceOf(Date);
    expect(raw.expiresAtDate.toISOString()).to.equal(expiresAt);
    const diagnosticExpiry = new Date(Date.now() + 86400000).toISOString();
    const { brandId, runId, expiresAt: originalExpiry, ...payload } = input;
    const snapshot = { brandId, runId, id: raw._id.toHexString(), ciphertext: raw.ciphertext };
    expect(await repository.replace(snapshot, payload)).to.equal(true);
    expect((await collection.findOne({ runId })).expiresAtDate.toISOString()).to.equal(originalExpiry);
    expect(await repository.replace(snapshot, { ...payload, expiresAt: diagnosticExpiry })).to.equal(true);
    const updated = await collection.findOne({ runId: 'native-date' });
    expect(updated.expiresAtDate.toISOString()).to.equal(diagnosticExpiry);
  });

  it('migrates legacy string dates idempotently and Mongo TTL removes expired encrypted payloads', async () => {
    await collection.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0, name: 'generation_artifact_expiry_ttl' });
    const diagnosticExpiry = new Date(Date.now() + 86400000).toISOString();
    await collection.insertMany([
      artifact('legacy-future', diagnosticExpiry),
      artifact('legacy-expired', new Date(Date.now() - 60000).toISOString()),
      artifact('legacy-invalid', 'invalid'),
      { ...artifact('legacy-missing', diagnosticExpiry), expiresAt: undefined },
    ]);
    const service = new PersistenceServices.GenerationPersistenceService(owner);
    await Promise.all([service.ensureIndexes(), service.ensureIndexes()]);
    await service.ensureIndexes();
    const retained = await collection.findOne({ runId: 'legacy-future' });
    expect(retained.expiresAtDate).to.be.instanceOf(Date);
    expect(retained.expiresAtDate.toISOString()).to.equal(diagnosticExpiry);
    expect(await collection.countDocuments({ runId: { $in: ['legacy-invalid', 'legacy-missing'] } })).to.equal(0);
    const indexes = await collection.listIndexes().toArray();
    expect(indexes.find((index: any) => index.name === 'generation_artifact_expiry_date_ttl')).to.include({
      expireAfterSeconds: 0,
    });
    expect(indexes.find((index: any) => index.name === 'generation_artifact_expiry_date_ttl').key).to.deep.equal({
      expiresAtDate: 1,
    });
    // The default Mongo TTL monitor interval is sixty seconds.
    expect(indexes.some((index: any) => index.name === 'generation_artifact_expiry_ttl')).to.equal(false);
    const deadline = Date.now() + 70000;
    while (await collection.findOne({ runId: 'legacy-expired' })) {
      if (Date.now() > deadline) throw new Error('Mongo TTL did not remove the expired artifact');
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    expect(await collection.countDocuments({ runId: 'legacy-future' })).to.equal(1);
  });
});
