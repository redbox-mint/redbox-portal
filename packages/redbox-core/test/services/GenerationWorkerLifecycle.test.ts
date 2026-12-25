import { repositoryFixtures, scopeRepositoryFixtures } from '../helpers/repositoryFixtures';
import { installActorRepositoryMock } from '../helpers/identityMock';
import { canonicalHash } from '../../src/model/generation';
import { generationOwner, installRunFixture } from './generation-run-fixture';
import { installProfileFixture } from './generation-profile-fixture';
import { installModelFixture } from './generation-model-fixture';
import { Services as SchemaServices } from '../../src/services/GenerationSchemaService';
import { Services as PromptServices } from '../../src/services/GenerationPromptService';
import { expect } from 'chai';
import * as sinon from 'sinon';
import { Services as WorkerServices } from '../../src/services/GenerationWorkerService';
import { Services as CryptoServices } from '../../src/services/GenerationCryptoService';
import { Services as PersistenceServices } from '../../src/services/GenerationPersistenceService';

// Exercise the real worker, transition graph and artifact crypto against scoped in-memory rows.
describe('Generation worker lifecycle', () => {
  scopeRepositoryFixtures('GenerationBinding', 'GenerationModelConnection', 'GenerationModelDeployment', 'GenerationProfileVersion', 'GenerationRun', 'GenerationRunArtifact');
  let owner: ReturnType<typeof generationOwner>;
  let run: Record<string, any>;
  let artifact: Record<string, any>;
  let crypto: CryptoServices.GenerationCryptoService;
  let invoke: sinon.SinonStub;
  let artifactUpdate: sinon.SinonSpy;
  let loseClaim: boolean;
  const credential = 'provider-credential-must-not-be-retained';

  function matches(row: Record<string, any>, criteria: Record<string, any>): boolean {
    return Object.entries(criteria).every(([key, value]) =>
      value && typeof value === 'object' && Array.isArray(value.in)
        ? value.in.includes(row[key]) : row[key] === value);
  }

  async function pinInput() {
    const payload = await crypto.decrypt<{ frozenInput: unknown }>(run.brandId, run.id, {
      payloadVersion: 1, iv: artifact.iv, authTag: artifact.authTag, ciphertext: artifact.ciphertext, encryptionKeyId: artifact.encryptionKeyId,
    });
    run.inputDigest = canonicalHash(payload.frozenInput);
  }

  beforeEach(async () => {
    owner = generationOwner();
    installRunFixture(owner);
    installProfileFixture(owner);
    installModelFixture(owner);
    loseClaim = false;
    run = { id: 'run-1', brandId: 'brand-1', bindingId: 'binding-1', profileVersionId: 'profile-1',
      modelDeploymentId: 'deployment-1', initiatedByUserId: 'user-1', sourceRefs: [],
      targetDescriptor: { recordType: 'plan' }, knowledgeCollectionVersionIds: [],
      status: 'queued', phase: 'provider', attemptCount: 1, artifactExpiresAt: '2099-01-01T00:00:00.000Z' };
    owner.config.generation.enabled = true;
    owner.config.generation.artifacts.encryptionKeyRef = 'env:ARTIFACT_KEY';
    owner.config.workflow.plan = { draft: { starting: true, config: {
      form: 'plan', workflow: { stage: 'draft', stageLabel: 'Draft' },
      authorization: { editRoles: ['Editor'], viewRoles: ['Editor'] },
    } } };
    Reflect.set(repositoryFixtures, 'GenerationRun', {
      findOne: async (criteria: Record<string, any>) => matches(run, criteria) ? { ...run } : null,
      updateOne: (criteria: Record<string, any>) => ({ set: async (changes: Record<string, any>) => {
        if (loseClaim && criteria.status === 'queued') { run.status = 'running'; return null; }
        if (!matches(run, criteria)) return null;
        Object.assign(run, changes); return { ...run };
      } }),
    });
    artifactUpdate = sinon.spy((criteria: Record<string, any>) => ({ set: async (changes: Record<string, any>) => {
      if (!matches(artifact, criteria)) return null;
      Object.assign(artifact, changes); return { ...artifact };
    } }));
    Reflect.set(repositoryFixtures, 'GenerationRunArtifact', {
      findOne: async () => ({ ...artifact }), updateOne: artifactUpdate,
    });
    installActorRepositoryMock({ findOne: () => ({ populate: async () => ({ id: 'user-1', roles: [{ name: 'Editor' }] }) }) });
    Reflect.set(repositoryFixtures, 'GenerationBinding', { findOne: async () => ({ enabled: true,
      targetRecordType: 'plan', targetStartingWorkflowStage: 'draft', allowedRoles: ['Editor'] }) });
    Reflect.set(repositoryFixtures, 'GenerationProfileVersion', { findOne: async () => ({ definition: {
      targetFields: [], sourceSlots: [], documentSources: {}, contextLimits: { maxKnowledgeChunks: 2, totalBytes: 4096 },
    } }) });
    Reflect.set(repositoryFixtures, 'GenerationModelDeployment', { findOne: async () => ({ connectionId: 'connection-1', modelId: 'model-1' }) });
    Reflect.set(repositoryFixtures, 'GenerationModelConnection', { findOne: async () => ({
      adapterId: 'test', endpoint: 'https://provider.example', secretRef: 'env:PROVIDER', timeoutMs: 1000,
    }) });
    owner.services.generationsecretresolverservice = { resolve: async (ref: string) =>
      ref === 'env:ARTIFACT_KEY' ? Buffer.alloc(32, 9).toString('hex') : credential };
    crypto = new CryptoServices.GenerationCryptoService(owner);
    owner.services.generationcryptoservice = crypto;
    owner.services.generationpersistenceservice = new PersistenceServices.GenerationPersistenceService(owner);
    owner.services.generationknowledgeservice = { retrieve: async () => [] };
    owner.services.generationschemaservice = { buildProviderSchema: () => ({ type: 'object' }),
      validateCandidate: () => ({ runId: 'run-1', candidateDigest: 'digest', baseTargetDigest: 'base', items: [] }) };
    owner.services.generationpromptservice = { build: (input: Record<string, any>) => ({
      correlationId: input.correlationId, connection: input.connection, deployment: input.deployment,
      responseSchema: input.responseSchema, messages: [{ role: 'system', content: 'Use approved evidence.' }],
    }) };
    invoke = sinon.stub().resolves({ content: '{}' });
    owner.services.generationproviderregistryservice = { get: () => ({ invoke,
      getCapabilities: async () => ({ structuredOutput: true, nonStreaming: true, textInput: true }) }) };
    artifact = { id: 'artifact-1', brandId: 'brand-1', runId: 'run-1',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      ...await crypto.encrypt('brand-1', 'run-1', { frozenInput: { sourceEvidence: [], baseTargetDigest: 'base' } }) };
    await pinInput();
  });

  afterEach(() => {
    sinon.restore();
  });

  async function execute(): Promise<void> {
    await new WorkerServices.GenerationWorkerService(owner).executeQueuedRun({ data: { brandId: 'brand-1', runId: 'run-1' } });
  }

  it('fails a queued delivery safely when the selected application is disabled', async () => {
    owner.config.generation.enabled = false;
    const decrypt = sinon.spy(crypto, 'decrypt');
    await execute();
    expect(run).to.deep.include({ status: 'failed', phase: 'provider', attemptCount: 1,
      errorCode: 'GENERATION_NOT_CONFIGURED', errorSummary: 'GENERATION_NOT_CONFIGURED', retryable: true });
    expect(decrypt.called).to.equal(false);
    expect(invoke.called).to.equal(false);
    expect(artifactUpdate.called).to.equal(false);
  });

  it('still settles cancellation while disabled and ignores an older delivery', async () => {
    owner.config.generation.enabled = false;
    run.status = 'cancelRequested';
    run.attemptCount = 2;
    const worker = new WorkerServices.GenerationWorkerService(owner);
    await worker.executeQueuedRun({ attrs: { data: { brandId: run.brandId, runId: run.id, attemptCount: 1 } } });
    expect(run.status).to.equal('cancelRequested');
    await worker.executeQueuedRun({ attrs: { data: { brandId: run.brandId, runId: run.id, attemptCount: 2 } } });
    expect(run.status).to.equal('cancelled');
    expect(invoke.called).to.equal(false);
    expect(artifactUpdate.called).to.equal(false);
  });

  it('leaves another brand’s queued run untouched', async () => {
    await new WorkerServices.GenerationWorkerService(owner).executeQueuedRun({
      data: { brandId: 'brand-2', runId: run.id, attemptCount: 1 },
    });
    expect(run.status).to.equal('queued');
    expect(invoke.called).to.equal(false);
    expect(artifactUpdate.called).to.equal(false);
  });

  it('records only safe failure metadata when a provider rejects', async () => {
    invoke.rejects(new Error(credential));
    await execute();
    expect(invoke.calledOnce).to.equal(true);
    expect(run.status).to.equal('failed');
    expect(run.errorSummary).to.equal(run.errorCode);
    expect(JSON.stringify(run)).not.to.include(credential);
    expect(artifactUpdate.called).to.equal(false);
  });

  it('sends the run brand question, help and selected choice meanings through the real prompt builder', async () => {
    const brand = owner.brand;
    owner.brand = id => Object.assign(brand(id), { name: id === run.brandId ? 'research-brand' : 'default' });
    owner.translate = (key, name = 'default') => name + ':' + key;
    Reflect.set(repositoryFixtures, 'GenerationProfileVersion', { findOne: async () => ({ definition: {
      systemInstructions: 'Draft from reviewed facts', targetFields: [], sourceSlots: [], documentSources: {}, contextLimits: { maxKnowledgeChunks: 2, totalBytes: 4096 },
      questions: [{ id: 'methods', labelKey: 'question-key', helpTextKey: 'help-key', type: 'multiEnum', options: [{ value: 'one', labelKey: 'option-key' }, { value: 'two', label: 'Interviews' }] }],
    } }) });
    owner.services.generationpromptservice = new PromptServices.GenerationPromptService(owner);
    Object.assign(artifact, await crypto.encrypt(run.brandId, run.id, { frozenInput: {
      sourceEvidence: [{ id: 'answer:methods', questionId: 'methods', kind: 'source', content: ['one', 'two'], contentHash: 'hash' }],
      answers: [{ id: 'methods', value: ['one', 'two'] }], baseTargetDigest: 'base',
    } }));
    await pinInput();
    await execute();
    expect(run.status, JSON.stringify(run)).to.equal('completed'); expect(invoke.calledOnce).to.equal(true);
    const messages: Array<{ role: string; content: string }> = invoke.firstCall.args[0].messages;
    const lastMessage = messages.at(-1);
    if (!lastMessage) throw new Error('Missing reviewed answers');
    const answer = JSON.parse(lastMessage.content.split('\n')[1]).reviewedAnswers[0];
    expect(answer).to.deep.include({ label: 'research-brand:question-key', helpText: 'research-brand:help-key', value: ['one', 'two'] });
    expect(answer.selectedOptions).to.deep.equal([{ value: 'one', label: 'research-brand:option-key' }, { value: 'two', label: 'Interviews' }]);
    expect(answer.evidenceId).to.match(/^E/);
    expect(messages.filter(m => m.role === 'system').every(m => !/research-brand:|Interviews/.test(m.content))).to.equal(true);
  });

  it('sends target choice meanings through the real worker prompt without widening its schema', async () => {
    const options = [{ value: '1', label: 'Approved' }, { value: '2', label: 'Not required' }];
    const definition = { systemInstructions: 'Use source facts', questions: [], targetFields: [{ id: 'ethics', label: 'Ethics approval', output: { kind: 'enum', values: ['1', '2'] }, options, grounding: 'sourceRequired' }], sourceSlots: [], documentSources: {}, contextLimits: { maxKnowledgeChunks: 2, totalBytes: 4096 } };
    Reflect.set(repositoryFixtures, 'GenerationProfileVersion', { findOne: async () => ({ definition }) });
    owner.services.generationpromptservice = new PromptServices.GenerationPromptService(owner);
    const build = new SchemaServices.GenerationSchemaService(owner);
    Object.assign(owner.services.generationschemaservice, { buildProviderSchema: build.buildProviderSchema.bind(build) });
    Object.assign(artifact, await crypto.encrypt(run.brandId, run.id, { frozenInput: { sourceEvidence: [], answers: [], baseTargetDigest: 'base' } }));
    await pinInput();
    await execute();
    expect(run.status, JSON.stringify(run)).to.equal('completed'); expect(invoke.calledOnce).to.equal(true);
    const request = invoke.firstCall.args[0];
    const messages: Array<{ content: string }> = request.messages;
    const fields = messages.find(m => m.content.startsWith('OUTPUT FIELD CATALOGUE'));
    if (!fields) throw new Error('Missing output field catalogue');
    const catalogue = JSON.parse(fields.content.split('\n')[1]);
    expect(catalogue[0].options).to.deep.equal(options);
    expect(request.responseSchema.properties.answers.properties.ethics.properties.value.enum).to.deep.equal(['1', '2']);
    expect(JSON.stringify(request.responseSchema)).not.to.include('Approved');
  });

  it('uses the resolved provider credential for invocation without retaining it in encrypted artifacts', async () => {
    await execute();
    expect(run.status).to.equal('completed');
    expect(invoke.calledOnce).to.equal(true);
    expect(invoke.firstCall.args[0].connection.secret).to.equal(credential);
    const stored = await crypto.decrypt<Record<string, any>>('brand-1', 'run-1', artifact as any);
    expect(JSON.stringify(stored)).not.to.include(credential);
    expect(stored.providerRequest.connection).not.to.have.property('secret');
    expect(stored.providerRequest.messages).to.have.length(1);
    expect(stored.candidate.candidateDigest).to.equal('digest');
  });

  it('acknowledges cancellation requested before queue delivery without invoking the provider', async () => {
    run.status = 'cancelRequested';
    await execute();
    expect(run.status).to.equal('cancelled');
    expect(invoke.called).to.equal(false);
    expect(artifactUpdate.called).to.equal(false);
  });

  it('does not fail the winning worker when another delivery loses the atomic claim', async () => {
    loseClaim = true;
    await execute();
    expect(run.status).to.equal('running');
    expect(invoke.called).to.equal(false);
  });

  it('ignores late provider completion after recovery starts a newer attempt', async () => {
    invoke.callsFake(async () => { run.attemptCount = 2; run.status = 'running'; return { content: '{}' }; });
    await execute();
    expect(run.status).to.equal('running');
    expect(run.attemptCount).to.equal(2);
    expect(artifactUpdate.called).to.equal(false);
  });

  it('cannot overwrite a newer attempt artifact while encrypting the old result', async () => {
    const encrypt = crypto.encrypt.bind(crypto);
    sinon.stub(crypto, 'encrypt').callsFake(async (brandId, runId, payload: any) => {
      const envelope = await encrypt(brandId, runId, payload);
      if (payload.providerRequest) {
        run.attemptCount = 2; run.status = 'queued'; artifact.ciphertext = 'new-attempt-frozen-input';
      }
      return envelope;
    });
    await execute();
    expect(run.status).to.equal('queued');
    expect(run.attemptCount).to.equal(2);
    expect(artifact.ciphertext).to.equal('new-attempt-frozen-input');
  });

  it('ignores a stale job delivered after a new attempt was queued', async () => {
    run.attemptCount = 2;
    await new WorkerServices.GenerationWorkerService(owner).executeQueuedRun({
      data: { brandId: run.brandId, runId: run.id, attemptCount: 1 },
    });
    expect(run.status).to.equal('queued');
    expect(invoke.called).to.equal(false);
  });
});
