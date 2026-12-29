import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import { portalGenerationModels } from '../../src/application/portal/generationModels';
import { generationDefaults } from '../../src/config/generationDefaults';
import { GenerationError } from '../../src/model/generation';
import { definePersistenceGroup } from '../../src/persistence/groupRuntime';
import type { PersistenceOwner } from '../../src/persistence/owner';
import { cleanupPersistence, initializeOwnedPersistence, persistenceStatus } from '../../src/persistence/runtime';
import { FakeGenerationProvider } from '../../src/services/generation/providers/FakeGenerationProvider';

const owners: PersistenceOwner[] = [];
const draft = { connectionId: 'connection', name: 'Model', modelId: 'model' };
const trial = { draft, mode: 'text', prompt: 'sample' };
const result = { content: 'safe', requestedModel: 'model' };
const rejected = (code: string) => (error: unknown) => error instanceof GenerationError && error.code === code;

async function fixture(secret = 'synthetic-credential') {
  const generation = generationDefaults();
  generation.enabled = true;
  const owner = { config: { generation }, log: { warn: sinon.stub() } };
  owners.push(owner);
  const fields = { key: 'provider', name: 'Provider', enabled: true, adapterId: 'openrouter',
    timeoutMs: 1000, authStrategy: 'bearer', secretRef: 'appconfig:brand:provider' };
  const connection = { ...fields, id: 'connection', brandId: 'brand', endpoint: 'https://openrouter.ai/api/v1' };
  const deployment = { ...draft, id: 'version', brandId: 'brand', status: 'published', contentHash: 'a'.repeat(64) };
  const models = {
    connection: sinon.stub().resolves(connection), connections: sinon.stub().resolves([connection]),
    deployments: sinon.stub().resolves([]), deployment: sinon.stub().resolves(deployment),
    claimConnection: sinon.stub().callsFake(async (row, claim) => ({ ...row, deletionClaim: claim })),
    saveConnection: sinon.stub().resolves(connection), publish: sinon.stub().resolves(null),
    deleteConnection: sinon.stub().resolves(true), editDraft: sinon.stub().resolves(null),
    claimDeployment: sinon.stub().resolves(deployment), releaseDeployment: sinon.stub().resolves(deployment),
  };
  const profiles = { profiles: async () => [], versions: async () => [], usesPublishedModel: sinon.stub().resolves(true) };
  const keys = { getGenerationProviderKey: sinon.stub().returns(secret), setGenerationProviderKey: sinon.stub().resolves() };
  const data = { reference: { appConfigs: { get: () => keys } } } as unknown as Parameters<typeof portalGenerationModels>[1];
  const invoke = sinon.stub().resolves(result);
  const provide = sinon.stub().callsFake((adapterId: string) => Object.assign(new FakeGenerationProvider(), { adapterId, invoke }));
  const factory = portalGenerationModels(owner, data, { LOCAL: secret }, provide);
  initializeOwnedPersistence(owner);
  for (const [name, repo] of Object.entries({ 'generation-model': models, 'generation-profile': profiles }))
    await definePersistenceGroup<object, PersistenceOwner>(name, async () => repo).initializeOwned(owner);
  return { owner, generation, fields, connection, deployment, models, keys, invoke, provide, factory, service: factory('brand') };
}

