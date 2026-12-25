import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import { of } from 'rxjs';
import { portalGenerationWorker } from '../../src/application/portal/generationWorker';
import { generationDefaults } from '../../src/config/generationDefaults';
import { canonicalHash, GenerationError } from '../../src/model/generation';
import { definePersistenceGroup } from '../../src/persistence/groupRuntime';
import type { PersistenceOwner } from '../../src/persistence/owner';
import { cleanupPersistence, initializeOwnedPersistence, persistenceStatus } from '../../src/persistence/runtime';
import { GenerationCrypto } from '../../src/services/generation/Crypto';
import { OpenRouterGenerationProviderClient } from '../../src/services/generation/providers/OpenRouterGenerationProviderClient';

const owners: PersistenceOwner[] = [];
const result = { content: '{"answers":{}}', requestedModel: 'model', usage: { inputTokens: 3, cost: 0 } };
const payload = { brandId: 'brand', runId: 'run', attemptCount: 1 };

async function fixture(key = 'first', enabled = true, knowledge: object = {}) {
  const generation = generationDefaults();
  generation.enabled = enabled;
  generation.artifacts.encryptionKeyRef = 'env:ARTIFACT';
  generation.provider.timeoutMs = 3000;
  const owner = { config: { generation }, log: { warn: sinon.stub() } };
  owners.push(owner);
  const environment = { ARTIFACT: Buffer.alloc(32, key.length).toString('hex'), PROVIDER: key + '-credential' };
  const crypto = new GenerationCrypto(() => generation.artifacts, () => ({ resolve: async () => environment.ARTIFACT }));
  const frozenInput = {
    answers: [{ id: 'q', value: 'answer' }], baseTargetDigest: 'base',
    sourceEvidence: [{ id: 'answer:q', kind: 'source', questionId: 'q', content: 'answer', contentHash: 'digest' }],
  };
  const expiresAt = '2099-01-01T00:00:00.000Z';
  const row = {
    id: 'run', brandId: 'brand', initiatedByUserId: 'actor', initiatedByUsername: 'author', status: 'queued',
    phase: 'provider', attemptCount: 1, profileVersionId: 'version', bindingId: 'binding', modelDeploymentId: 'deployment',
    sourceRefs: [] as object[], targetDescriptor: { recordType: 'plan' }, knowledgeCollectionVersionIds: ['knowledge'],
    artifactExpiresAt: expiresAt, inputDigest: canonicalHash(frozenInput), errorCode: '', errorSummary: '', retryable: false,
  };
  const artifact = { id: 'artifact', brandId: 'brand', runId: 'run', expiresAt,
    ...await crypto.encrypt('brand', 'run', { frozenInput }) };
  const runs = {
    run: sinon.stub().callsFake(async () => ({ ...row })),
    transition: sinon.stub().callsFake(async (_scope, expected, next, changes, attempt) => {
      if (!expected.includes(row.status) || attempt !== row.attemptCount) return null;
      Object.assign(row, changes, { status: next });
      return { ...row };
    }),
    artifact: sinon.stub().callsFake(async () => ({ ...artifact })),
    replace: sinon.stub().callsFake(async (before, changes) => {
      if (artifact.ciphertext !== before.ciphertext) return false;
      Object.assign(artifact, changes);
      return true;
    }),
  };
  const binding = { brandId: 'brand', id: 'binding', enabled: true, profileId: 'profile', targetRecordType: 'plan',
    targetStartingWorkflowStage: 'draft', allowedRoles: ['Editor'], sourceRecordType: 'project',
    sourceRelationship: { sourceSlotId: 'project' }, sourceModes: ['edit'] };
  const definition = {
    systemInstructions: 'Draft', targetFields: [], sourceSlots: [{ id: 'project', recordType: 'project', required: false }],
    documentSources: {}, questions: [{ id: 'q', labelKey: 'question' }], modelDeploymentId: 'deployment',
    knowledgeCollectionVersionIds: ['knowledge'], contextLimits: { maxKnowledgeChunks: 1, totalBytes: 4096 },
  };
  const profiles = {
    profile: sinon.stub().resolves({ id: 'profile', enabled: true, brandId: 'brand', publishedVersionId: 'version' }),
    binding: async () => binding, version: sinon.stub().resolves({
    id: 'version', profileId: 'profile', brandId: 'brand', status: 'published', definition,
  }) };
  const connection = { id: 'connection', key: 'provider', brandId: 'brand', enabled: true, adapterId: 'openrouter',
    endpoint: 'https://openrouter.ai/api/v1', authStrategy: 'bearer', secretRef: 'env:PROVIDER', timeoutMs: 5000 };
  const models = { connection: async () => connection, deployment: sinon.stub().resolves({
    id: 'deployment', brandId: 'brand', status: 'published', modelId: 'model', connectionId: 'connection',
  }) };
  const account = { id: 'actor', username: 'author', loginDisabled: false, roles: [{ id: 'role', name: 'Editor', branding: { id: 'brand' } }] };
  const getKey = sinon.stub().returns(key + '-scoped');
  const records = { getMeta: async () => ({ metaMetadata: { brandId: 'brand', type: 'project' } }),
    hasViewAccess: sinon.stub().returns(true), hasEditAccess: sinon.stub().returns(false) };
  const start = { starting: true, config: { workflow: { stage: 'draft' }, authorization: { editRoles: ['Editor'] } } };
  const data = {
    users: { get: () => ({ getUserWithId: () => of(account), getEffectiveUser: () => of(account) }) },
    reference: {
      branding: { get: () => ({ getBrandById: () => ({ id: 'brand', name: key }) }) },
      types: { get: () => ({ get: () => of({ id: 'type' }) }) },
      workflows: { get: () => ({ getFirst: () => of(start) }) },
      translation: { get: () => ({ t: (name: string, _context: unknown, _language: string, brand: string) => brand + '-' + name }) },
      appConfigs: { get: () => ({ getGenerationProviderKey: getKey }) },
    },
    records: { get: () => records },
  };
  const jobs = portalGenerationWorker(owner, data as unknown as Parameters<typeof portalGenerationWorker>[1], environment);
  initializeOwnedPersistence(owner);
  for (const [name, repo] of Object.entries({ 'generation-run': runs, 'generation-profile': profiles, 'generation-model': models, knowledge })) {
    await definePersistenceGroup<object, PersistenceOwner>(name, async () => repo).initializeOwned(owner);
  }
  const deliver = jobs['generationworkerservice.executeQueuedRun'];
  return { owner, generation, row, runs, artifact, crypto, connection, account, getKey, records, start, definition, deliver, profiles, models, environment, frozenInput,
    execute: () => deliver({ attrs: { data: payload } }) };
}

