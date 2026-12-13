import { repositoryFixtures, scopeRepositoryFixtures } from '../helpers/repositoryFixtures';
import { installActorRepositoryMock } from '../helpers/identityMock';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Db, ObjectId } from 'mongodb';
import sinon from 'sinon';
import { generation } from '../../src/config/generation.config';
import type { BrandingModel, UserModel } from '../../src/model';
import { canonicalHash } from '../../src/model/generation';
import { Services as Crypto } from '../../src/services/GenerationCryptoService';
import { Services as Provenance } from '../../src/services/GenerationProvenanceService';
import {
  initializePersistence,
  mongoDatabase,
  cleanupPersistence,
  ensureGenerationRunPersistenceIndexes,
  initializeGenerationRunPersistence,
  getGenerationRunRepository,
  ensureGenerationProvenancePersistenceIndexes as prepare,
  inspectGenerationProvenancePersistence as inspect,
  initializeGenerationProvenancePersistence as initialize,
  getGenerationProvenanceRepository as repository,
} from '../../src/persistence/runtime';
import { installProfileFixture } from './generation-profile-fixture';

const mongoUrl = process.env.GENERATION_PROVENANCE_TEST_MONGO_URL || process.env.MONGO_TEST_URL;
(mongoUrl ? describe : describe.skip)('Generation provenance Mongo lifecycle', function () {
  scopeRepositoryFixtures('GenerationProfileVersion', 'GenerationBinding', 'GenerationModelDeployment', 'GenerationModelConnection');
  this.timeout(30000);
  const brandId = 'Tenant-A',
    targetOid = 'record',
    table = 'generationfieldprovenance';
  const actor = {
    brandId,
    userId: 'author',
    username: 'author',
    roles: ['Editor'],
    branding: 'default',
    portal: 'rdmp',
  };
  const user = { roles: [] } as unknown as UserModel,
    brand = { id: brandId } as BrandingModel;
  const service = new Provenance.GenerationProvenanceService(),
    crypto = new Crypto.GenerationCryptoService();
  let db: Db, app: Sails.Application;
  const originals = new Map<string, PropertyDescriptor | undefined>();
  function fixture(key: string, value: unknown) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Reflect.set(globalThis, key, value);
  }
  const record = {
    redboxOid: targetOid,
    metadata: { title: 'Title', description: 'Description' },
    metaMetadata: { brandId, type: 'plan', createdBy: actor.username },
  };
  const records = { getMeta: async () => record, hasViewAccess: () => true, hasEditAccess: () => true };
  beforeEach(async () => {
    const url = new URL(mongoUrl!);
    url.pathname = '/provenance_' + randomUUID().replaceAll('-', '');
    app = {
      services: {
        recordsservice: records,
        generationcryptoservice: crypto,
        generationsecretresolverservice: { resolve: async () => Buffer.alloc(32, 9).toString('base64') },
      },
      config: {
        datastores: { mongodb: { url: url.href } },
        generation: structuredClone(generation),
        workflow: {
          plan: {
            draft: {
              starting: true,
              config: { workflow: { stage: 'draft' }, authorization: { editRoles: ['Editor'] } },
            },
          },
        },
      },
    } as unknown as Sails.Application;
    fixture('sails', app);
    await initializePersistence(app);
    db = await mongoDatabase(app, 'mongodb');
  });
  afterEach(async () => {
    sinon.restore();
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    originals.clear();
    try {
      await db.dropDatabase();
    } finally {
      await cleanupPersistence(app);
    }
  });
  const keys = { brandId: 1, runId: 1, profileFieldId: 1 } as const;
  it('reports duplicates without DDL or row changes', async () => {
    const rows = db.collection(table);
    const key = { brandId, runId: 'run', profileFieldId: 'title' };
    await rows.insertMany([{ ...key }, { ...key }]);
    assert.equal((await inspect(app))[0].duplicateKeyGroups, 1);
    await assert.rejects(prepare(app));
    assert.equal((await rows.indexes()).length, 1);
    assert.equal(await rows.countDocuments(), 2);
  });
  for (const options of [{ unique: true, hidden: true }, { unique: false }, { unique: true, sparse: true }]) {
    it('blocks incompatible receipt index ' + JSON.stringify(options), async () => {
      await db.collection(table).createIndex(keys, options);
      assert.equal((await inspect(app))[0].index, 'conflicting');
      await assert.rejects(prepare(app));
      assert.equal((await db.collection(table).indexes()).length, 2);
    });
  }
  it('adopts compatible legacy keys and preserves null, absent and blank Waterline fields', async () => {
    const rows = db.collection(table);
    await rows.createIndex(keys, { unique: true, name: 'legacy' });
    for (const [i, review] of [{ reviewedBy: null }, { reviewedBy: '', reviewedAt: '' }, {}].entries()) {
      await rows.insertOne({
        brandId,
        targetRecordOid: targetOid,
        runId: 'run',
        profileFieldId: String(i),
        reviewRequired: true,
        ...review,
      });
    }
    const before = await rows.find().toArray();
    assert.equal((await prepare(app)).length, 3);
    await initialize(app);
    const store = repository(app);
    assert.deepEqual(await rows.find().toArray(), before);
    for (const { _id, ...data } of before) {
      const row = await store.field(brandId, _id.toHexString());
      assert.deepEqual(row, { id: _id.toHexString(), ...data });
      assert.ok(row);
      assert.equal((await store.review(row, 'first'))?.reviewedBy, 'first');
    }
    assert.equal((await rows.indexes()).length, 4);
    await cleanupPersistence(app);
    await initializePersistence(app);
    db = await mongoDatabase(app, 'mongodb');
    await assert.rejects(store.forRun(brandId, 'run'));
  });
  async function receipt(display?: Record<string, string>) {
    await prepare(app);
    await initialize(app);
    await ensureGenerationRunPersistenceIndexes(app);
    await initializeGenerationRunPersistence(app);
    installProfileFixture();
    installActorRepositoryMock({ findOne: () => ({ populate: async () => ({ roles: [{ name: 'Editor' }] }) }) });
    fixture('BrandingService', { getBrandById: () => brand });
    Reflect.set(repositoryFixtures, 'GenerationBinding', {
      findOne: async () => ({
        enabled: true,
        targetRecordType: 'plan',
        allowedRoles: ['Editor'],
        targetStartingWorkflowStage: 'draft',
      }),
    });
    Reflect.set(repositoryFixtures, 'GenerationProfileVersion', {
      findOne: async () => ({ definition: { documentSources: {}, sourceSlots: [] } }),
    });
    const _id = new ObjectId(),
      runId = _id.toHexString(),
      expiresAt = new Date(Date.now() + 3600000).toISOString();
    const items = Object.entries(record.metadata).map(([fieldId, value]) => ({
      fieldId,
      value,
      valueHash: canonicalHash(value),
      metadataPointer: '/' + fieldId,
      reviewRequired: true,
      groundingState: 'requiresReview',
      rationale: display?.[fieldId] ?? 'R'.repeat(510),
      evidence: [{ id: 'E', label: display?.[fieldId] ?? 'Policy', kind: 'knowledge', text: 'private' }],
    }));
    const candidateDigest = canonicalHash(
      items.map(({ fieldId, value, valueHash }) => ({ fieldId, value, valueHash }))
    );
    await db.collection('generationrun').insertOne({
      _id,
      brandId,
      initiatedByUserId: actor.userId,
      bindingId: 'binding',
      profileVersionId: 'version',
      sourceRefs: [],
      targetDescriptor: { recordType: 'plan' },
      status: 'completed',
      attemptCount: 1,
      artifactExpiresAt: expiresAt,
      completedAt: new Date().toISOString(),
      candidateDigest,
      diagnosticRetentionDays: 0,
    });
    const envelope = await crypto.encrypt(brandId, runId, { candidate: { runId, items, candidateDigest } });
    await getGenerationRunRepository().createArtifact({
      brandId,
      runId,
      expiresAt,
      ...envelope,
      contentKinds: ['candidate'],
    });
    const request = { targetOid, candidateDigest, appliedFieldIds: ['title', 'description'], reviewedFieldIds: [] };
    const commit = (overrides: Partial<typeof request> = {}) =>
      service.commit(actor, user, brand, runId, { ...request, ...overrides });
    const fields = () => repository().forRun(brandId, runId);
    return { runId, commit, fields };
  }
  it('preserves empty and whitespace display strings through commit and replay without private evidence', async () => {
    const display: Record<string, string> = { title: '', description: '  ' };
    const { commit, fields } = await receipt(display);
    await commit();
    await commit();
    const saved = await fields();
    assert.equal(saved.length, 2);
    for (const row of saved) {
      const expected = display[row.profileFieldId];
      assert.equal(row.rationale, expected);
      assert.deepEqual(row.evidenceRefs, [{ id: 'E', label: expected, kind: 'knowledge' }]);
      const insert = (label: unknown) =>
        repository().insertOnce({
          ...row,
          evidenceRefs: [{ id: 'E', label, kind: 'knowledge' }],
        });
      await assert.rejects(insert(1), { code: 'GENERATION_INVALID_STATE' });
      await assert.rejects(repository().insertOnce({ ...row, rationale: 'R'.repeat(501) }), {
        code: 'GENERATION_INVALID_STATE',
      });
      await assert.rejects(repository().insertOnce({ ...row, evidenceRefs: Array(51).fill(row.evidenceRefs[0]) }), {
        code: 'GENERATION_INVALID_STATE',
      });
    }
  });
  async function partial() {
    const test = await receipt();
    await db.command({ collMod: table, validator: { profileFieldId: { $ne: 'description' } } });
    await assert.rejects(test.commit());
    await db.command({ collMod: table, validator: {} });
    const rows = await test.fields();
    assert.equal(rows.length, 1);
    return { ...test, row: rows[0] };
  }
  it('recovers partial writes without losing the first concurrent review or changing saved metadata', async () => {
    const { commit, fields, row } = await partial();
    const review = (userId: string) => service.review({ ...actor, userId }, user, brand, row.id);
    await assert.rejects(commit({ targetOid: 'other' }));
    await assert.rejects(commit({ appliedFieldIds: ['title'] }));
    const snapshot = structuredClone(record);
    await Promise.all([review('one'), review('two')]);
    const [winner] = await fields();
    assert.ok(['one', 'two'].includes(winner.reviewedBy!));
    assert.ok(winner.reviewedAt);
    await review('three');
    await commit();
    await commit();
    assert.deepEqual(
      (await fields()).find(field => field.id === row.id),
      winner
    );
    assert.deepEqual(record, snapshot);
    assert.equal(winner.rationale.length, 500);
    assert.deepEqual(winner.evidenceRefs, [{ id: 'E', label: 'Policy', kind: 'knowledge' }]);
  });
  it('denies other brands, mismatched record identities and revoked permissions before review', async () => {
    const { row, fields } = await partial();
    const review = () => service.review(actor, user, brand, row.id);
    const get = sinon.stub(records, 'getMeta');
    get.resolves({ ...record, metaMetadata: { ...record.metaMetadata, brandId: 'other' } });
    await assert.rejects(review(), { code: 'GENERATION_TARGET_FORBIDDEN' });
    get.resolves({ ...record, redboxOid: 'other' });
    await assert.rejects(review());
    get.resolves(record);
    sinon.stub(records, 'hasEditAccess').returns(false);
    sinon.stub(records, 'hasViewAccess').returns(false);
    await assert.rejects(review());
    await assert.rejects(service.getForRecord(actor, user, brand, targetOid));
    assert.deepEqual(await fields(), [row]);
  });
  for (const change of [
    { generatedValueHash: 'wrong' },
    { metadataPointer: '/other' },
    { evidenceRefs: [] },
    { committedAt: 'different' },
  ]) {
    it('rejects partial receipt drift in ' + Object.keys(change)[0], async () => {
      const { row, commit, runId } = await partial();
      await db.collection(table).updateOne({ _id: new ObjectId(row.id) }, { $set: change });
      await assert.rejects(commit(), { code: 'GENERATION_COMMIT_INVALID' });
      assert.ok(await getGenerationRunRepository().artifact({ brandId, runId }));
    });
  }
  it('prevents a delayed former owner from changing a replacement commit or its human review', async () => {
    const { commit, fields, runId } = await receipt();
    const store = repository(),
      insert = store.insertOnce.bind(store);
    let delayed = true;
    sinon.stub(store, 'insertOnce').callsFake(async input => {
      if (delayed) {
        delayed = false;
        await db
          .collection('generationrun')
          .updateOne({ _id: new ObjectId(runId) }, { $set: { commitLeaseExpiresAt: new Date(0).toISOString() } });
        await commit();
        const original = (await fields()).find(row => row.profileFieldId === input.profileFieldId);
        assert.ok(original);
        await service.review({ ...actor, userId: 'replacement' }, user, brand, original.id);
      }
      return insert(input);
    });
    await assert.rejects(commit(), { code: 'GENERATION_INVALID_STATE' });
    const saved = await fields();
    assert.equal(saved.length, 2);
    assert.equal(saved.find(row => row.profileFieldId === 'title')?.reviewedBy, 'replacement');
    assert.equal((await commit()).provenanceCount, 2);
  });
  it('replays a lost final acknowledgement without rewriting fields or retaining the encrypted candidate', async () => {
    const { commit, fields, runId } = await receipt();
    const runs = getGenerationRunRepository(),
      finish = runs.finish.bind(runs);
    sinon.stub(runs, 'finish').callsFake(async (owner, stamp) => {
      const result = await finish(owner, stamp);
      if (stamp) throw new Error('lost acknowledgement');
      return result;
    });
    await assert.rejects(commit(), /lost acknowledgement/);
    const before = await fields();
    assert.equal(before.length, 2);
    assert.equal((await commit()).provenanceCount, 2);
    assert.deepEqual(await fields(), before);
    assert.equal(await runs.artifact({ brandId, runId }), null);
  });
});