describe('owned model administration', () => {
  afterEach(async () => {
    for (const owner of owners.splice(0)) await cleanupPersistence(owner);
  });

  it('keeps disabled settings readable without creating a provider and gates live trials', async () => {
    const f = await fixture();
    f.generation.enabled = false;
    sinon.assert.notCalled(f.keys.getGenerationProviderKey);
    const overview = await f.service.adminOverview('brand');
    assert.equal(overview.enabled, false);
    assert.equal(overview.connections[0].secretConfigured, true);
    assert(!JSON.stringify(overview).includes('synthetic-credential'));
    await assert.rejects(f.service.tryPrompt('brand', 'actor', trial), rejected('GENERATION_NOT_CONFIGURED'));
    sinon.assert.notCalled(f.provide);
    sinon.assert.notCalled(f.invoke);
  });

  it('isolates brands, provider keys, exact owners and the selected environment', async () => {
    const f = await fixture(), other = await fixture('second-credential');
    await assert.rejects(f.service.adminOverview('other'));
    for (const ref of ['appconfig:other:provider', 'appconfig:brand:other', 'APPCONFIG:brand:provider']) {
      f.connection.secretRef = ref;
      await assert.rejects(f.service.adminOverview('brand'));
      await assert.rejects(f.service.deleteConnection('brand', 'connection'));
      await assert.rejects(f.service.tryPrompt('brand', 'actor', trial));
    }
    sinon.assert.notCalled(f.keys.getGenerationProviderKey);
    sinon.assert.notCalled(f.keys.setGenerationProviderKey);
    f.connection.secretRef = 'env:LOCAL';
    await f.service.tryPrompt('brand', 'actor', trial);
    await other.service.tryPrompt('brand', 'actor', trial);
    assert(f.invoke.firstCall.args[0].connection.secret === 'synthetic-credential');
    assert(other.invoke.firstCall.args[0].connection.secret === 'second-credential');
  });

  it('shares the actor cooldown across requests, connection tests and profile trials', async () => {
    const f = await fixture();
    await f.service.tryPrompt('brand', 'actor', trial);
    const service = f.factory('brand');
    await assert.rejects(service.testConnectionDraft('brand', 'actor', { connectionId: 'connection', connection: f.fields }),
      rejected('GENERATION_RATE_LIMITED'));
    await assert.rejects(service.testProfileRequests('brand', 'actor', 'version', [f.invoke.firstCall.args[0]]),
      rejected('GENERATION_RATE_LIMITED'));
    await service.tryPrompt('brand', 'another', trial);
    sinon.assert.calledTwice(f.invoke);
  });

  it('rejects alternate paths, implicit regional hosts and disabled adapters before credential use', async () => {
    const f = await fixture();
    f.connection.endpoint += '/alternate';
    await assert.rejects(f.service.tryPrompt('brand', 'a', trial));
    f.connection.adapterId = 'bedrock';
    f.connection.endpoint = 'https://bedrock-runtime.us-east-1.amazonaws.com';
    await assert.rejects(f.service.tryPrompt('brand', 'b', trial));
    f.generation.adapters = [];
    await assert.rejects(f.service.tryPrompt('brand', 'c', trial));
    sinon.assert.notCalled(f.keys.getGenerationProviderKey);
    sinon.assert.notCalled(f.invoke);
  });

  it('bounds trial content, rejects JSON and metadata echoes and returns only finite metrics', async () => {
    const f = await fixture();
    for (const [index, change] of [{ content: '{"value":"synthetic-\\u0063redential"}' },
      { actualProvider: 'synthetic-credential' }, { finishReason: 'synthetic-credential' }].entries()) {
      f.invoke.resolves({ ...result, ...change });
      await assert.rejects(f.service.tryPrompt('brand', String(index), trial), rejected('GENERATION_OUTPUT_PARSE_FAILED'));
    }
    f.invoke.resolves({ ...result, usage: { cost: 0, totalTokens: Infinity, extra: 'private' } });
    assert.deepEqual((await f.service.tryPrompt('brand', 'metrics', trial)).usage, { cost: 0 });
    f.generation.provider.maxRequestBytes = 1;
    await assert.rejects(f.service.tryPrompt('brand', 'bounded', trial), rejected('GENERATION_REQUEST_INVALID'));
    assert.equal(f.invoke.callCount, 4);
  });

  it('selects explicit fake and regional Bedrock default chain without reading a bearer secret', async () => {
    const f = await fixture();
    Object.assign(f.connection, { adapterId: 'fake', endpoint: '', authStrategy: 'none', secretRef: '' });
    await f.service.tryPrompt('brand', 'fake', trial);
    f.generation.outbound.allowedHosts.push('bedrock-runtime.us-east-1.amazonaws.com');
    Object.assign(f.connection, { adapterId: 'bedrock', authStrategy: 'aws-default-chain',
      endpoint: 'https://bedrock-runtime.us-east-1.amazonaws.com' });
    await f.service.tryPrompt('brand', 'aws', trial);
    assert.deepEqual(f.provide.getCalls().map(call => call.args[0]), ['fake', 'bedrock']);
    sinon.assert.notCalled(f.keys.getGenerationProviderKey);
    assert.equal(f.invoke.lastCall.args[0].connection.secret, undefined);
  });

  it('rejects echoes across the profile seam and sanitizes adapter failures', async () => {
    const f = await fixture();
    await f.service.tryPrompt('brand', 'first', trial);
    const request = { ...f.invoke.firstCall.args[0], connection: {} };
    f.invoke.resolves({ ...result, actualModel: 'synthetic-credential' });
    await assert.rejects(f.service.testProfileRequests('brand', 'profile', 'version', [request]),
      rejected('GENERATION_OUTPUT_PARSE_FAILED'));
    f.invoke.rejects(new GenerationError('GENERATION_PROVIDER_TIMEOUT', 'private response', true, 'private'));
    await assert.rejects(f.service.tryPrompt('brand', 'another', trial), (error: unknown) =>
      error instanceof GenerationError && !error.message.includes('private') && !error.correlationId && error.retryable);
  });

  it('guards reviewed content and releases a retirement claim when profiles still reference the model', async () => {
    const f = await fixture();
    await assert.rejects(f.service.retireDeployment('brand', 'version'), rejected('GENERATION_INVALID_STATE'));
    sinon.assert.calledOnce(f.models.releaseDeployment);
    f.deployment.status = 'draft';
    await assert.rejects(f.service.publishDeployment('brand', 'version', 'actor', 'stale'), rejected('GENERATION_TARGET_CONFLICT'));
    sinon.assert.notCalled(f.models.publish);
    await assert.rejects(f.service.updateDeploymentDraft('brand', 'version', { ...draft, expectedContentHash: f.deployment.contentHash }),
      rejected('GENERATION_TARGET_CONFLICT'));
    sinon.assert.calledOnce(f.models.editDraft);
  });

  it('does not clear a rotated key on an ambiguous save or delete a row after an ambiguous clear', async () => {
    const f = await fixture();
    f.models.saveConnection.rejects(new Error('unacknowledged'));
    await assert.rejects(f.service.saveAdminConnection('brand', { ...f.fields, apiKey: 'replacement' }, 'actor', 'connection'));
    sinon.assert.calledOnce(f.keys.setGenerationProviderKey);
    assert(f.keys.setGenerationProviderKey.firstCall.args[2] === 'replacement');
    f.keys.setGenerationProviderKey.rejects(new Error('unacknowledged'));
    await assert.rejects(f.service.deleteConnection('brand', 'connection'));
    sinon.assert.notCalled(f.models.deleteConnection);
  });

  it('retains a provider ignoring cancellation through timeout and persistence shutdown', async () => {
    const f = await fixture();
    f.generation.provider.timeoutMs = 20;
    const pending = Promise.withResolvers<typeof result>();
    f.invoke.returns(pending.promise);
    await assert.rejects(f.service.tryPrompt('brand', 'actor', trial), rejected('GENERATION_PROVIDER_TIMEOUT'));
    assert(f.invoke.firstCall.args[1].aborted);
    const closing = cleanupPersistence(f.owner);
    assert(persistenceStatus(f.owner).operations > 0);
    pending.resolve(result);
    await closing;
    assert.equal(persistenceStatus(f.owner).operations, 0);
  });
});