describe('native generation delivery', () => {
  afterEach(async () => {
    sinon.restore();
    for (const owner of owners.splice(0)) await cleanupPersistence(owner);
  });

  it('uses owner credentials and translated evidence without persisting the credential', async () => {
    const invoke = sinon.stub(OpenRouterGenerationProviderClient.prototype, 'invoke').resolves(result);
    const first = await fixture(), second = await fixture('second');
    second.connection.secretRef = 'appconfig:brand:provider';
    await first.execute();
    await second.deliver({ data: payload });
    assert.equal(first.row.status, 'completed');
    assert.equal(second.row.status, 'completed');
    assert.equal(invoke.firstCall.args[0].connection.secret, 'first-credential');
    assert.equal(invoke.secondCall.args[0].connection.secret, 'second-scoped');
    assert.deepEqual(second.getKey.firstCall.args, ['brand', 'provider']);
    assert.equal(first.getKey.callCount, 0);
    assert.equal(invoke.firstCall.args[0].connection.timeoutMs, 3000);
    assert.match(JSON.stringify(invoke.firstCall.args[0].messages), /first-question/);
    assert.match(JSON.stringify(invoke.firstCall.args[0].messages), /E0*1/);
    const saved = await first.crypto.decrypt<{ providerRequest: object }>('brand', 'run', first.artifact);
    assert(!JSON.stringify(saved).includes('first-credential'));
    assert(!Object.hasOwn(Reflect.get(saved.providerRequest, 'connection'), 'secret'));
    assert.deepEqual(Reflect.get(first.row, 'usage'), result.usage);
    assert.equal(first.runs.replace.callCount, 1);
  });

  it('settles disabled deliveries and refuses cross-brand grants, changed access and unsafe destinations', async () => {
    const invoke = sinon.stub(OpenRouterGenerationProviderClient.prototype, 'invoke').resolves(result);
    const disabled = await fixture('disabled', false);
    await disabled.execute();
    assert.equal(disabled.row.errorCode, 'GENERATION_NOT_CONFIGURED');
    assert.equal(disabled.row.retryable, true);
    for (const reason of ['brand', 'account', 'edit', 'stage', 'source', 'secret', 'host', 'adapter', 'digest']) {
      const f = await fixture();
      if (reason === 'brand') f.account.roles[0].branding.id = 'other';
      if (reason === 'account') f.account.loginDisabled = true;
      if (reason === 'edit') f.row.sourceRefs.push({ slotId: 'project', recordType: 'project', oid: 'oid' });
      if (reason === 'stage') f.start.config.workflow.stage = 'other';
      if (reason === 'source') f.definition.sourceSlots[0].required = true;
      if (reason === 'secret') f.connection.secretRef = 'appconfig:other:provider';
      if (reason === 'host') f.connection.endpoint = 'https://other.invalid';
      if (reason === 'adapter') f.generation.adapters = [];
      if (reason === 'digest') f.row.inputDigest = 'changed';
      await f.execute();
      assert.equal(f.row.status, 'failed', reason);
      assert.equal(f.getKey.callCount, 0);
      if (reason === 'edit') assert.equal(f.records.hasEditAccess.callCount, 1);
    }
    assert.equal(invoke.callCount, 0);
  });

  it('ignores stale deliveries and lost claims while surfacing private infrastructure failures safely', async () => {
    const f = await fixture();
    await f.deliver({ data: { ...payload, attemptCount: 0 } });
    assert.equal(f.runs.transition.callCount, 0);
    f.runs.transition.onFirstCall().callsFake(async () => { f.row.status = 'running'; return null; });
    await f.execute();
    await f.execute();
    assert.equal(f.row.status, 'running');
    assert.equal(f.runs.transition.callCount, 1);
    f.runs.run.rejects(new Error('private-driver'));
    await assert.rejects(f.execute(), (error: Error) => error.message === 'Generation delivery failed' && !error.cause);
    assert.equal(f.owner.log.warn.callCount, 0);
  });

  it('fences cancellation, newer attempts and artifact changes while the provider is pending', async () => {
    const invoke = sinon.stub(OpenRouterGenerationProviderClient.prototype, 'invoke');
    for (const change of ['cancel', 'attempt', 'artifact']) {
      const f = await fixture();
      invoke.callsFake(async () => {
        if (change === 'cancel') f.row.status = 'cancelRequested';
        if (change === 'attempt') f.row.attemptCount++;
        if (change === 'artifact') f.artifact.ciphertext = 'changed';
        return result;
      });
      await f.execute();
      assert.equal(f.row.status, change === 'cancel' ? 'cancelled' : change === 'attempt' ? 'running' : 'failed');
      assert.equal(f.runs.replace.callCount, 0);
    }
  });

  it('retains only safe codes and retry flags for provider errors', async () => {
    sinon.stub(OpenRouterGenerationProviderClient.prototype, 'invoke').rejects(
      new GenerationError('GENERATION_PROVIDER_TIMEOUT', 'private-provider', true));
    const f = await fixture();
    await f.execute();
    assert.equal(f.row.errorSummary, 'GENERATION_PROVIDER_TIMEOUT');
    assert.equal(f.row.retryable, true);
    assert.equal(f.owner.log.warn.callCount, 0);
  });

  it('holds admission until provider completion and encrypted replacement during drain', async () => {
    const f = await fixture();
    const release = Promise.withResolvers<void>(), started = Promise.withResolvers<void>();
    sinon.stub(OpenRouterGenerationProviderClient.prototype, 'invoke').callsFake(async () => {
      started.resolve();
      await release.promise;
      return result;
    });
    const pending = f.execute();
    await started.promise;
    const closing = cleanupPersistence(f.owner);
    assert(persistenceStatus(f.owner).operations > 0);
    await assert.rejects(f.execute(), /Generation delivery failed/);
    release.resolve();
    await pending;
    await closing;
    assert.equal(f.row.status, 'completed');
    assert.equal(persistenceStatus(f.owner).operations, 0);
  });
});

