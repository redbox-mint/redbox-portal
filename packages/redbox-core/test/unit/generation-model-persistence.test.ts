import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import sinon from 'sinon';
import {
  initializePersistence,
  cleanupPersistence,
  mongoDatabase,
  initializeGenerationModelPersistence,
  getGenerationModelRepository,
  inspectGenerationModelPersistence,
  ensureGenerationModelPersistenceIndexes,
} from '../../src/persistence/runtime';
import { canonicalHash } from '../../src/model/generation';
import { generationDeploymentContent } from '../../src/model/generation/generation-model-helpers';
import { Services } from '../../src/services/GenerationModelService';

const provider = {
  brandId: 'a',
  key: ' Demo_Provider ',
  name: ' Demo ',
  adapterId: 'fake',
  enabled: true,
  endpoint: 'https://EXAMPLE.invalid/',
  authStrategy: 'none',
  timeoutMs: 90000,
  createdBy: 'actor',
  updatedBy: 'actor',
};
const draft = (connectionId: string) => ({
  brandId: 'a',
  key: 'Model A',
  name: 'Model',
  version: 1,
  status: 'draft',
  connectionId,
  modelId: 'fake',
  requiredCapabilities: { textInput: true },
  parameters: { 'a.b': [null, true, { nested: '$value' }] },
  createdBy: 'actor',
});