describe('model connection compatibility and privacy', () => {
  afterEach(async () => {
    for (const owner of owners.splice(0)) await cleanupPersistence(owner);
  });

  it('publishes the development fake and runs both trials locally without credentials', async () => {
    const f = await fixture();
    Object.assign(f.connection, { adapterId: 'fake', key: 'demo-fake-generation', timeoutMs: 10000,
      endpoint: 'https://fake.invalid/v1', authStrategy: 'none', secretRef: '' });
    f.deployment.status = 'draft';
    f.models.publish.callsFake(async () => Object.assign(f.deployment, { status: 'published' }));
    const service = portalGenerationModels(f.owner, {} as Parameters<typeof portalGenerationModels>[1], {})('brand');
    const published = await service.publishDeployment('brand', 'version', 'admin', f.deployment.contentHash);
    assert.equal(published.status, 'published');
    assert.equal((await service.tryPrompt('brand', 'prompt', trial)).actualProvider, 'fake');
    const [profile] = await service.testProfileRequests('brand', 'profile', 'version', [{
      connection: { endpoint: '', timeoutMs: 1000 }, deployment: { modelId: 'model' },
      messages: [{ role: 'user', content: 'sample' }], correlationId: 'demo',
    }]);
    assert.equal(profile.actualProvider, 'fake');
    f.connection.endpoint += '/other';
    await assert.rejects(service.tryPrompt('brand', 'wrong-path', trial), rejected('GENERATION_DEPLOYMENT_INCOMPATIBLE'));
    f.connection.endpoint = 'https://fake.invalid/v1';
    f.connection.secretRef = 'env:LOCAL';
    await assert.rejects(service.tryPrompt('brand', 'with-secret', trial), rejected('GENERATION_DEPLOYMENT_INCOMPATIBLE'));
    sinon.assert.notCalled(f.invoke);
  });

  it('saves and invokes with legal token punctuation and ordinary values', async () => {
    const f = await fixture();
    const nonSecretHeaders = { X_Trace: 'session label', 'X-Title': 'Portal' };
    f.models.saveConnection.callsFake(async (_row, fields) => Object.assign(f.connection, fields));
    const saved = await f.service.saveAdminConnection('brand', { ...f.fields, nonSecretHeaders }, 'admin', 'connection');
    assert.deepEqual(saved.nonSecretHeaders, nonSecretHeaders);
    await f.service.tryPrompt('brand', 'actor', trial);
    assert.deepEqual(f.invoke.firstCall.args[0].connection.nonSecretHeaders, nonSecretHeaders);
  });

  it('rejects malformed persisted headers before resolving or invoking', async () => {
    const f = await fixture();
    for (const [index, nonSecretHeaders] of [
      { 'bad name': 'value' }, { Authorization: 'value' }, { X_Trace: 'a\r\nb' }, { X_Trace: 'a'.repeat(2001) },
      { X_Trace: 5 }, Object.fromEntries(Array.from({ length: 31 }, (_, i) => ['X-' + i, 'value'])),
    ].entries()) {
      Object.assign(f.connection, { nonSecretHeaders });
      await assert.rejects(f.service.tryPrompt('brand', String(index), trial), rejected('GENERATION_DEPLOYMENT_INCOMPATIBLE'));
      await assert.rejects(f.service.saveAdminConnection('brand', { ...f.fields, nonSecretHeaders }, 'admin', 'connection'),
        rejected('GENERATION_REQUEST_INVALID'));
    }
    sinon.assert.notCalled(f.keys.getGenerationProviderKey);
    sinon.assert.notCalled(f.models.saveConnection);
    sinon.assert.notCalled(f.invoke);
  });

  it('refuses raw and JSON-encoded credentials before create, rotation, replacement or ordinary edits', async () => {
    const secret = 'synthetic-"value\\tail';
    const f = await fixture(secret);
    const create = sinon.stub();
    Object.assign(f.models, { createConnection: create });
    const save = (change: object, id?: string) => f.service.saveAdminConnection('brand',
      { ...f.fields, secretRef: undefined, ...change }, 'admin', id);
    for (const value of [secret, JSON.stringify(secret).slice(1, -1), JSON.stringify({ title: secret }).replace('synthetic', '\\u0073ynthetic')]) {
      const nonSecretHeaders = { 'X-Title': value };
      await assert.rejects(save({ nonSecretHeaders, apiKey: secret }), rejected('GENERATION_REQUEST_INVALID'));
      await assert.rejects(save({ nonSecretHeaders, apiKey: secret }, 'connection'), rejected('GENERATION_REQUEST_INVALID'));
      await assert.rejects(save({ nonSecretHeaders, apiKey: 'replacement' }, 'connection'), rejected('GENERATION_REQUEST_INVALID'));
      await assert.rejects(save({ name: value }, 'connection'), rejected('GENERATION_REQUEST_INVALID'));
    }
    sinon.assert.notCalled(create);
    sinon.assert.notCalled(f.models.claimConnection);
    sinon.assert.notCalled(f.models.saveConnection);
    sinon.assert.notCalled(f.keys.setGenerationProviderKey);
  });

  it('fails privately for unsafe saved rows and keeps missing-key status readable', async () => {
    const f = await fixture();
    Object.assign(f.connection, { nonSecretHeaders: { 'X-Title': 'synthetic-credential' } });
    await assert.rejects(f.service.adminOverview('brand'), (error: unknown) =>
      error instanceof GenerationError && error.code === 'GENERATION_REQUEST_INVALID' &&
      !error.message.includes('synthetic-credential') && !JSON.stringify(error).includes('synthetic-credential'));
    Object.assign(f.connection, { nonSecretHeaders: { 'X-Title': 'Portal' } });
    f.keys.getGenerationProviderKey.returns('');
    const overview = await f.service.adminOverview('brand');
    assert.equal(overview.connections[0].secretConfigured, false);
    assert.deepEqual(overview.connections[0].nonSecretHeaders, { 'X-Title': 'Portal' });
    sinon.assert.notCalled(f.models.saveConnection);
  });
});