import { nothingLogger } from '@researchdatabox/sails-ng-common';
import * as runRuntime from '../../src/persistence/generation-run/runtime';
import * as profileRuntime from '../../src/persistence/generation-profile/runtime';
import { Services as Comparison } from '../../src/services/GenerationWorkerService';
import { GenerationSchema } from '../../src/services/generation/Schema';

describe('generation publication, credential and settlement boundaries', () => {
  afterEach(async () => {
    sinon.restore();
    for (const owner of owners.splice(0)) await cleanupPersistence(owner);
  });

  it('uses the pinned publication and scoped source and knowledge after a newer publication', async () => {
    const published = sinon.stub().resolves([{ id: 'knowledge' }]);
    const f = await fixture('source', true, {
      published,
      documents: async () => [{ id: 'doc', collectionVersionId: 'knowledge', title: 'Policy', authority: 'binding', ordinal: 0 }],
      chunks: async () => [{ documentId: 'doc', collectionVersionId: 'knowledge', chunkKey: 'clause', ordinal: 0,
        content: 'Approved guidance', tags: ['policy'], contentHash: canonicalHash('Approved guidance') }],
    });
    f.generation.adapters = ['fake'];
    Object.assign(f.connection, { adapterId: 'fake', endpoint: '', authStrategy: 'none', secretRef: '' });
    f.records.hasEditAccess.returns(true);
    f.row.sourceRefs.push({ slotId: 'project', recordType: 'project', oid: 'source-id' });
    const frozenInput = { ...f.frozenInput, sourceEvidence: [{ id: 'source:project', kind: 'source',
      content: 'Project title', label: 'Title', contentHash: canonicalHash('Project title') }] };
    f.row.inputDigest = canonicalHash(frozenInput);
    Object.assign(f.artifact, await f.crypto.encrypt('brand', 'run', { frozenInput }));
    Object.assign(f.definition, { systemInstructions: 'Original publication', targetFields: [{
      id: 'summary', metadataPointer: '/summary', output: { kind: 'string' }, grounding: 'guidanceRequired', knowledgeTags: ['policy'],
    }] });
    const parent = await f.profiles.profile();
    f.profiles.profile.resolves({ ...parent, publishedVersionId: 'later' });
    const version = f.profiles.version;
    await f.execute();
    assert.equal(f.row.status, 'completed');
    assert.deepEqual(version.args, [['brand', 'version']]);
    assert.deepEqual(published.args, [['brand', ['knowledge']]]);
    assert.equal(f.records.hasViewAccess.callCount, 1);
    assert.equal(f.records.hasEditAccess.callCount, 1);
    const output = await f.crypto.decrypt<{
      providerRequest: { messages: { content: string }[]; deployment: { modelId: string } };
      candidate: { items: { value: string; evidence: { id: string }[] }[] };
    }>('brand', 'run', f.artifact);
    assert.equal(output.providerRequest.messages[1].content, 'Original publication');
    assert.equal(output.providerRequest.deployment.modelId, 'model');
    assert.match(output.providerRequest.messages.at(-1)!.content, /Project title/);
    assert.equal(output.candidate.items[0].value, 'Approved guidance');
    assert.equal(output.candidate.items[0].evidence[0].id, 'knowledge:knowledge:clause');
  });

  it('fails closed on disabled, retired or mismatched pinned rows', async () => {
    const invoke = sinon.stub(OpenRouterGenerationProviderClient.prototype, 'invoke').resolves(result);
    for (const kind of ['disabled', 'brand', 'parent', 'retired', 'version', 'profile', 'deployment', 'knowledge', 'binding']) {
      const f = await fixture();
      const parent = await f.profiles.profile(), version = await f.profiles.version();
      const model = await f.models.deployment(), binding = await f.profiles.binding();
      if (kind === 'disabled') parent.enabled = false;
      if (kind === 'brand') parent.brandId = 'other';
      if (kind === 'parent') parent.id = 'other';
      if (kind === 'retired') version.status = 'retired';
      if (kind === 'version') version.id = 'other';
      if (kind === 'profile') version.profileId = 'other';
      if (kind === 'deployment') model.id = 'other';
      if (kind === 'knowledge') version.definition.knowledgeCollectionVersionIds = ['other'];
      if (kind === 'binding') binding.id = 'other';
      f.profiles.profile.resolves(parent);
      f.profiles.version.resolves(version);
      f.models.deployment.resolves(model);
      await f.execute();
      assert.equal(f.row.status, 'failed', kind);
      assert.equal(f.runs.replace.callCount, 0);
    }
    assert.equal(invoke.callCount, 0);
  });

  it('blocks quoted and escaped credentials in prompt frames, metadata keys and values, results and candidates', async () => {
    const invoke = sinon.stub(OpenRouterGenerationProviderClient.prototype, 'invoke');
    const validate = sinon.stub(GenerationSchema.prototype, 'validateCandidate').callThrough();
    for (const kind of ['prompt', 'model', 'provider', 'key', 'value', 'content', 'candidate']) {
      const f = await fixture();
      const secret = f.environment.PROVIDER = ['synthetic', String.fromCharCode(34, 92), 'marker'].join('');
      const before = f.artifact.ciphertext;
      if (kind === 'prompt') Object.assign(f.definition.questions[0], { label: secret });
      const response = { ...result };
      if (kind === 'model') Object.assign(response, { actualModel: secret });
      if (kind === 'provider') Object.assign(response, { actualProvider: secret });
      if (kind === 'key') Object.assign(response, { routerMetadata: { [secret]: 1 } });
      if (kind === 'value') Object.assign(response, { routerMetadata: { id: secret } });
      if (kind === 'content') response.content = JSON.stringify({ answers: { nested: { value: secret } } })
        .replace('synthetic', '\\u0073ynthetic');
      if (kind === 'candidate') validate.returns({ runId: 'run', baseTargetDigest: 'base', candidateDigest: secret, items: [] });
      invoke.resetHistory();
      invoke.resolves(response);
      await f.execute();
      assert.equal(invoke.callCount, kind === 'prompt' ? 0 : 1);
      assert.equal(f.row.status, 'failed');
      assert.equal(f.row.errorSummary, kind === 'prompt' ? 'GENERATION_REQUEST_INVALID' : 'GENERATION_OUTPUT_PARSE_FAILED');
      assert(!JSON.stringify(f.row).includes(JSON.stringify(secret).slice(1, -1)));
      assert.equal(f.artifact.ciphertext, before);
      assert.equal(f.runs.replace.callCount, 0);
      assert.equal(f.owner.log.warn.callCount, 0);
    }
  });

  it('checks ownership and expiry after each suspended artifact read', async () => {
    const invoke = sinon.stub(OpenRouterGenerationProviderClient.prototype, 'invoke').resolves(result);
    for (const boundary of ['invoke', 'replace']) {
      for (const change of ['cancel', 'attempt', 'expiry']) {
        const f = await fixture();
        const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
        f.runs.artifact.onCall(boundary === 'invoke' ? 1 : 2).callsFake(async () => {
          entered.resolve();
          await release.promise;
          return { ...f.artifact };
        });
        invoke.resetHistory();
        const pending = f.execute();
        await entered.promise;
        if (change === 'cancel') f.row.status = 'cancelRequested';
        if (change === 'attempt') f.row.attemptCount++;
        if (change === 'expiry') f.row.artifactExpiresAt = new Date(0).toISOString();
        const writes = f.runs.transition.callCount;
        release.resolve();
        await pending;
        assert.equal(invoke.callCount, boundary === 'invoke' ? 0 : 1);
        assert.equal(f.runs.replace.callCount, 0);
        if (change === 'cancel') assert.equal(f.row.status, 'cancelled');
        if (change === 'attempt') assert.equal(f.runs.transition.callCount, writes);
        if (change === 'expiry') assert.equal(f.row.errorCode, 'GENERATION_ARTIFACT_EXPIRED');
      }
    }
  });

  it('reconciles an applied validation write only for the claimed attempt and legal active state', async () => {
    sinon.stub(OpenRouterGenerationProviderClient.prototype, 'invoke').resolves(result);
    for (const outcome of ['validating', 'newer', 'completed', 'cancelRequested']) {
      const f = await fixture();
      f.runs.transition.onCall(1).callsFake(async () => {
        f.row.status = outcome === 'newer' ? 'validating' : outcome;
        if (outcome === 'newer') f.row.attemptCount++;
        throw new Error('private-ack');
      });
      await f.execute();
      assert.equal(f.runs.replace.callCount, 0);
      if (outcome === 'validating') {
        assert.equal(f.row.status, 'failed');
        assert.equal(f.row.phase, 'validation');
        assert.equal(f.row.errorSummary, 'GENERATION_PROVIDER_UNAVAILABLE');
      } else if (outcome === 'cancelRequested') assert.equal(f.row.status, 'cancelled');
      else assert.equal(f.runs.transition.callCount, 2);
    }
  });

  it('rejects uncertain claims and failed recovery privately through both delivery adapters', async () => {
    const prior = Object.getOwnPropertyDescriptor(globalThis, 'sails');
    try {
      for (const host of ['native', 'comparison']) {
        for (const failure of ['claim', 'read', 'write']) {
          const f = await fixture();
          const driver = new Error('private-driver');
          if (failure === 'claim') f.runs.transition.onFirstCall().callsFake(async () => {
            f.row.status = 'running';
            throw driver;
          });
          if (failure === 'read') f.runs.run.onCall(1).rejects(driver);
          if (failure === 'write') f.runs.transition.onCall(1).rejects(driver);
          const profiles = profileRuntime.getGenerationProfileRepository(f.owner);
          sinon.stub(profiles, 'version').rejects(driver);
          let execute = f.execute;
          if (host === 'comparison') {
            Object.defineProperty(globalThis, 'sails', { configurable: true, value: { config: { generation: f.generation } } });
            const runs = runRuntime.getGenerationRunRepository(f.owner);
            sinon.stub(runRuntime, 'getGenerationRunRepository').returns(runs);
            sinon.stub(profileRuntime, 'getGenerationProfileRepository').returns(profiles);
            execute = () => new Comparison.GenerationWorkerService(nothingLogger).executeQueuedRun({ data: payload });
          }
          await assert.rejects(execute(), (error: Error) =>
            error.message === 'Generation delivery failed' && !error.cause && !error.stack?.includes('private-driver'));
          assert.equal(f.row.status, 'running');
          assert.equal(f.runs.transition.callCount, failure === 'write' ? 2 : 1);
          assert.equal(f.owner.log.warn.callCount, 0);
          sinon.restore();
        }
      }
    } finally {
      if (prior) Object.defineProperty(globalThis, 'sails', prior);
      else Reflect.deleteProperty(globalThis, 'sails');
    }
  });
});