(process.env.MONGO_TEST_URL ? describe : describe.skip)('managed generation models', function () {
  this.timeout(30000);
  let app: Sails.Application;
  let original: PropertyDescriptor | undefined;
  beforeEach(async () => {
    const url = new URL(process.env.MONGO_TEST_URL!);
    url.pathname = '/generation_test_' + randomUUID().replaceAll('-', '');
    app = { config: { datastores: { mongodb: { url: url.href } } } } as unknown as Sails.Application;
    original = Object.getOwnPropertyDescriptor(globalThis, 'sails');
    Object.assign(globalThis, { sails: app });
    await initializePersistence(app);
  });
  afterEach(async () => {
    sinon.restore();
    if (original) Object.defineProperty(globalThis, 'sails', original);
    else Reflect.deleteProperty(globalThis, 'sails');
    await initializePersistence(app);
    try {
      await (await mongoDatabase(app, 'mongodb')).dropDatabase();
    } finally {
      await cleanupPersistence(app);
    }
  });
  async function start() {
    await initializePersistence(app);
    await ensureGenerationModelPersistenceIndexes(app);
    await initializeGenerationModelPersistence(app);
    return getGenerationModelRepository(app);
  }

  it('fails closed on duplicate or conflicting legacy indexes without changing rows and retries initialization', async () => {
    await assert.rejects(initializeGenerationModelPersistence(app), /not ready/);
    await initializePersistence(app);
    const db = await mongoDatabase(app, 'mongodb');
    const rows = db.collection('generationmodelconnection');
    const historical = { ...provider, key: 'demo-provider', deletionClaim: null, dataPolicy: null };
    const { insertedIds } = await rows.insertMany([{ ...historical }, { ...historical }]);
    const conflict = await rows.createIndex({ brandId: 1, key: 1 });
    const [report] = await inspectGenerationModelPersistence(app);
    assert.equal(report.index, 'conflicting');
    assert.equal(report.duplicateKeyGroups, 1);
    await assert.rejects(ensureGenerationModelPersistenceIndexes(app), /not ready/);
    assert.equal(await rows.countDocuments(), 2);
    await rows.dropIndex(conflict);
    await rows.deleteOne({ _id: insertedIds[1] });
    await rows.updateOne({ _id: insertedIds[0] }, { $set: { key: 'Demo Provider' } });
    await assert.rejects(ensureGenerationModelPersistenceIndexes(app), /noncanonical/);
    await rows.updateOne({ _id: insertedIds[0] }, { $set: { key: historical.key } });
    const repository = await start();
    const id = insertedIds[0].toHexString();
    const saved = await repository.connection('a', id);
    assert.deepEqual(saved, { ...historical, id });
    assert.ok(saved);
    assert.ok(await repository.claimConnection(saved, 'claim'));
    assert.equal(await repository.claimConnection(saved, 'other'), null);
    assert.equal((await inspectGenerationModelPersistence(app)).filter(row => row.index === 'ready').length, 5);
  });

  it('normalizes and scopes unique provider identities, rejects embedded credentials and fences stale health and deletion', async () => {
    const repo = await start();
    const extra = { ...provider, apiKey: 'do-not-store', secretRef: 'env:TEST_KEY' };
    const results = await Promise.allSettled([
      repo.createConnection(extra),
      repo.createConnection({ ...extra, key: 'demo-provider' }),
    ]);
    assert.equal(results.filter(row => row.status === 'fulfilled').length, 1);
    assert.equal(results.find(row => row.status === 'rejected')?.reason.code, 'E_UNIQUE');
    const saved = await repo.provider('a', provider.key);
    assert.ok(saved);
    assert.equal(saved.nameLower, 'demo');
    assert.equal(saved.endpoint, 'https://example.invalid');
    assert.equal(saved.secretRef, 'env:TEST_KEY');
    assert.ok(!JSON.stringify(saved).includes(extra.apiKey));
    assert.equal(await repo.connection('b', saved.id), null);
    await repo.createConnection({ ...provider, brandId: 'b' });
    for (const invalid of [
      { timeoutMs: 0 },
      { endpoint: 'https://user:pass@example.invalid' },
      { dataPolicy: { nested: [{ token: 'private' }] } },
      { nonSecretHeaders: { Authorization: 'private' } },
      { secretRef: 'raw-key' },
      { secretRef: 'appconfig:b:demo-provider' },
    ]) {
      await assert.rejects(repo.createConnection({ ...provider, ...invalid }), { code: 'E_INVALID_NEW_RECORD' });
    }
    const changed = await repo.saveConnection(saved, { ...provider, nonSecretHeaders: { X: 'changed' } }, 'editor');
    assert.ok(changed);
    await repo.recordHealth(saved, 'healthy', 'stale');
    assert.equal((await repo.connection('a', saved.id))?.lastHealthStatus, '');
    const claimed = await repo.claimConnection(changed, 'mine');
    assert.ok(claimed);
    assert.equal(await repo.deleteConnection(claimed, 'other'), false);
    assert.equal(await repo.deleteConnection({ ...claimed, brandId: 'b' }, 'mine'), false);
    await repo.releaseConnection(claimed, 'mine');
    assert.equal(await repo.deleteConnection(claimed, 'mine'), false);
    await cleanupPersistence(app);
    await assert.rejects(repo.connections('a'), /initialization/);
    assert.equal((await (await start()).connections('a')).length, 1);
  });

  it('preserves legacy missing and null fields during draft compensation and applies Waterline defaults to new rows', async () => {
    const repo = await start();
    const { enabled, timeoutMs, endpoint, ...input } = provider;
    const saved = await repo.createConnection(input);
    assert.equal(saved.enabled, true);
    assert.equal(saved.timeoutMs, 90000);
    assert.equal(saved.endpoint, '');
    assert.equal(saved.nonSecretHeaders, null);
    assert.equal(saved.createdAt, saved.updatedAt);
    await repo.recordHealth(saved, 'healthy', 'now');
    assert.equal((await repo.connection('a', saved.id))?.lastHealthStatus, 'healthy');
    const db = await mongoDatabase(app, 'mongodb');
    const { parameters, status, ...fields } = draft(saved.id);
    const row = await repo.createDeployment(fields);
    assert.equal(row.status, 'draft');
    assert.equal(row.parameters, null);
    await db.collection('generationmodeldeployment').updateOne({ brandId: 'a' }, { $unset: { parameters: '' } });
    const before = await repo.deployment('a', row.id);
    assert.ok(before);
    const edited = await repo.editDraft(before, { ...before, parameters, routingPolicy: {} });
    assert.ok(edited);
    const restored = await repo.editDraft(edited, before);
    assert.ok(restored);
    assert.equal(Object.hasOwn(restored, 'parameters'), false);
    assert.equal(restored.routingPolicy, null);
    assert.equal(restored.contentHash, before.contentHash);
  });

  it('serializes edit, publish and deletion and preserves JSON, audit and newer same-hash labels', async () => {
    const repo = await start();
    const input = draft((await repo.createConnection(provider)).id);
    const saved = await repo.createDeployment(input);
    assert.equal(saved.contentHash, canonicalHash(generationDeploymentContent(input)));
    await assert.rejects(repo.createDeployment({ ...input, key: 'model-a' }), { code: 'E_UNIQUE' });
    await repo.createDeployment({ ...input, version: 2 });
    assert.equal((await repo.deployments('a', { key: saved.key })).length, 2);
    assert.equal(await repo.deployment('b', saved.id), null);
    assert.deepEqual((await repo.deployment('a', saved.id))?.parameters, input.parameters);
    const edited = await repo.editDraft(saved, { ...saved, name: 'Renamed' });
    assert.ok(edited);
    await repo.undoCreation(saved);
    assert.equal(await repo.editDraft(saved, saved), null);
    assert.equal(await repo.publish(saved, {}, 'stale'), null);
    const results = await Promise.all([repo.publish(edited, { ok: true }, 'actor'), repo.publish(edited, {}, 'late')]);
    assert.equal(results.filter(Boolean).length, 1);
    const published = results.find(row => row);
    assert.ok(published);
    assert.deepEqual(await repo.deployment('a', saved.id, true), published);
    assert.equal(await repo.editDraft(published, saved), null);
    const retired = await repo.retire(published);
    assert.ok(retired);
    const claim = await repo.claimDeployment(retired);
    assert.ok(claim);
    await repo.releaseDeployment(claim, retired.status);
    assert.equal(await repo.deleteClaimed('a', [claim]), false);
    assert.equal((await repo.deployment('a', saved.id))?.status, 'retired');
  });

  it('rejects key and ObjectId aliases on links, profile checks and destructive writes', async () => {
    const repo = await start();
    const service = new Services.GenerationModelService();
    const saved = await repo.createConnection(provider);
    const model = await repo.createDeployment(draft(saved.id));
    const upper = saved.id.toUpperCase();
    const alias = model.id.toUpperCase();
    const missing = { code: 'GENERATION_ACTION_NOT_AVAILABLE' };
    await assert.rejects(service.deleteModel('a', 'Model_A'), missing);
    assert.deepEqual(await repo.deployments('a', { key: 'Model_A' }), []);
    await assert.rejects(service.deleteConnection('a', upper), missing);
    assert.equal(await repo.connection('a', upper, true), null);
    assert.equal(await repo.deployment('a', alias), null);
    const fields = { name: 'Demo', modelId: 'demo', connectionId: upper };
    await assert.rejects(service.createModel('a', { ...fields, key: 'variant' }, 'actor'), missing);
    await assert.rejects(service.updateDeploymentDraft('a', model.id, { ...fields, expectedContentHash: model.contentHash }), missing);
    await assert.rejects(repo.createDeployment({ ...draft(upper), version: 2 }), /Invalid generation connection ID/);
    await assert.rejects(repo.editDraft(model, fields), /Invalid generation connection ID/);
    await assert.rejects(repo.claimConnection({ ...saved, id: upper }, 'owner'), /Invalid generation model ID/);
    const published = await repo.publish(model, {}, 'actor');
    assert.ok(published);
    assert.equal(await repo.deployment('a', alias, true), null);
    await assert.rejects(service.retireDeployment('a', alias), missing);
    await assert.rejects(repo.retire({ ...published, id: alias }), /Invalid generation model ID/);
    assert.deepEqual(await repo.deployment('a', model.id), published);
    assert.equal((await service.deleteConnection('a', saved.id)).deleted, false);
  });

  it('compensates an attachment when the provider was deleted before the insert', async () => {
    const repo = await start();
    const saved = await repo.createConnection(provider);
    const insert = repo.createDeployment;
    sinon.stub(repo, 'createDeployment').callsFake(async input => {
      const claimed = await repo.claimConnection(saved, 'owner');
      assert.ok(claimed);
      assert.ok(await repo.deleteConnection(claimed, 'owner'));
      return insert(input);
    });
    const service = new Services.GenerationModelService();
    await assert.rejects(service.createDeployment('a', draft(saved.id)), { code: 'GENERATION_TARGET_CONFLICT' });
    assert.deepEqual(await repo.deployments('a'), []);
  });
  describe('provider credential ownership', () => {
    const settings = { key: 'owned', name: 'Original', adapterId: 'bedrock', region: 'us-east-1',
      enabled: true, authStrategy: 'bearer', timeoutMs: 1500 };
    const conflict = { code: 'GENERATION_TARGET_CONFLICT' };
    const unavailable = { code: 'GENERATION_PROVIDER_UNAVAILABLE' };
    let previous: PropertyDescriptor | undefined;
    let service: Services.GenerationModelService;
    let peer: Services.GenerationModelService;
    let stored: string;
    const writer = sinon.stub<[string, string, string], Promise<void>>();
    beforeEach(() => {
      previous = Object.getOwnPropertyDescriptor(globalThis, 'AppConfigService');
      stored = '';
      writer.reset();
      writer.callsFake(async (_brand, _key, value) => { stored = value; });
      Object.assign(globalThis, { AppConfigService: { setGenerationProviderKey: writer } });
      Object.assign(app.config, { generation: { adapters: ['bedrock'], provider: { timeoutMs: 90000 } } });
      Object.assign(app, { services: {
        generationproviderregistryservice: { list: () => ['bedrock'], get: () => assert.fail('No network provider') },
        generationsecretresolverservice: { schemes: () => ['appconfig'], resolve: () => assert.fail('No external secrets'),
          status: async () => ({ configured: true }) },
      } });
      service = new Services.GenerationModelService();
      peer = new Services.GenerationModelService();
    });
    afterEach(() => {
      if (previous) Object.defineProperty(globalThis, 'AppConfigService', previous);
      else Reflect.deleteProperty(globalThis, 'AppConfigService');
    });
    const create = () => service.saveAdminConnection('a', { ...settings, apiKey: 'initial-test' }, 'owner');
    for (const mode of ['create', 'rotate', 'clear', 'delete']) {
      it('excludes a second worker during ' + mode + ' and permits reuse only after deletion', async () => {
        const repo = await start();
        if (mode !== 'create') await create();
        const old = await repo.provider('a', settings.key);
        const gate = Promise.withResolvers<void>();
        const entered = Promise.withResolvers<void>();
        writer.callsFake(async (_brand, _key, value) => {
          entered.resolve();
          await gate.promise;
          stored = value;
        });
        const change = mode === 'clear' ? { authStrategy: 'aws-default-chain' } : { apiKey: 'replacement-test' };
        const pending = mode === 'delete' ? service.deleteConnection('a', old!.id)
          : service.saveAdminConnection('a', { ...settings, ...change }, 'owner', old?.id);
        await Promise.race([entered.promise, pending.then(() => assert.fail('AppConfig writer was bypassed'))]);
        const owner = await repo.provider('a', settings.key);
        assert.ok(owner?.deletionClaim);
        try {
          await assert.rejects(peer.deleteConnection('a', owner.id), conflict);
          await assert.rejects(peer.saveAdminConnection('a', { ...settings, name: 'Rename' }, 'other', owner.id), conflict);
          await assert.rejects(peer.saveAdminConnection('a', { ...settings, apiKey: 'other-test' }, 'other'), { code: 'E_UNIQUE' });
          assert.equal(await repo.cancelReservation(owner, 'wrong'), false);
          assert.equal(await repo.saveConnection(owner, owner, 'other', 'wrong'), null);
          assert.equal(writer.callCount, old ? 2 : 1);
        } finally { gate.resolve(); }
        await pending;
        assert.equal(stored, mode === 'clear' || mode === 'delete' ? '' : 'replacement-test');
        if (mode !== 'delete') {
          const current = await repo.connection('a', owner.id);
          assert.ok(current);
          assert.equal(current.deletionClaim, null);
          assert.equal(current.secretRef, mode === 'clear' ? '' : 'appconfig:a:owned');
          assert.ok(!JSON.stringify(current).includes('replacement-test'));
          await peer.deleteConnection('a', owner.id);
        }
        await create();
        assert.equal(stored, 'initial-test');
        assert.notEqual((await repo.provider('a', settings.key))?.id, owner.id);
        assert.equal(await repo.cancelReservation(owner, owner.deletionClaim), false);
      });
    }
    for (const mode of ['rotate', 'clear']) {
      it('rejects a stale ' + mode + ' before touching the credential', async () => {
        const repo = await start();
        await create();
        const saved = await repo.provider('a', settings.key);
        assert.ok(saved);
        const claim = repo.claimConnection;
        sinon.stub(repo, 'claimConnection').callsFake(async (row, token) => {
          await peer.saveAdminConnection('a', { ...settings, name: 'Renamed' }, 'other', row.id);
          return claim(row, token);
        });
        const change = mode === 'clear' ? { authStrategy: 'aws-default-chain' } : { apiKey: 'rejected-test' };
        await assert.rejects(service.saveAdminConnection('a', { ...settings, ...change }, 'owner', saved.id), conflict);
        assert.equal(writer.callCount, 1);
        assert.equal(stored, 'initial-test');
        assert.equal((await repo.connection('a', saved.id))?.name, 'Renamed');
      });
    }
    it('retains a failed cleanup claim without revealing the writer error or releasing the identity', async () => {
      const repo = await start();
      writer.rejects(new Error('initial-test'));
      await assert.rejects(create(), (error: Error & { code?: string }) =>
        error.code === unavailable.code && !error.message.includes('initial-test'));
      assert.equal(writer.callCount, 2);
      const row = await repo.provider('a', settings.key);
      assert.ok(row?.deletionClaim);
      assert.equal(row.enabled, false);
      assert.ok(!JSON.stringify(row).includes('initial-test'));
      await assert.rejects(peer.deleteConnection('a', row.id), conflict);
      await assert.rejects(create(), { code: 'E_UNIQUE' });
      assert.equal(writer.callCount, 2);
    });
    it('does not compensate an ambiguous acknowledgement after a new owner acquires the key', async () => {
      const repo = await start();
      const save = repo.saveConnection;
      const stub = sinon.stub(repo, 'saveConnection').callsFake(async (...args) => {
        stub.restore();
        const committed = await save(...args);
        assert.ok(committed);
        await peer.deleteConnection('a', committed.id);
        await peer.saveAdminConnection('a', { ...settings, apiKey: 'new-owner-test' }, 'other');
        throw new Error('lost acknowledgement');
      });
      await assert.rejects(create(), /lost acknowledgement/);
      assert.equal(stored, 'new-owner-test');
      assert.equal(writer.callCount, 3);
    });
    for (const action of ['rotate', 'delete']) {
      it('keeps the existing identity claimed after an ambiguous ' + action, async () => {
        const repo = await start();
        await create();
        const saved = await repo.provider('a', settings.key);
        assert.ok(saved);
        writer.rejects(new Error('synthetic failure'));
        await assert.rejects(action === 'delete' ? service.deleteConnection('a', saved.id)
          : service.saveAdminConnection('a', { ...settings, apiKey: 'rotation-test' }, 'owner', saved.id), unavailable);
        const row = await repo.connection('a', saved.id);
        assert.ok(row?.deletionClaim);
        assert.equal(row.secretRef, saved.secretRef);
        await assert.rejects(peer.deleteConnection('a', saved.id), conflict);
        assert.equal(writer.callCount, 2);
      });
    }
  });
});
