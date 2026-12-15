import { repositoryFixtures, scopeRepositoryFixtures } from '../helpers/repositoryFixtures';
import { installActorRepositoryMock } from '../helpers/identityMock';
import sinon from 'sinon';
import { canonicalHash } from '../../src/model/generation';
import { Services as Workers } from '../../src/services/GenerationWorkerService';
import { installProfileFixture } from './generation-profile-fixture';
import { installModelFixture } from './generation-model-fixture';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Collection, Db, ObjectId } from 'mongodb';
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
  scopeRepositoryFixtures('GenerationProfileVersion', 'GenerationBinding', 'GenerationModelDeployment', 'GenerationModelConnection');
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
    sinon.restore();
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
    await repo.createArtifact({
      brandId,
      runId: run.id,
      expiresAt: run.artifactExpiresAt,
      ...(await crypto.encrypt(brandId, run.id, {})),
      contentKinds: ['questionDefaults'],
    });
    const filter = { _id: new ObjectId(run.id) };
    await db
      .collection('generationrun')
      .updateOne(filter, { $set: { status: 'failed', retryable: true }, $unset: { admissionPending: '' } });
    assert.equal(await repo.count(brandId), 0);
    const failed = await repo.run(run);
    assert.ok(failed);
    const claims = await Promise.all([repo.reserve(failed, 'first', true), repo.reserve(failed, 'second', true)]);
    assert.equal(claims.filter(Boolean).length, 1);
    assert.equal(await repo.count(brandId), 1);
    const winner = claims[0] ? 'first' : 'second';
    await repo.release({ ...failed, attemptCount: 1 }, winner);
    assert.ok(await repo.ownsSubmission(failed, winner));
    await repo.release(failed, winner);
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
  describe('encrypted submission ownership', () => {
    const actor = {
      brandId,
      userId: 'actor',
      username: 'author',
      roles: ['Editor'],
      branding: 'default',
      portal: 'rdmp',
    };
    const runs = new Runs.GenerationRunService();
    const worker = new Workers.GenerationWorkerService();
    const originals = new Map<string, PropertyDescriptor | undefined>();
    function install(name: string, value: unknown) {
      originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
      Reflect.set(globalThis, name, value);
    }
    const jobs = sinon.stub();
    const invoke = sinon.stub();
    const context = sinon.stub();
    beforeEach(async () => {
      installProfileFixture();
      installModelFixture();
      installActorRepositoryMock({ findOne: () => ({ populate: async () => ({ roles: [{ name: 'Editor' }] }) }) });
      install('BrandingService', { getBrandById: () => ({ id: brandId }) });
      Reflect.set(repositoryFixtures, 'GenerationBinding', {
        findOne: async () => ({
          enabled: true,
          targetRecordType: 'plan',
          targetStartingWorkflowStage: 'draft',
          allowedRoles: ['Editor'],
        }),
      });
      Reflect.set(repositoryFixtures, 'GenerationProfileVersion', {
        findOne: async () => ({
          definition: {
            targetFields: [],
            sourceSlots: [],
            documentSources: {},
            contextLimits: { totalBytes: 8192, maxKnowledgeChunks: 2 },
          },
        }),
      });
      Reflect.set(repositoryFixtures, 'GenerationModelDeployment', { findOne: async () => ({ connectionId: 'c', modelId: 'test' }) });
      Reflect.set(repositoryFixtures, 'GenerationModelConnection', {
        findOne: async () => ({ adapterId: 'fake', endpoint: 'https://fake.invalid', timeoutMs: 1000 }),
      });
      Object.assign(app.config, {
        workflow: {
          plan: {
            draft: {
              starting: true,
              config: { workflow: { stage: 'draft' }, authorization: { editRoles: ['Editor'] } },
            },
          },
        },
      });
      context.reset();
      jobs.reset();
      invoke.reset();
      context.callsFake(async ({ answers }) => ({
        answers,
        sources: [],
        sourceEvidence: [],
        baseTargetDigest: 'base',
      }));
      jobs.resolves({ attrs: { id: 'one' } });
      Object.assign(app.services, {
        generationcontextservice: { prepare: context, buildQuestionDefaults: () => [] },
        generationcryptoservice: crypto,
        agendaqueueservice: { now: jobs },
        generationknowledgeservice: { retrieve: async () => [] },
        generationschemaservice: {
          buildProviderSchema: () => ({ type: 'object' }),
          validateCandidate: () => ({ candidateDigest: 'digest', items: [] }),
        },
        generationpromptservice: { build: () => ({ connection: {}, messages: [] }) },
        generationproviderregistryservice: {
          get: () => ({
            getCapabilities: async () => ({ structuredOutput: true, nonStreaming: true, textInput: true }),
            invoke,
          }),
        },
      });
      await open();
    });
    afterEach(() => {
      for (const [name, desc] of originals)
        if (desc) Object.defineProperty(globalThis, name, desc);
        else Reflect.deleteProperty(globalThis, name);
      originals.clear();
    });
    async function create() {
      const repo = repository(app);
      const run = await repo.draft(draft());
      await repo.createArtifact({
        brandId,
        runId: run.id,
        expiresAt: run.artifactExpiresAt,
        ...(await crypto.encrypt(brandId, run.id, {})),
        contentKinds: ['questionDefaults'],
      });
      return run;
    }
    function execute(runId: string, value: string, documentIds?: string[]) {
      return runs.execute({
        actor,
        brand: {},
        user: {},
        runId,
        answers: [{ id: 'q', value }],
        ...(documentIds ? { documentIds, documentsReviewed: true } : {}),
        targetDraft: {},
        targetForm: draft().targetDescriptor,
      } as Parameters<typeof runs.execute>[0]);
    }
    // Suspend inside the driver, after every application-side ownership check.
    function pauseArtifactWrite(kind: 'payload' | 'claim' | 'release') {
      const stopped = Promise.withResolvers<void>(),
        resume = Promise.withResolvers<void>();
      const driver = Object.getPrototypeOf(db.collection('generationrunartifact')) as Collection;
      const real = driver.updateOne;
      let paused = false;
      sinon.stub(driver, 'updateOne').callsFake(async function (this: Collection, filter, change, options) {
        if (!paused && this.collectionName === 'generationrunartifact' && !Array.isArray(change)) {
          const operation = change.$set?.ciphertext ? 'payload' : change.$set?.submissionToken ? 'claim' : 'release';
          if (operation === kind) {
            paused = true;
            stopped.resolve();
            await resume.promise;
          }
        }
        return real.call(this, filter, change, options);
      });
      return { stopped: stopped.promise, resume: resume.resolve };
    }

    for (const mode of ['replacement-finished', 'replacement-preparing', 'cancelled', 'lease-expired']) {
      it('rejects a delayed physical document removal after ' + mode, async () => {
        const run = await create(),
          repo = repository(app);
        const key = { brandId, runId: run.id };
        const doc = {
          id: 'original',
          name: 'note.txt',
          contentHash: 'demo',
          passages: [{ text: 'input', location: '1' }],
        };
        const before = await crypto.encrypt(brandId, run.id, { questions: [], documents: [doc] });
        await db
          .collection('generationrunartifact')
          .updateOne(key, { $set: { ...before, contentKinds: ['documents'] } });
        const gate = pauseArtifactWrite('payload');
        const preparing = Promise.withResolvers<void>(),
          go = Promise.withResolvers<void>();
        context.callsFake(async ({ answers, documents }) => {
          preparing.resolve();
          if (mode === 'replacement-preparing') await go.promise;
          return { answers, documents, sources: [], sourceEvidence: [], baseTargetDigest: 'replacement' };
        });
        const stale = runs.removeDocument(actor, run.id, doc.id);
        let current: Promise<unknown> | undefined;
        try {
          await Promise.race([gate.stopped, stale.then(() => assert.fail('removal was not paused'))]);
          if (mode === 'cancelled') await runs.requestCancel(actor, run.id);
          else if (mode === 'lease-expired') {
            await db.collection('generationrunartifact').updateOne(key, { $set: { submissionUntil: new Date(0) } });
          } else {
            await db
              .collection('generationrun')
              .updateOne({ _id: new ObjectId(run.id) }, { $set: { submissionExpiresAt: past } });
            current = execute(run.id, 'replacement', [doc.id]);
            if (mode === 'replacement-preparing') await Promise.race([preparing.promise, current]);
            else await current;
          }
          gate.resume();
          await assert.rejects(stale, { code: 'GENERATION_INVALID_STATE' });
        } finally {
          gate.resume();
          go.resolve();
          await current;
        }
        const row = await repo.run(run),
          saved = await repo.artifact(key);
        assert.ok(saved);
        const payload = await crypto.decrypt<{ documents: unknown[]; frozenInput: unknown }>(
          brandId,
          run.id,
          envelopeFromArtifact(saved)
        );
        assert.deepEqual(payload.documents, [doc]);
        if (current) {
          assert.equal(jobs.callCount, 1);
          assert.equal(row?.status, 'queued');
          assert.equal(row.inputDigest, canonicalHash(payload.frozenInput));
        } else {
          assert.equal(jobs.callCount, 0);
          assert.equal(row?.status, mode === 'cancelled' ? 'cancelled' : 'draft');
          assert.equal(saved.ciphertext, before.ciphertext);
        }
      });
    }
    it('completes revocation on a repeated cancellation even while the first revocation is delayed', async () => {
      const run = await create(),
        repo = repository(app);
      assert.ok(await repo.reserve(run, 'old', false));
      const snapshot = await repo.artifact({ brandId, runId: run.id });
      assert.ok(snapshot);
      const gate = pauseArtifactWrite('release');
      const pending = runs.requestCancel(actor, run.id);
      try {
        await Promise.race([gate.stopped, pending.then(() => assert.fail('revocation was not paused'))]);
        assert.equal((await runs.requestCancel(actor, run.id)).status, 'cancelled');
        const changed = { ...(await crypto.encrypt(brandId, run.id, { documents: [] })), contentKinds: ['documents'] };
        assert.equal(await repo.replace(snapshot, changed, 'old'), false);
      } finally {
        gate.resume();
        await pending;
      }
    });
    for (const kind of ['claim', 'release'] as const) {
      it('does not let a delayed artifact ' + kind + ' displace a replacement owner', async () => {
        const run = await create(),
          repo = repository(app);
        if (kind === 'release') assert.ok(await repo.reserve(run, 'old', false));
        const gate = pauseArtifactWrite(kind);
        const stale = kind === 'claim' ? repo.reserve(run, 'old', false) : repo.release(run, 'old');
        try {
          await Promise.race([gate.stopped, stale.then(() => assert.fail('ownership write was not paused'))]);
          if (kind === 'claim')
            await db
              .collection('generationrun')
              .updateOne({ _id: new ObjectId(run.id) }, { $set: { submissionExpiresAt: past } });
          const observed = await repo.run(run);
          assert.ok(observed);
          assert.ok(await repo.reserve(observed, 'new', true));
        } finally {
          gate.resume();
        }
        const result = await stale;
        if (kind === 'claim') assert.equal(result, false);
        assert.ok(await repo.ownsSubmission(run, 'new'));
        const key = { brandId, runId: run.id };
        const artifact = await repo.artifact(key);
        assert.ok(artifact);
        const next = { ...(await crypto.encrypt(brandId, run.id, { documents: [] })), contentKinds: ['documents'] };
        assert.equal(await repo.replace(artifact, next, 'old'), false);
        assert.ok(await repo.replace(artifact, next, 'new'));
        await repo.release(run, 'new');
      });
    }
    it('serializes two draft submissions and document edits across the encrypted write and queue transition', async () => {
      const run = await create(),
        repo = repository(app);
      const entered = Promise.withResolvers<void>(),
        resume = Promise.withResolvers<void>();
      const transition = service.transitionRun.bind(service);
      sinon.stub(service, 'transitionRun').callsFake(async (...args) => {
        if (args[3] === 'queued') {
          entered.resolve();
          await resume.promise;
        }
        return transition(...args);
      });
      const first = execute(run.id, 'first');
      await Promise.race([first, entered.promise]);
      try {
        await assert.rejects(execute(run.id, 'second'), { code: 'GENERATION_INVALID_STATE' });
        await assert.rejects(runs.removeDocument(actor, run.id, 'doc'), { code: 'GENERATION_INVALID_STATE' });
        assert.equal(context.callCount, 1);
      } finally {
        resume.resolve();
        await first;
      }
      const row = await repo.run(run);
      const artifact = await repo.artifact({ brandId, runId: run.id });
      assert.ok(artifact);
      const payload = await crypto.decrypt<{ frozenInput: { answers: { value: string }[] } }>(
        brandId,
        run.id,
        envelopeFromArtifact(artifact)
      );
      assert.equal(payload.frozenInput.answers[0].value, 'first');
      assert.equal(row?.inputDigest, canonicalHash(payload.frozenInput));
      assert.equal(row?.submissionToken, null);
      assert.equal(jobs.callCount, 1);
    });
    it('releases after preparation errors and refuses a cancelled submission before ciphertext replacement', async () => {
      const run = await create(),
        repo = repository(app);
      const before = await repo.artifact({ brandId, runId: run.id });
      context.onFirstCall().rejects(new Error('prepare'));
      await assert.rejects(execute(run.id, 'one'), /prepare/);
      assert.equal((await repo.run(run))?.submissionToken, null);
      context.onSecondCall().callsFake(async () => {
        await runs.requestCancel(actor, run.id);
        return { sources: [] };
      });
      await assert.rejects(execute(run.id, 'two'), { code: 'GENERATION_INVALID_STATE' });
      assert.equal((await repo.run(run))?.status, 'cancelled');
      assert.equal((await repo.run(run))?.submissionToken, null);
      assert.deepEqual(await repo.artifact({ brandId, runId: run.id }), before);
      assert.equal(jobs.callCount, 0);
    });
    it('reclaims a dead retry owner and fences its delayed transition and release, including expiry', async () => {
      const run = await create(),
        repo = repository(app),
        table = db.collection('generationrun'),
        filter = { _id: new ObjectId(run.id) };
      await table.updateOne(filter, { $set: { status: 'failed', retryable: true, attemptCount: 1 } });
      const failed = await repo.run(run);
      assert.ok(failed);
      assert.ok(await repo.reserve(failed, 'old', true));
      await table.updateOne(filter, { $set: { submissionExpiresAt: past } });
      assert.equal(await repo.count(brandId), 0);
      const expired = await repo.run(run);
      assert.ok(expired);
      assert.ok(await repo.reserve(expired, 'new', true));
      assert.equal(await repo.ownsSubmission(failed, 'old'), false);
      await repo.release(failed, 'old');
      await assert.rejects(service.transitionRun(brandId, run.id, 'failed', 'queued', { attemptCount: 2 }, 1, 'old'));
      assert.ok(await repo.ownsSubmission(failed, 'new'));
      await table.updateOne(filter, { $set: { artifactExpiresAt: past } });
      await runs.expireAbandonedRuns();
      const settled = await repo.run(run);
      assert.equal(settled?.status, 'expired');
      assert.equal(settled?.submissionToken, null);
      assert.equal(settled?.admissionPending, false);
    });
    it('fences a suspended submitter after a new process takes over and queues a different answer', async () => {
      const run = await create(),
        repo = repository(app);
      const entered = Promise.withResolvers<void>(),
        resume = Promise.withResolvers<void>();
      context.onFirstCall().callsFake(async ({ answers }) => {
        entered.resolve();
        await resume.promise;
        return { answers, sources: [], baseTargetDigest: 'old' };
      });
      const stale = execute(run.id, 'old');
      await Promise.race([stale, entered.promise]);
      try {
        await db
          .collection('generationrun')
          .updateOne({ _id: new ObjectId(run.id) }, { $set: { submissionExpiresAt: past } });
        await execute(run.id, 'replacement');
      } finally {
        resume.resolve();
      }
      await assert.rejects(stale, { code: 'GENERATION_INVALID_STATE' });
      const artifact = await repo.artifact({ brandId, runId: run.id });
      assert.ok(artifact);
      const payload = await crypto.decrypt<{ frozenInput: { answers: { value: string }[] } }>(
        brandId,
        run.id,
        envelopeFromArtifact(artifact)
      );
      assert.equal(payload.frozenInput.answers[0].value, 'replacement');
      assert.equal((await repo.run(run))?.inputDigest, canonicalHash(payload.frozenInput));
      assert.equal(jobs.callCount, 1);
    });
    it('rejects an authenticated but mismatched frozen input before invoking a provider', async () => {
      const run = await create(),
        repo = repository(app);
      await execute(run.id, 'first');
      const bad = await crypto.encrypt(brandId, run.id, {
        frozenInput: { sources: [], sourceEvidence: [], answers: [] },
      });
      await db.collection('generationrunartifact').updateOne({ brandId, runId: run.id }, { $set: bad });
      await worker.executeQueuedRun({ data: jobs.firstCall.args[1] });
      assert.equal(invoke.callCount, 0);
      assert.equal((await repo.run(run))?.status, 'failed');
      assert.equal((await repo.run(run))?.errorCode, 'GENERATION_INVALID_STATE');
    });
    it('stores only finite reported usage, preserving zero and omitting unavailable cost or tokens', async () => {
      for (const usage of [
        { inputTokens: 11, outputTokens: 2, cost: 0 },
        { inputTokens: 11, outputTokens: 2, cost: undefined },
        { inputTokens: 11, outputTokens: undefined, cost: 0.1 },
      ]) {
        const run = await create();
        invoke.resolves({ content: '{}', usage });
        await execute(run.id, 'accepted');
        await worker.executeQueuedRun({ data: jobs.lastCall.args[1] });
        const row = await db.collection('generationrun').findOne({ _id: new ObjectId(run.id) });
        assert.equal(row?.status, 'completed');
        assert.deepEqual(row?.usage, Object.fromEntries(Object.entries(usage).filter(([, v]) => v !== undefined)));
      }
      for (const usage of [{ cost: Infinity }, { inputTokens: NaN }, { secret: undefined }, { cost: '0' }]) {
        const run = await create();
        await assert.rejects(
          Reflect.apply(repository(app).transition, repository(app), [run, ['draft'], 'queued', { usage }, 0])
        );
        assert.equal((await repository(app).run(run))?.status, 'draft');
      }
    });
  });
});
