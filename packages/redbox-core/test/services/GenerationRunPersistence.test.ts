import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Db, ObjectId } from 'mongodb';
import { generation } from '../../src/config/generation.config';
import { Services as Persistence } from '../../src/services/GenerationPersistenceService';
import { Services as Crypto } from '../../src/services/GenerationCryptoService';
import { Services as Runs, envelopeFromArtifact } from '../../src/services/GenerationRunService';
import {
  initializePersistence,
  mongoDatabase,
  cleanupPersistence,
  ensureGenerationRunPersistenceIndexes as prepare,
  inspectGenerationRunPersistence as inspect,
  initializeGenerationRunPersistence as initialize,
  getGenerationRunRepository as repository,
} from '../../src/persistence/runtime';
import type { Draft } from '../../src/persistence/generation-run/GenerationRunRepository';

const mongoUrl = process.env.GENERATION_RUN_TEST_MONGO_URL || process.env.MONGO_TEST_URL;
(mongoUrl ? describe : describe.skip)('Generation run Mongo lifecycle', function () {
  this.timeout(30000);
  const future = () => new Date(Date.now() + 3600000).toISOString();
  const past = '2001-01-01T00:00:00.000Z';
  const brandId = 'Tenant-A';
  const draft = (): Draft => ({
    brandId,
    bindingId: 'binding',
    profileVersionId: 'version',
    modelDeploymentId: 'model',
    knowledgeCollectionVersionIds: [],
    initiatedByUserId: 'actor',
    initiatedByUsername: 'author',
    sourceRefs: [],
    targetDescriptor: { recordType: 'plan', mode: 'create', formName: 'plan-form' },
    artifactExpiresAt: future(),
    diagnosticRetentionDays: 2,
  });
  let app: Sails.Application, db: Db;
  let original: PropertyDescriptor | undefined;
  const service = new Persistence.GenerationPersistenceService();
  const crypto = new Crypto.GenerationCryptoService();
  beforeEach(async () => {
    const url = new URL(mongoUrl!);
    url.pathname = '/run_' + randomUUID().replaceAll('-', '');
    app = {
      services: {
        generationpersistenceservice: service,
        generationsecretresolverservice: { resolve: async () => Buffer.alloc(32, 9).toString('base64') },
      },
      config: {
        datastores: { mongodb: { url: url.href } },
        generation: { ...structuredClone(generation), enabled: false },
      },
    } as unknown as Sails.Application;
    original = Object.getOwnPropertyDescriptor(globalThis, 'sails');
    Reflect.set(globalThis, 'sails', app);
    await initializePersistence(app);
    db = await mongoDatabase(app, 'mongodb');
  });
  afterEach(async () => {
    if (original) Object.defineProperty(globalThis, 'sails', original);
    else Reflect.deleteProperty(globalThis, 'sails');
    try {
      await db.dropDatabase();
    } finally {
      await cleanupPersistence(app);
    }
  });
  async function open() {
    await prepare(app);
    await initialize(app);
    return repository(app);
  }
  it('rejects duplicate legacy keys before DDL and adopts an equivalent named constraint without rewriting BSON', async () => {
    const artifacts = db.collection('generationrunartifact');
    const runId = new ObjectId().toHexString();
    const legacy = {
      brandId,
      runId,
      expiresAt: future(),
      ...(await crypto.encrypt(brandId, runId, { questions: [] })),
      contentKinds: ['questionDefaults'],
    };
    await artifacts.insertMany([{ ...legacy }, { ...legacy }]);
    const report = (await inspect(app)).find(r => r.name === 'generation_artifact_brand_run');
    assert.equal(report?.duplicateKeyGroups, 1);
    await assert.rejects(prepare(app));
    assert.deepEqual(
      (await artifacts.indexes()).map(i => i.name),
      ['_id_']
    );
    assert.equal((await db.listCollections({ name: 'generationrun' }).toArray()).length, 0);
    await artifacts.deleteOne({ runId });
    await artifacts.createIndex({ brandId: 1, runId: 1 }, { name: 'legacy', unique: true });
    const before = await artifacts.findOne({ runId });
    const repo = await open();
    await service.bootstrap();
    assert.deepEqual(await artifacts.findOne({ runId }), before);
    assert.equal((await repo.artifact({ brandId, runId }))?.ciphertext, legacy.ciphertext);
    assert.equal((await inspect(app)).filter(r => r.index === 'ready').length, 8);
  });
  for (const [label, options] of [
    ['hidden', { hidden: true, expireAfterSeconds: 0 }],
    ['wrong TTL', { expireAfterSeconds: 60 }],
    ['partial', { expireAfterSeconds: 0, partialFilterExpression: { brandId: 'X' } }],
  ] as const)
    it('blocks ' + label + ' retention indexes before mutation', async () => {
      const artifacts = db.collection('generationrunartifact');
      await artifacts.createIndex({ expiresAtDate: 1 }, options);
      assert.equal(
        (await inspect(app)).find(r => r.name === 'generation_artifact_expiry_date_ttl')?.index,
        'conflicting'
      );
      await assert.rejects(prepare(app));
      assert.equal((await artifacts.indexes()).length, 2);
    });
  it('purges only unusable deadlines on enabled repair and leaves unrelated indexes intact', async () => {
    const artifacts = db.collection('generationrunartifact');
    await artifacts.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0, name: 'expiresAt_1' });
    await artifacts.createIndex({ brandId: 1, expiresAt: 1 }, { name: 'custom' });
    await artifacts.insertMany(
      [null, 45, 'broken', future()].map((expiresAt, i) => ({ brandId, runId: String(i), expiresAt }))
    );
    const repo = await open();
    await service.bootstrap();
    await service.ensureIndexes();
    await repo.repairRetention();
    assert.equal(await artifacts.countDocuments(), 4);
    assert.ok((await artifacts.indexes()).some(index => index.name === 'expiresAt_1'));
    app.config.generation.enabled = true;
    await Promise.all([repo.repairRetention(), repo.repairRetention()]);
    assert.equal(await artifacts.countDocuments(), 1);
    const row = await artifacts.findOne({ runId: '3' });
    assert.equal(row?.expiresAtDate.toISOString(), row?.expiresAt);
    assert.ok((await artifacts.indexes()).some(index => index.name === 'custom'));
    assert.ok(!(await artifacts.indexes()).some(index => index.name === 'expiresAt_1'));
  });
  it('returns only the single atomic winner and fences mixed predecessors, actors and delayed deliveries', async () => {
    const repo = await open(),
      run = await repo.draft(draft());
    assert.equal(await repo.run({ ...run, brandId: 'tenant-a' }), null);
    assert.equal(await repo.run({ ...run, initiatedByUserId: 'Actor' }), null);
    await assert.rejects(repo.run({ ...run, initiatedByUserId: undefined }));
    await assert.rejects(service.transitionRun(brandId, run.id, ['draft', 'queued'], 'running', {}, 0));
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () => service.transitionRun(brandId, run.id, 'draft', 'queued', { attemptCount: 1 }, 0))
    );
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
    await service.transitionRun(brandId, run.id, 'queued', 'failed', { retryable: true }, 1);
    const retry = await service.transitionRun(brandId, run.id, 'failed', 'queued', { attemptCount: 2 }, 1);
    await repo.acknowledge(retry, 'second');
    await repo.acknowledge({ ...run, attemptCount: 1 }, 'late');
    await assert.rejects(service.transitionRun(brandId, run.id, 'queued', 'failed', {}, 1));
    assert.equal((await repo.run(run))?.queueJobId, 'second');
    assert.equal(await repo.profileUsage(brandId, ['version']), 1);
    assert.equal(await repo.profileUsage('other', ['version']), 0);
    assert.equal(await repo.count(brandId, 'actor'), 1);
    assert.equal(await repo.count(brandId, 'other'), 0);
    assert.equal(await repo.count(brandId, undefined, future()), 0);
    assert.equal(await repo.abandon(run), false);
    await assert.rejects(
      service.transitionRun(brandId, run.id, 'queued', 'running', { targetDescriptor: run.targetDescriptor }, 2)
    );
    await service.transitionRun(brandId, run.id, ['draft', 'queued'], 'running', {}, 2);
    assert.equal((await repo.run(run))?.status, 'running');
  });
  it('rejects mutable identities, invalid audits, diagnostic fields and unsafe retention', async () => {
    const repo = await open();
    await assert.rejects(repo.draft({ ...draft(), diagnosticRetentionDays: 31 }));
    await assert.rejects(repo.draft({ ...draft(), artifactExpiresAt: past }));
    const run = await repo.draft(draft());
    for (const changes of [
      { phase: 'bad' },
      { attemptCount: -1 },
      { attemptCount: 3 },
      { brandId: 'other' },
      { id: 'new' },
      { initiatedByUserId: 'other' },
      { prompt: 'secret' },
      { errorSummary: 'x'.repeat(301) },
      { routerMetadata: { rawResponse: 'secret' } },
    ]) {
      await assert.rejects(Reflect.apply(repo.transition, repo, [run, ['draft'], 'queued', changes, 0]));
    }
    assert.equal((await repo.run(run))?.status, 'draft');
  });
  it('keeps encrypted envelopes scoped, rejects unsupported versions and atomically replaces one ciphertext snapshot', async () => {
    const repo = await open(),
      run = await repo.draft(draft()),
      runId = run.id;
    const key = { brandId, runId },
      secret = 'private-synthetic-marker';
    const first = {
      ...key,
      expiresAt: future(),
      ...(await crypto.encrypt(brandId, runId, { secret })),
      contentKinds: ['frozenInput'],
    };
    await assert.rejects(repo.createArtifact({ ...first, expiresAt: past }));
    const plain = { ...first, payload: secret };
    await assert.rejects(repo.createArtifact(plain));
    await repo.createArtifact(first);
    await assert.rejects(repo.createArtifact(first));
    const snapshot = await repo.artifact(key);
    assert.ok(snapshot);
    assert.equal(snapshot.expiresAtDate?.toISOString(), first.expiresAt);
    assert.ok(!JSON.stringify(snapshot).includes(secret));
    assert.throws(() => envelopeFromArtifact({ ...snapshot, payloadVersion: 2 }));
    await assert.rejects(crypto.decrypt(brandId, 'other', envelopeFromArtifact(snapshot)));
    const next = { ...(await crypto.encrypt(brandId, runId, { candidate: {} })), contentKinds: ['candidate'] };
    assert.equal(await repo.replace({ ...snapshot, runId: 'wrong' }, next), false);
    const winners = await Promise.all([repo.replace(snapshot, next), repo.replace(snapshot, next)]);
    assert.equal(winners.filter(Boolean).length, 1);
    await repo.remove(snapshot);
    const saved = await repo.artifact(key);
    assert.equal(saved?.ciphertext, next.ciphertext);
    assert.equal(saved?.expiresAtDate?.toISOString(), first.expiresAt);
    assert.ok(saved);
    const expiresAt = new Date(Date.now() + 86400000).toISOString();
    assert.ok(await repo.replace(saved, { ...next, expiresAt }));
    assert.equal((await repo.artifact(key))?.expiresAtDate?.toISOString(), expiresAt);
  });
  it('fences renewed leases, replacement attempts and interrupted expiry without expiring committed audits', async () => {
    const repo = await open(),
      run = await repo.draft(draft()),
      table = db.collection('generationrun');
    const filter = { _id: new ObjectId(run.id) };
    await table.updateOne(filter, { $set: { status: 'completed' } });
    const receipt = {
      commitToken: 'owner',
      commitLeaseExpiresAt: future(),
      commitStartedAt: new Date().toISOString(),
      commitAppliedFieldIds: [],
      commitReviewedFieldIds: [],
    };
    const claimed = await repo.claim({ ...run, status: 'completed' }, receipt, 'target');
    assert.ok(claimed);
    await assert.rejects(service.transitionRun(brandId, run.id, 'committing', 'committed', {}, 0));
    const owner = { ...run, commitToken: 'owner' };
    assert.equal(await repo.finish({ ...owner, commitToken: 'lost' }, future()), null);
    assert.equal(await repo.renew({ ...owner, attemptCount: 1 }, future()), null);
    await table.updateOne(filter, { $set: { artifactExpiresAt: past, commitLeaseExpiresAt: past } });
    const [snapshot] = await repo.expired(new Date().toISOString());
    assert.ok(await repo.renew(owner, future()));
    assert.equal(await repo.settle(snapshot, new Date().toISOString(), 'completed'), null);
    const runs = new Runs.GenerationRunService();
    await runs.expireAbandonedRuns();
    assert.equal((await repo.run(run))?.status, 'committing');
    assert.ok(await repo.finish(owner, new Date().toISOString()));
    await runs.expireAbandonedRuns();
    assert.equal((await repo.run(run))?.status, 'committed');
  });
  it('handles absent Waterline admission flags and counts exactly one competing retry', async () => {
    const repo = await open(),
      run = await repo.draft(draft());
    const filter = { _id: new ObjectId(run.id) };
    await db
      .collection('generationrun')
      .updateOne(filter, { $set: { status: 'failed' }, $unset: { admissionPending: '' } });
    assert.equal(await repo.count(brandId), 0);
    const claims = await Promise.all([repo.admission(run, null, true), repo.admission(run, null, true)]);
    assert.equal(claims.filter(Boolean).length, 1);
    assert.equal(await repo.count(brandId), 1);
    assert.equal(await repo.admission({ ...run, attemptCount: 1 }, true, false), false);
    assert.ok(await repo.admission(run, true, false));
    assert.equal(await repo.count(brandId), 0);
  });
  it('rejects a stale repository after shutdown and restores reads on initialization', async () => {
    const old = await open(),
      run = await old.draft(draft());
    await cleanupPersistence(app);
    await initialize(app);
    db = await mongoDatabase(app, 'mongodb');
    await assert.rejects(old.run(run));
    assert.deepEqual(await repository(app).run(run), run);
  });
});
