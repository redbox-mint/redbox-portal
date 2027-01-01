import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { canonicalHash } from '../../src/model/generation/index.js';
import { GenerationPersistenceService } from '../../src/services/GenerationPersistenceService.js';
import { getGenerationRepository, initializeGenerationPersistence } from '../../src/persistence/generation/runtime.js';
import { ensureGenerationPersistenceIndexes } from '../../src/persistence/generation/preflight.js';
import { migrateGenerationArtifactExpiry } from '../../src/persistence/generation/migrateArtifactExpiry.js';
import type { GenerationRepository } from '../../src/persistence/generation/GenerationRepository.js';
import { cleanupPersistence, initializePersistence, mongoDatabase } from '../../src/persistence/runtime.js';

for (const [provider, url] of [
  ['mongodb', process.env.PERSISTENCE_TEST_MONGO_URL],
  ['postgresql', process.env.REDBOX_PRISMA_POSTGRESQL_TEST_URL],
] as const) {
  describe('Generation persistence on ' + provider, function () {
    this.timeout(30000);
    const mongo = provider === 'mongodb';
    const app = {
      config: { datastores: { [provider]: { url, ...(mongo ? {} : { groups: ['generation'] }) } } },
      log: { warn() {} },
    };
    const brandId = randomUUID();
    const audit = { brandId, createdBy: 'editor', updatedBy: 'editor' };
    const future = new Date(Date.now() + 86400000).toISOString();
    const artifact = {
      brandId,
      runId: randomUUID(),
      expiresAt: future,
      ciphertext: 'opaque',
      iv: 'iv',
      authTag: 'tag',
      encryptionKeyId: 'v1',
      contentKinds: ['candidate'],
    };
    let repo: GenerationRepository;
    before(async function () {
      if (!url) return this.skip();
      assert.equal(new URL(url).pathname, '/redbox_prisma_test');
      await initializePersistence(app);
      const reports = await ensureGenerationPersistenceIndexes(app);
      assert(reports.every(item => item.index === 'ready' && item.datastore === provider));
      await initializeGenerationPersistence(app);
      repo = getGenerationRepository(app);
    });
    after(async () => {
      try {
        if (repo) {
          for (const model of Object.values(repo)) {
            if (typeof model !== 'function') await model.destroy({ brandId });
          }
        }
      } finally {
        await cleanupPersistence(app);
      }
    });

    it('normalizes names, protects publication claims, and enforces brand and version uniqueness', async () => {
      const profile = await repo.GenerationProfile.create({ ...audit, key: 'Test Profile!', name: ' Draft ' });
      assert.equal(profile.key, 'test-profile');
      assert.equal(profile.nameLower, 'draft');
      await assert.rejects(repo.GenerationProfile.create({ ...audit, key: 'other', name: 'DRAFT' }), {
        code: 'E_UNIQUE',
      });
      const id = profile.id;
      assert.equal(await repo.GenerationProfile.findOne({ brandId: 'other', id }), null);
      await assert.rejects(repo.GenerationProfile.find({}), { code: 'invalid-generation' });
      await assert.rejects(repo.GenerationProfile.updateOne({ brandId, id }, { brandId: 'other' }), {
        code: 'invalid-generation',
      });
      const definition = { questions: [{ id: 'question' }] };
      const version = await repo.GenerationProfileVersion.create({
        brandId,
        profileId: id,
        definition,
        version: 1,
        createdBy: 'editor',
      });
      assert.equal(version.contentHash, canonicalHash(definition));
      assert(
        await repo.GenerationProfile.updateOne(
          { brandId, id, publishedVersionId: null },
          { publishedVersionId: version.id }
        )
      );
      assert.equal(
        await repo.GenerationProfile.destroyOne({
          brandId,
          id,
          or: [{ publishedVersionId: null }, { publishedVersionId: '' }],
        }),
        null
      );
      const draft = { brandId, id: version.id, status: 'draft', contentHash: version.contentHash };
      assert(await repo.GenerationProfileVersion.updateOne(draft, { status: 'published', publishedBy: 'editor' }));
      assert.equal(await repo.GenerationProfileVersion.updateOne(draft, { definition: {} }), null);
      const binding = await repo.GenerationBinding.create({
        ...audit,
        key: 'binding',
        name: 'Binding',
        profileId: id,
        targetRecordType: 'plan',
        targetStartingWorkflowStage: 'draft',
        allowedRoles: ['writer'],
        action: { label: 'Draft' },
      });
      assert.equal(binding.targetMode, 'create');
      assert.deepEqual((await repo.GenerationBinding.find({ brandId, profileId: id }))[0].allowedRoles, ['writer']);
    });

    it('supports connection claims, deployment snapshots and knowledge document lookups', async () => {
      const connection = await repo.GenerationModelConnection.create({
        ...audit,
        key: 'model',
        name: 'Provider',
        adapterId: 'fake',
        authStrategy: 'none',
      });
      assert.equal(connection.timeoutMs, 90000);
      const claim = { brandId, id: connection.id, deletionClaim: null };
      assert(await repo.GenerationModelConnection.updateOne(claim, { deletionClaim: 'claim' }));
      assert.equal(await repo.GenerationModelConnection.updateOne(claim, { deletionClaim: 'other' }), null);
      assert(
        await repo.GenerationModelConnection.updateOne({ ...claim, deletionClaim: 'claim' }, { deletionClaim: null })
      );
      const deployment = await repo.GenerationModelDeployment.create({
        brandId,
        connectionId: connection.id,
        key: 'draft',
        name: 'Draft',
        version: 1,
        modelId: 'test',
        requiredCapabilities: { structuredOutput: true },
        createdBy: 'editor',
      });
      assert.equal(
        deployment.contentHash,
        canonicalHash({
          connectionId: connection.id,
          modelId: 'test',
          parameters: {},
          routingPolicy: {},
          requiredCapabilities: { structuredOutput: true },
        })
      );
      const collection = await repo.KnowledgeCollection.create({ ...audit, key: 'docs', name: 'Docs' });
      const version = await repo.KnowledgeCollectionVersion.create({
        brandId,
        collectionId: collection.id,
        version: 1,
        manifest: {},
        createdBy: 'editor',
      });
      assert.equal(version.contentHash, canonicalHash({ manifest: {}, version: 1 }));
      const shared = { brandId, collectionVersionId: version.id, content: 'Test', contentHash: canonicalHash('Test') };
      const document = await repo.KnowledgeDocument.create({
        ...shared,
        documentKey: 'test',
        title: 'Test',
        authority: 'internal',
        classification: 'public',
      });
      const chunk = await repo.KnowledgeChunk.create({
        ...shared,
        documentId: document.id,
        chunkKey: 'test:001',
        ordinal: 0,
        tags: ['test'],
      });
      const [stored] = await repo.KnowledgeChunk.find({ brandId, collectionVersionId: { in: [version.id] } });
      assert.equal(stored.id, chunk.id);
      assert.deepEqual(stored.tags, ['test']);
      assert.deepEqual(await repo.KnowledgeChunk.find({ brandId, id: { in: [] } }), []);
      assert.equal((await repo.KnowledgeChunk.destroyOne({ brandId, id: chunk.id }))?.id, chunk.id);
    });

    it('admits one worker, enforces the transition graph and preserves attempt and lease checks', async () => {
      const service = new GenerationPersistenceService(repo);
      const run = await repo.GenerationRun.create({
        brandId,
        bindingId: 'binding',
        profileVersionId: 'profile',
        modelDeploymentId: 'model',
        knowledgeCollectionVersionIds: [],
        initiatedByUserId: 'u',
        initiatedByUsername: 'user',
        sourceRefs: [],
        targetDescriptor: { mode: 'create', recordType: 'plan' },
        artifactExpiresAt: future,
      });
      const { id } = run;
      assert.equal(
        await repo.GenerationRun.count({
          brandId,
          createdAt: { '>=': run.createdAt },
          or: [{ status: { in: ['queued', 'draft'] } }, { status: 'failed', admissionPending: true }],
        }),
        1
      );
      assert.equal(await repo.GenerationRun.count({ brandId, profileVersionId: ['profile'] }), 1);
      assert.equal(await repo.GenerationRun.count({ brandId, id }), 1);
      await assert.rejects(service.transitionRun(brandId, id, ['draft', 'queued'], 'running'), {
        code: 'GENERATION_INVALID_STATE',
      });
      await service.transitionRun(brandId, id, 'draft', 'queued', { attemptCount: 1 }, 0);
      await assert.rejects(service.transitionRun(brandId, id, 'queued', 'running', {}, 0), {
        code: 'GENERATION_INVALID_STATE',
      });
      const workers = await Promise.allSettled(
        [1, 2].map(() => service.transitionRun(brandId, id, 'queued', 'running', { phase: 'provider' }, 1))
      );
      assert.equal(workers.filter(result => result.status === 'fulfilled').length, 1);
      const lease = { brandId, id, status: 'running', attemptCount: 1, commitToken: null };
      assert(await repo.GenerationRun.updateOne(lease, { commitToken: 'owner' }));
      assert.equal(await repo.GenerationRun.updateOne(lease, { commitToken: 'stale' }), null);
      const rows = await repo.GenerationRun.find({ status: { in: ['running'] }, artifactExpiresAt: { '<=': future } });
      assert(rows.some(row => row.id === id && row.commitToken === 'owner'));
      const receipt = {
        brandId,
        runId: id,
        targetRecordOid: 'target',
        profileFieldId: 'field',
        metadataPointer: '/title',
        generatedValueHash: 'value',
        candidateDigest: 'digest',
        evidenceRefs: [],
        rationale: 'inferred',
        groundingState: 'inferred',
        generatedAt: future,
        committedAt: future,
      };
      await repo.GenerationFieldProvenance.create(receipt);
      await assert.rejects(repo.GenerationFieldProvenance.create(receipt), { code: 'E_UNIQUE' });
      assert.equal(await repo.GenerationFieldProvenance.count({ brandId, runId: id }), 1);
    });

    it('fences ciphertext replacement, hides expired payloads and purges them independently of run state', async () => {
      const item = await repo.GenerationRunArtifact.create(artifact);
      const identity = { brandId, id: item.id };
      const current = { ...identity, ciphertext: artifact.ciphertext };
      const updated = await repo.GenerationRunArtifact.updateOne(current, { ciphertext: 'replaced' });
      assert.equal(updated?.expiresAtDate?.toISOString(), future);
      assert.equal(await repo.GenerationRunArtifact.updateOne(current, { ciphertext: 'stale' }), null);
      const expired = await repo.GenerationRunArtifact.updateOne(identity, { expiresAt: new Date(0).toISOString() });
      assert.equal(expired?.expiresAtDate?.getTime(), 0);
      assert.equal(await repo.GenerationRunArtifact.findOne(identity), null);
      await repo.purgeExpiredArtifacts();
      // The unique brand/run key is available only after physical deletion.
      await repo.GenerationRunArtifact.create(artifact);
    });

    if (mongo)
      it('upgrades legacy string-only expiries idempotently and deletes undated artifacts', async () => {
        const collection = (await mongoDatabase(app, 'mongodb')).collection('generationrunartifact');
        const legacy = { ...artifact, runId: randomUUID() };
        const corrupt = { ...legacy, runId: randomUUID(), expiresAt: 'invalid' };
        try {
          await collection.insertMany([legacy, corrupt]);
          await migrateGenerationArtifactExpiry(app);
          await migrateGenerationArtifactExpiry(app);
          const migrated = await repo.GenerationRunArtifact.findOne({ brandId, runId: legacy.runId });
          assert.equal(migrated?.expiresAtDate?.toISOString(), future);
          assert.equal(await collection.countDocuments({ brandId, runId: corrupt.runId }), 0);
          const indexes = await collection.listIndexes().toArray();
          assert(indexes.some(index => index.key.expiresAtDate === 1 && index.expireAfterSeconds === 0));
        } finally {
          await collection.deleteMany({ brandId, runId: { $in: [legacy.runId, corrupt.runId] } });
        }
      });
  });
}
