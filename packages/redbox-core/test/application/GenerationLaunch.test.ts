import assert from 'node:assert/strict';
import { of } from 'rxjs';
import * as sinon from 'sinon';
import { portalGenerationLaunch } from '../../src/application/portal/generationLaunch';
import { generationDefaults } from '../../src/config/generationDefaults';
import type { GenerationRunAttributes, GenerationRunArtifactAttributes } from '../../src/model/generation/GenerationRuns';
import { definePersistenceGroup } from '../../src/persistence/groupRuntime';
import type { PersistenceOwner } from '../../src/persistence/owner';
import { cleanupPersistence, initializeOwnedPersistence } from '../../src/persistence/runtime';
import { GenerationCrypto } from '../../src/services/generation/Crypto';

const owners: PersistenceOwner[] = [];
async function fixture(enabled = true, startParser?: Parameters<typeof portalGenerationLaunch>[4]) {
  const generation = generationDefaults();
  generation.enabled = enabled;
  generation.artifacts.encryptionKeyRef = 'env:ARTIFACT';
  const environment = { ARTIFACT: Buffer.alloc(32, 7).toString('hex') };
  const owner = { config: { generation, reusableFormDefinitions: {} }, log: { warn: sinon.stub() } };
  owners.push(owner);
  const account = { id: 'user', username: 'author', loginDisabled: false, roles: [{ id: 'role', name: 'Researcher', branding: 'brand' }] };
  const context = { brand: { id: 'brand', name: 'default' }, portal: 'portal',
    actor: { id: account.id, username: account.username, roles: [{ id: 'role', name: 'Researcher', brandId: 'brand' }] } };
  const actor = { brandId: 'brand', branding: 'default', portal: 'portal', userId: 'user', username: 'author', roles: ['Researcher'] };
  const binding = { id: 'binding', key: 'create', enabled: true, brandId: 'brand', profileId: 'profile', sourceRecordType: 'project',
    sourceWorkflowStages: ['review'], sourceModes: ['view'], targetMode: 'create', targetRecordType: 'plan', targetFormName: 'plan & draft',
    targetStartingWorkflowStage: 'draft', allowedRoles: ['Researcher'], action: { order: 20 },
    sourceRelationship: { sourceSlotId: 'slot', metadataPointer: '/project/oid' },
    sourceValueMappings: [{ sourceMetadataPointer: '/summary', targetMetadataPointer: '/copy' }] };
  const definition = {
    purpose: 'Draft', systemInstructions: 'Draft', modelDeploymentId: 'model', knowledgeCollectionVersionIds: ['knowledge'],
    sourceSlots: [{ id: 'slot', recordType: 'project', required: false, allowedPaths: ['/summary'], maxBytes: 64 }],
    questions: [{ id: 'q', label: 'Question', type: 'text', sourceDefaultExpression: '/summary' }],
    targetFields: [{ id: 'answer', metadataPointer: '/answer', operation: 'fill', grounding: 'sourceRequired',
      expectedComponentClasses: ['TextAreaComponent'], output: { kind: 'string' } }],
    contextLimits: { totalBytes: 1024, maxChunkBytes: 512, maxKnowledgeChunks: 1 },
    documentSources: { formats: ['txt'], maxFileBytes: 100, maxFiles: 1, maxTextBytes: 100 },
  };
  const parent = { id: 'profile', brandId: 'brand', enabled: true, publishedVersionId: 'v1' };
  const profiles = { profile: async () => parent, enabledBinding: sinon.stub().resolves(binding), binding: async () => binding,
    bindings: sinon.stub().resolves([binding]), version: sinon.stub().resolves({
      id: 'v1', profileId: 'profile', brandId: 'brand', status: 'published', definition,
    }) };
  const step = { name: 'draft', starting: true, config: { form: binding.targetFormName, workflow: { stage: 'draft' },
    authorization: { editRoles: ['Researcher'] } } };
  const form = { name: binding.targetFormName, branding: 'brand', configuration: { type: 'plan',
    componentDefinitions: ['answer', 'copy', 'project'].map(name => ({ name, model: { class: 'TextAreaModel' },
      component: { class: name === 'project' ? 'RecordSelectorComponent' : 'TextAreaComponent' } })) } };
  const record = { redboxOid: 'oid', metaMetadata: { type: 'project', brandId: 'brand' }, workflow: { stage: 'review' },
    metadata: { summary: 'approved', private: 'hidden' } };
  const records = { getMeta: sinon.stub().resolves(record), hasViewAccess: sinon.stub().returns(true),
    hasEditAccess: sinon.stub().returns(true), hasCreateAccess: sinon.stub().resolves(true) };
  const users = { getUserWithId: sinon.stub().returns(of(account)), getEffectiveUser: sinon.stub().returns(of(account)) };
  const now = sinon.stub().resolves({ attrs: { _id: 'job' } }); const data = { queue: { get: () => ({ now }) }, users: { get: () => users }, records: { get: () => records }, reference: {
    roles: { get: () => ({ getRole: () => ({ id: 'role', name: 'Researcher', branding: 'brand' }) }) },
    branding: { get: () => ({ getBrandById: () => context.brand }) }, types: { get: () => ({ get: () => of({ id: 'type' }) }) },
    workflows: { get: () => ({ getFirst: () => of(step) }) }, forms: { get: () => ({
      getFormByStartingWorkflowStep: () => of(form), buildClientFormConfig: async (frame: unknown) => frame,
    }) },
  } };
  const run = {} as GenerationRunAttributes;
  const artifact = {} as GenerationRunArtifactAttributes;
  const runs = { draft: sinon.stub().callsFake(async input => Object.assign(run, input, {
    id: 'run', attemptCount: 0, phase: 'context', status: 'draft', retryable: false,
  })), count: sinon.stub().resolves(1), abandon: sinon.stub().callsFake(async () => run.status === 'draft' && !run.attemptCount),
  createArtifact: sinon.stub().callsFake(async input => Object.assign(artifact, input)),
  artifact: sinon.stub().resolves(artifact), run: sinon.stub().resolves(run) };
  const models = { deployment: sinon.stub().resolves({ id: 'model', status: 'published', brandId: 'brand' }) };
  const knowledge = { published: sinon.stub().resolves([{ id: 'knowledge', status: 'published', brandId: 'brand' }]) };
  initializeOwnedPersistence(owner);
  for (const [key, repo] of Object.entries({ 'generation-profile': profiles, 'generation-model': models, 'generation-run': runs, knowledge }))
    await definePersistenceGroup<object, PersistenceOwner>(key, async () => repo).initializeOwned(owner);
  const controller = new AbortController();
  const service = portalGenerationLaunch(owner as unknown as Parameters<typeof portalGenerationLaunch>[0],
    data as unknown as Parameters<typeof portalGenerationLaunch>[1], environment, '/nested', startParser)(context, controller.signal);
  const crypto = new GenerationCrypto(() => generation.artifacts, () => ({ resolve: async () => environment.ARTIFACT }));
  return { owner, now, service, controller, actor, context, users, runs, run, artifact, definition, profiles, parent, models, knowledge, step,
    account, binding, records, record, form, crypto, generation, launch: () => service.launch('create', 'oid') };
}

describe('owned generation launch and reading', () => {
  afterEach(async () => { for (const owner of owners.splice(0)) await cleanupPersistence(owner); });

  it('reserves before counting, encrypts mapped values and preserves immutable publication and form identity', async () => {
    const f = await fixture();
    assert.deepEqual(await f.launch(), { runId: 'run', targetUrl: '/nested/default/portal/record/plan/edit?generationRunId=run&formName=plan+%26+draft' });
    sinon.assert.callOrder(f.runs.draft, f.runs.count, f.runs.createArtifact);
    assert.match(f.runs.count.thirdCall.args[2], /T00:00:00.000Z$/);
    assert(!JSON.stringify(f.artifact).includes('approved'));
    f.parent.publishedVersionId = 'v2';
    assert.equal((await f.service.getRun('run')).questions[0].defaultValue, 'approved');
    assert.deepEqual(f.profiles.version.lastCall.args, ['brand', 'v1']);
    const session = await f.service.resolveTargetSession(f.actor, 'run', 'plan', f.form.name);
    assert.deepEqual(session.initialValues, [{ metadataPointer: '/project/oid', value: 'oid' }]);
    await assert.rejects(f.service.resolveTargetSession(f.actor, 'run', 'plan', 'other'));
    await assert.rejects(f.service.resolveTargetSession({ ...f.actor, userId: 'other' }, 'run', 'plan', f.form.name));
    f.run.status = 'completed';
    assert.deepEqual((await f.service.getRun('run')).completionValues, undefined);
    Object.assign(f.artifact, await f.crypto.encrypt('brand', 'run', { candidate: { items: [] },
      completionValues: [{ metadataPointer: '/copy', value: 'approved' }] }));
    assert.deepEqual((await f.service.getRun('run')).completionValues, [{ metadataPointer: '/copy', value: 'approved' }]);
    f.run.artifactExpiresAt = new Date(0).toISOString();
    assert.equal((await f.service.getRun('run')).result, null);
    await assert.rejects(f.service.resolveTargetSession(f.actor, 'run', 'plan', f.form.name));
    f.run.status = 'committed';
    assert.deepEqual((await f.service.getRun('run')).result, { items: [] });
    assert.equal((await f.service.resolveTargetSession(f.actor, 'run', 'plan', f.form.name)).autoOpen, false);
    f.artifact.expiresAt = new Date(0).toISOString();
    assert.equal((await f.service.getRun('run')).result, null);
  });

  it('loads no identity or binding for disabled requests', async () => {
    const f = await fixture(false);
    await assert.rejects(f.launch(), { code: 'GENERATION_NOT_CONFIGURED' });
    sinon.assert.notCalled(f.users.getUserWithId);
    sinon.assert.notCalled(f.profiles.enabledBinding);
  });

  it('limits document-only launches and document visibility by status and retry count', async () => {
    const f = await fixture();
    assert.deepEqual(await f.service.resolveCreateLaunches(f.actor, 'plan', f.form.name),
      [{ bindingKey: 'create', sourcePointer: '/project/oid', allowDocumentsOnly: true }]);
    await f.service.launch('create');
    sinon.assert.notCalled(f.records.getMeta);
    Object.assign(f.artifact, await f.crypto.encrypt('brand', 'run', { documents: [{ id: 'doc' }] }));
    Object.assign(f.run, { status: 'failed', retryable: true, attemptCount: f.generation.provider.maxRetries + 1, errorCode: 'private' });
    const view = await f.service.getRun('run');
    assert.equal(view.retryable, false);
    assert.deepEqual(view.documents, [{ id: 'doc' }]);
    assert.equal(view.error, undefined);
    f.run.status = 'queued';
    assert.deepEqual((await f.service.getRun('run')).documents, []);
    f.definition.sourceSlots[0].required = true;
    await assert.rejects(f.service.launch('create'));
  });

  it('sorts scoped source actions and checks requested mode and current edit access', async () => {
    const f = await fixture();
    f.profiles.bindings.resolves([f.binding, { ...f.binding, key: 'first', action: { order: 1 } }]);
    const actions = (mode: 'view' | 'edit') => f.service.resolveActions({ actor: f.actor, record: f.record, mode } as unknown as Parameters<typeof f.service.resolveActions>[0]);
    assert.deepEqual((await actions('view')).map(action => action.id), ['first', 'create']);
    assert.deepEqual(await actions('edit'), []);
    f.binding.sourceModes = ['edit'];
    f.records.hasEditAccess.returns(false);
    await assert.rejects(f.launch());
  });

  for (const change of ['role', 'duplicate', 'disabled', 'effective', 'stage', 'workflow', 'form', 'view', 'create', 'scope',
    'source', 'slot', 'knowledge', 'model', 'binding', 'artifact', 'deleted', 'missing', 'mapping', 'limit']) {
    it('refuses changed ' + change + ' before disclosing an existing run', async () => {
      const f = await fixture();
      await f.launch();
      switch (change) {
        case 'role': f.account.roles[0].id = 'other'; break;
        case 'duplicate': f.account.roles.push(f.account.roles[0]); break;
        case 'disabled': f.account.loginDisabled = true; break;
        case 'effective': f.users.getEffectiveUser.returns(of({ ...f.account, id: 'other' })); break;
        case 'stage': f.record.workflow.stage = 'closed'; break;
        case 'workflow': f.step.config.workflow.stage = 'closed'; break;
        case 'form': f.form.name = 'changed'; break;
        case 'view': f.records.hasViewAccess.returns(false); break;
        case 'create': f.records.hasCreateAccess.resolves(false); break;
        case 'scope': f.run.initiatedByUserId = 'other'; break;
        case 'source': f.record.metaMetadata.brandId = 'other'; break;
        case 'slot': f.run.sourceRefs[0].slotId = 'other'; break;
        case 'knowledge': f.run.knowledgeCollectionVersionIds = []; break;
        case 'model': f.run.modelDeploymentId = 'other'; break;
        case 'binding': f.binding.enabled = false; break;
        case 'artifact': f.artifact.runId = 'other'; break;
        case 'deleted': Object.assign(f.record, { lifecycleState: 'deleted' }); break;
        case 'missing': f.records.getMeta.resolves(null); break;
        case 'mapping': f.binding.sourceValueMappings[0].sourceMetadataPointer = '/private'; break;
        case 'limit': f.definition.sourceSlots[0].maxBytes = 1; break;
      }
      await assert.rejects(f.service.getRun('run'));
    });
  }

  it('abandons a quota rejection and waits for a late artifact write without removing an advanced draft', async () => {
    const f = await fixture();
    f.runs.count.onThirdCall().resolves(999999);
    await assert.rejects(f.launch(), { code: 'GENERATION_RATE_LIMITED' });
    sinon.assert.calledOnce(f.runs.abandon);
    sinon.assert.notCalled(f.runs.createArtifact);
    const pending = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>();
    f.runs.createArtifact.callsFake(async () => { entered.resolve(); await pending.promise; });
    const launched = f.launch();
    await entered.promise;
    f.controller.abort();
    f.run.status = 'queued';
    pending.resolve();
    await assert.rejects(launched);
    sinon.assert.calledTwice(f.runs.abandon);
    assert.equal(await f.runs.abandon.lastCall.returnValue, false);
  });
});

describe('native frozen completion values after binding changes', () => {
  afterEach(async () => { for (const owner of owners.splice(0)) await cleanupPersistence(owner); });

  async function completed(documentsOnly = false) {
    const f = await fixture();
    f.form.configuration.componentDefinitions.push({ name: 'other', model: { class: 'TextAreaModel' }, component: { class: 'TextAreaComponent' } });
    f.definition.sourceSlots[0].allowedPaths.push('/missing');
    f.binding.sourceValueMappings.push({ sourceMetadataPointer: '/missing', targetMetadataPointer: '/other' });
    await f.service.launch('create', documentsOnly ? undefined : 'oid');
    const payload = await f.crypto.decrypt<{ completionValues: unknown[] }>('brand', 'run',
      { ...f.artifact, payloadVersion: 1 });
    const candidate = { items: [] };
    Object.assign(f.artifact, await f.crypto.encrypt('brand', 'run', { ...payload, candidate }));
    f.run.status = 'completed';
    return { ...f, candidate };
  }

  for (const change of ['remove', 'replace']) {
    it('omits the old editable target after mapping ' + change, async () => {
      const f = await completed();
      assert.deepEqual((await f.service.getRun('run')).completionValues, [{ metadataPointer: '/copy', value: 'approved' }]);
      if (change === 'remove') f.binding.sourceValueMappings = [];
      else f.binding.sourceValueMappings = [{ sourceMetadataPointer: '/summary', targetMetadataPointer: '/other' }];
      for (const status of ['completed', 'committing', 'committed'] as const) {
        f.run.status = status;
        const view = await f.service.getRun('run');
        assert.deepEqual(view.result, f.candidate);
        assert.deepEqual(view.completionValues, []);
      }
    });
  }

  it('keeps the frozen subset after edits without filling missing values from current metadata', async () => {
    const f = await completed();
    Object.assign(f.record.metadata, { summary: 'edited', missing: 'new' });
    assert.deepEqual((await f.service.getRun('run')).completionValues, [{ metadataPointer: '/copy', value: 'approved' }]);
    f.run.status = 'failed';
    assert.equal((await f.service.getRun('run')).completionValues, undefined);
    f.run.status = 'completed';
    f.artifact.expiresAt = new Date(0).toISOString();
    assert.equal((await f.service.getRun('run')).completionValues, undefined);
  });

  it('never passes a record copy through a document-only run', async () => {
    const f = await completed(true);
    Object.assign(f.artifact, await f.crypto.encrypt('brand', 'run', { candidate: f.candidate,
      completionValues: [{ metadataPointer: '/copy', value: 'stale' }] }));
    const view = await f.service.getRun('run');
    assert.deepEqual(view.result, f.candidate);
    assert.deepEqual(view.completionValues, []);
    sinon.assert.notCalled(f.records.getMeta);
  });
});

import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { documentExtractor } from '../../src/services/generation/documentExtractor';

function controlledParser() {
  const parser = Object.assign(new EventEmitter(), { send: sinon.stub(), kill: sinon.stub().returns(true) });
  const start = sinon.stub().returns(parser as unknown as ChildProcess);
  const message = { passages: [{ text: 'Synthetic', location: 'Paragraph 1' }] };
  const close = () => parser.emit('close', null, 'SIGKILL');
  parser.send.callsFake(() => queueMicrotask(() => {
    parser.emit('message', message);
    close();
  }));
  return { parser, start, message, close };
}

async function documents(configure?: (f: Awaited<ReturnType<typeof fixture>>) => void) {
  const worker = controlledParser();
  const f = await fixture(true, worker.start);
  configure?.(f); await f.launch();
  f.artifact.id = 'artifact';
  const store = Object.assign(f.runs, {
    reserve: sinon.stub().resolves(true), ownsSubmission: sinon.stub().resolves(true), release: sinon.stub().resolves(),
    replace: sinon.stub().callsFake(async (_snapshot, changes) => {
      Object.assign(f.artifact, changes);
      return true;
    }),
  });
  const upload = { filename: 'test.txt', bytes: Buffer.from('Synthetic') };
  const receive = sinon.stub().resolves(upload);
  return { ...f, ...worker, upload, store, receive, add: () => f.service.addDocument('run', receive) };
}

describe('owned document submissions', () => {
  afterEach(async () => { for (const owner of owners.splice(0)) await cleanupPersistence(owner); });

  it('preserves the encrypted snapshot, deduplicates by bytes and removes idempotently without retry admission', async () => {
    const f = await documents();
    f.definition.documentSources.maxFiles = 2;
    const expires = f.artifact.expiresAt;
    const before = f.artifact.ciphertext;
    const added = await f.add();
    assert.equal(added.documents?.length, 1);
    assert.deepEqual(added.documents![0].passages, f.message.passages);
    assert.equal(added.questions[0].defaultValue, 'approved');
    assert.equal(f.artifact.expiresAt, expires);
    assert.notEqual(f.artifact.ciphertext, before);
    assert.deepEqual(f.artifact.contentKinds, ['questionDefaults', 'completionValues', 'documents']);
    assert(f.upload.bytes.every(byte => byte === 0));
    sinon.assert.calledWithExactly(f.receive, 100);
    const token = f.store.reserve.firstCall.args[1];
    sinon.assert.calledWithExactly(f.store.reserve, f.run, token, false);
    sinon.assert.calledWithExactly(f.store.replace, f.artifact, sinon.match.object, token);
    sinon.assert.calledWithExactly(f.store.release, f.run, token);
    f.receive.resolves({ filename: 'renamed.txt', bytes: Buffer.from('Synthetic') });
    const duplicate = await f.add();
    assert.deepEqual(duplicate.documents, added.documents);
    Object.assign(f.run, { status: 'failed', retryable: true, attemptCount: 1 });
    assert.deepEqual((await f.service.removeDocument('run', 'absent')).documents, added.documents);
    assert.deepEqual((await f.service.removeDocument('run', added.documents![0].id)).documents, []);
    assert.equal(f.run.attemptCount, 1);
  });

  for (const reason of ['account', 'role', 'source', 'run', 'artifact', 'policy', 'expired', 'queued', 'failed', 'retries']) {
    it('does not accept bytes after a change to ' + reason, async () => {
      const f = await documents();
      switch (reason) {
        case 'account': f.account.loginDisabled = true; break;
        case 'role': f.binding.allowedRoles = []; break;
        case 'source': f.records.hasViewAccess.returns(false); break;
        case 'run': f.run.initiatedByUserId = 'other'; break;
        case 'artifact': f.artifact.brandId = 'other'; break;
        case 'policy': Reflect.deleteProperty(f.definition, 'documentSources'); break;
        case 'expired': f.artifact.expiresAt = new Date(0).toISOString(); break;
        case 'queued': f.run.status = 'queued'; break;
        case 'failed': f.run.status = 'failed'; break;
        case 'retries': Object.assign(f.run, { status: 'failed', retryable: true, attemptCount: f.generation.provider.maxRetries + 1 }); break;
      }
      await assert.rejects(f.add());
      sinon.assert.notCalled(f.receive);
      sinon.assert.notCalled(f.store.reserve);
    });
  }

  it('rejects disabled operations before intake and identity access', async () => {
    const f = await fixture(false);
    const receive = sinon.stub();
    await assert.rejects(f.service.addDocument('run', receive), { code: 'GENERATION_NOT_CONFIGURED' });
    await assert.rejects(f.service.removeDocument('run', 'id'), { code: 'GENERATION_NOT_CONFIGURED' });
    sinon.assert.notCalled(receive);
    sinon.assert.notCalled(f.users.getUserWithId);
  });

  it('rechecks access after intake and clears abandoned bytes before extraction', async () => {
    const f = await documents();
    f.receive.callsFake(async () => {
      f.step.config.workflow.stage = 'closed';
      return f.upload;
    });
    await assert.rejects(f.add());
    sinon.assert.notCalled(f.start);
    sinon.assert.notCalled(f.store.reserve);
    assert(f.upload.bytes.every(byte => byte === 0));
  });

  for (const race of ['reservation', 'ownership', 'snapshot', 'expiry', 'abort', 'access', 'late abort', 'late role']) {
    it('protects the snapshot and releases only its own token on ' + race, async () => {
      const f = await documents();
      if (race === 'reservation') f.store.reserve.resolves(false);
      if (race === 'ownership') f.store.ownsSubmission.onSecondCall().resolves(false);
      if (race === 'snapshot') f.store.replace.resolves(false);
      if (race === 'late abort' || race === 'late role') f.store.replace.callsFake(async () => {
        if (race === 'late abort') f.controller.abort();
        else f.account.roles.length = 0;
        return true;
      });
      f.parser.once('message', () => {
        if (race === 'expiry') f.artifact.expiresAt = new Date(0).toISOString();
        if (race === 'abort') f.controller.abort();
        if (race === 'access') f.binding.enabled = false;
      });
      await assert.rejects(f.add());
      if (race === 'reservation') sinon.assert.notCalled(f.store.release);
      else sinon.assert.calledOnceWithExactly(f.store.release, f.run, f.store.reserve.firstCall.args[1]);
      if (!['snapshot', 'late abort', 'late role'].includes(race)) sinon.assert.notCalled(f.store.replace);
      assert(f.upload.bytes.every(byte => byte === 0));
    });
  }

  for (const limit of ['count', 'file', 'format', 'text', 'context']) {
    it('enforces the document ' + limit + ' limit without replacement', async () => {
      const f = await documents();
      if (limit === 'count') {
        await f.add();
        f.store.replace.resetHistory();
        f.receive.resolves({ filename: 'next.txt', bytes: Buffer.from('second') });
      }
      if (limit === 'file') f.definition.documentSources.maxFileBytes = 1;
      if (limit === 'format') f.upload.filename = 'private.exe';
      if (limit === 'text') f.definition.documentSources.maxTextBytes = 1;
      if (limit === 'context') f.definition.contextLimits.totalBytes = 1;
      await assert.rejects(f.add(), { code: limit === 'format' ? 'GENERATION_DOCUMENT_INVALID' : 'GENERATION_DOCUMENT_LIMIT' });
      sinon.assert.notCalled(f.store.replace);
    });
  }
});

describe('bounded document process ownership', () => {
  for (const reason of ['abort', 'timeout', 'send', 'callback', 'error', 'malformed', 'pages', 'closed']) {
    it('holds capacity through close for ' + reason, async () => {
      const worker = controlledParser();
      const limits = { ...generationDefaults().documents, concurrency: 1, maxPages: 1, timeoutMs: reason === 'timeout' ? 1 : 5000 };
      const extract = documentExtractor(() => limits, {}, worker.start);
      const controller = new AbortController();
      const invoke = () => extract('note.pdf', Buffer.from('%PDF-test'), { ...limits, formats: ['pdf'] }, controller.signal);
      const stopped = Promise.withResolvers<void>();
      worker.parser.kill.callsFake(() => { stopped.resolve(); return true; });
      worker.parser.send.callsFake((_input, callback) => {
        if (reason === 'send') throw new Error('private');
        if (reason === 'callback') callback(new Error('private'));
      });
      const result = invoke();
      if (reason === 'abort') controller.abort();
      if (reason === 'error') worker.parser.emit('error', new Error('private'));
      if (reason === 'malformed') worker.parser.emit('message', { passages: [{}] });
      if (reason === 'pages') worker.parser.emit('message', { passages: [{ location: 'Page 2', text: 'data' }] });
      if (reason !== 'closed') {
        await stopped.promise;
        await assert.rejects(extract('note.pdf', Buffer.from('%PDF-test'), { ...limits, formats: ['pdf'] }), { code: 'GENERATION_RATE_LIMITED' });
      }
      worker.close();
      await assert.rejects(result, error => error instanceof Error && !error.message.includes('private'));
      sinon.assert.calledOnce(worker.start);
    });
  }

  it('returns capacity after synchronous spawn failure', async () => {
    const worker = controlledParser();
    worker.start.onFirstCall().throws(new Error('private'));
    const limits = { ...generationDefaults().documents, concurrency: 1 };
    const extract = documentExtractor(() => limits, {}, worker.start);
    const invoke = () => extract('doc.txt', Buffer.from('text'), { ...limits, formats: ['txt'] });
    await assert.rejects(invoke(), { code: 'GENERATION_DOCUMENT_UNREADABLE' });
    assert.deepEqual((await invoke()).passages, worker.message.passages);
  });
});

import type { GenerationArtifactPayload } from '../../src/model/generation';
import { canonicalHash } from '../../src/model/generation';

async function executionFixture(configure?: Parameters<typeof documents>[0]) {
  const f = await documents(configure);
  const store = Object.assign(f.store, {
    transition: sinon.stub().callsFake(async (_key, expected, status, changes, attempt) => {
      if (!expected.includes(f.run.status) || attempt !== f.run.attemptCount) return null;
      return Object.assign(f.run, changes, { status });
    }),
    acknowledge: sinon.stub().resolves(), revokeCancelled: sinon.stub().resolves(),
  });
  const request = { answers: [{ id: 'q', value: 'reviewed' }],
    targetForm: { recordType: 'plan', formName: f.form.name, mode: 'create' as const },
    targetDraft: { answer: 'draft', private: 'excluded' } };
  return { ...f, store, request, execute: () => f.service.execute('run', request),
    payload: () => f.crypto.decrypt<GenerationArtifactPayload>('brand', 'run', { ...f.artifact, payloadVersion: 1 }) };
}

describe('owned execution and cancellation', () => {
  afterEach(async () => { for (const owner of owners.splice(0)) await cleanupPersistence(owner); });

  it('freezes projected evidence, preserves the target and queues only the fenced delivery', async () => {
    const f = await executionFixture();
    const view = await f.execute();
    assert.equal(view.status, 'queued');
    const frozen = (await f.payload()).frozenInput!;
    assert.deepEqual(frozen.sources[0].values, { summary: 'approved' });
    assert.deepEqual(frozen.targetDraft, { answer: 'draft' });
    assert.equal(f.run.targetDescriptor.initialTargetHash, canonicalHash(frozen.targetDraft));
    assert.equal(f.run.sourceRefs[0].payloadHash, canonicalHash(frozen.sources[0].values));
    assert.equal(f.run.inputDigest, canonicalHash(frozen));
    const token = f.store.reserve.firstCall.args[1];
    sinon.assert.calledWithExactly(f.store.reserve, f.run, token, true);
    sinon.assert.calledWithExactly(f.store.transition, { id: 'run', brandId: 'brand' }, ['draft'], 'queued', sinon.match.object, 0, token);
    sinon.assert.calledOnceWithExactly(f.now, f.generation.queue.executeJobName, { brandId: 'brand', runId: 'run', attemptCount: 1 });
    sinon.assert.calledWithExactly(f.store.acknowledge, { brandId: 'brand', id: 'run', attemptCount: 1 }, 'job');
    sinon.assert.calledWithExactly(f.store.release, f.run, token);
    sinon.assert.callOrder(f.store.replace, f.store.transition, f.now, f.store.acknowledge, f.store.release);
  });

  it('repairs copied values after a lost transition and does not change the stored intent before acceptance', async () => {
    const f = await executionFixture();
    f.records.getMeta.withArgs('second').resolves({ ...f.record, redboxOid: 'second', metadata: { summary: 'second' } });
    f.store.transition.onFirstCall().resolves(null);
    await assert.rejects(f.service.execute('run', { ...f.request, sourceOid: 'second' }));
    assert.equal(f.run.sourceRefs[0].oid, 'oid');
    assert.equal((await f.payload()).completionValues![0].value, 'second');
    sinon.assert.notCalled(f.now);
    await f.execute();
    assert.equal((await f.payload()).completionValues![0].value, 'approved');
    assert.equal(f.run.sourceRefs[0].oid, 'oid');
  });

  it('requires distinct reviewed run documents and supports explicit clearing with retained passages', async () => {
    const f = await executionFixture();
    f.definition.contextLimits.totalBytes = 8192;
    const id = (await f.add()).documents![0].id;
    const input = { ...f.request, sourceOid: null, documentIds: [id], documentsReviewed: true, documentNotes: 'review' };
    await assert.rejects(f.service.execute('run', { ...input, documentsReviewed: false }));
    await assert.rejects(f.service.execute('run', { ...input, documentIds: [id, id] }));
    await assert.rejects(f.service.execute('run', { ...input, documentIds: ['other'] }));
    await assert.rejects(f.service.execute('run', { ...input, documentNotes: 'a'.repeat(2001) }));
    await f.service.execute('run', input);
    const payload = await f.payload();
    assert.deepEqual(f.run.sourceRefs, []);
    assert.deepEqual(payload.completionValues, []);
    assert.equal(payload.documents![0].id, id);
    assert(payload.frozenInput!.sourceEvidence.some(item => item.label.includes('Paragraph 1')));
  });

  it('counts retry concurrency only after reservation and never charges a second daily admission', async () => {
    const f = await executionFixture();
    Object.assign(f.run, { status: 'failed', retryable: true, attemptCount: 1 });
    f.generation.provider.maxRetries = 2;
    f.store.count.resetHistory();
    f.store.count.resolves(100000);
    await assert.rejects(f.execute());
    sinon.assert.callOrder(f.store.reserve, f.store.count, f.store.release);
    sinon.assert.calledTwice(f.store.count);
    assert(f.store.count.args.every(args => args.length <= 2));
    f.store.count.resolves(1);
    await f.execute();
    assert.equal(f.run.attemptCount, 2);
  });

  for (const reason of ['disabled', 'account', 'actor', 'target', 'pin', 'model', 'knowledge', 'stage', 'answer', 'missing',
    'completed', 'exhausted', 'reserved', 'ownership', 'replacement', 'expiry', 'abort', 'cancelled']) {
    it('prevents dispatch on ' + reason, async () => {
      const f = await executionFixture();
      switch (reason) {
        case 'disabled': f.generation.enabled = false; break;
        case 'account': f.account.loginDisabled = true; break;
        case 'actor': f.run.initiatedByUserId = 'other'; break;
        case 'target': f.request.targetForm.formName = 'other'; break;
        case 'pin': f.run.profileVersionId = 'other'; break;
        case 'model': f.models.deployment.resolves(null); break;
        case 'knowledge': f.knowledge.published.resolves([]); break;
        case 'stage': f.record.workflow.stage = 'other'; break;
        case 'answer': f.request.answers[0].id = 'other'; break;
        case 'missing': Object.assign(f.request, { sourceOid: null }); break;
        case 'completed': f.run.status = 'completed'; break;
        case 'exhausted': Object.assign(f.run, { status: 'failed', retryable: true, attemptCount: 100 }); break;
        case 'reserved': f.store.reserve.resolves(false); break;
        case 'ownership': f.store.ownsSubmission.resolves(false); break;
        case 'replacement': f.store.replace.resolves(false); break;
        case 'expiry': f.store.replace.callsFake(async () => { f.run.artifactExpiresAt = new Date(0).toISOString(); return true; }); break;
        case 'abort': f.store.replace.callsFake(async () => { f.controller.abort(); return true; }); break;
        case 'cancelled': f.store.transition.resolves(null); break;
      }
      await assert.rejects(f.execute());
      sinon.assert.notCalled(f.now);
      assert.equal(f.store.release.callCount, f.store.reserve.called && reason !== 'reserved' ? 1 : 0);
    });
  }

  for (const outcome of ['missing', 'ack', 'failed', 'claimed', 'newer', 'disconnect']) {
    it('fences delivery on ' + outcome, async () => {
      const f = await executionFixture();
      if (outcome === 'missing') f.now.resolves({});
      if (outcome === 'ack') f.store.acknowledge.rejects(new Error('ambiguous'));
      if (outcome === 'disconnect') f.store.transition.callsFake(async () => {
        f.controller.abort();
        return Object.assign(f.run, { status: 'queued', attemptCount: 1 });
      });
      if (['failed', 'claimed', 'newer'].includes(outcome)) f.now.callsFake(async () => {
        if (outcome === 'claimed') f.run.status = 'running';
        if (outcome === 'newer') f.run.attemptCount++;
        throw new Error('sensitive');
      });
      if (outcome === 'disconnect') await assert.rejects(f.execute());
      else {
        const view = await f.execute();
        assert.equal(view.status, outcome === 'failed' ? 'failed' : outcome === 'claimed' ? 'running' : 'queued');
        assert(!JSON.stringify(view).includes('sensitive'));
      }
      sinon.assert.calledOnce(f.now);
      sinon.assert.calledOnce(f.store.release);
      if (outcome === 'missing') sinon.assert.notCalled(f.store.acknowledge);
      if (outcome === 'ack') sinon.assert.calledOnce(f.store.transition);
      if (outcome === 'newer') assert.equal(f.run.attemptCount, 2);
    });
  }

  for (const status of ['draft', 'queued', 'running', 'validating', 'cancelRequested', 'cancelled', 'failed', 'expired', 'completed'] as const) {
    it('cancels only eligible attempts from ' + status, async () => {
      const f = await executionFixture();
      f.run.status = status;
      const view = await f.service.cancel('run');
      const active = ['queued', 'running', 'validating'].includes(status);
      assert.equal(view.status, status === 'draft' ? 'cancelled' : active ? 'cancelRequested' : status);
      assert.equal(f.store.transition.callCount, status === 'draft' || active ? 1 : 0);
      if (status === 'draft' || active) assert.equal(f.store.transition.firstCall.args[4], 0);
      if (view.status === 'cancelled' || view.status === 'expired') assert.deepEqual(view.questions, []);
      if (view.status === 'cancelled') {
        await f.service.cancel('run');
        assert(f.store.revokeCancelled.called);
      }
      sinon.assert.notCalled(f.now);
    });
  }
});

describe('generation submission boundaries', () => {
  afterEach(async () => { for (const owner of owners.splice(0)) await cleanupPersistence(owner); });

  it('freezes the authorized replacement record and refuses a different published selection', async () => {
    const f = await executionFixture();
    f.records.getMeta.withArgs('second').resolves({ ...f.record, redboxOid: 'second', metadata: { summary: 'new' } });
    const request = { ...f.request, sourceOid: 'second' };
    f.parent.publishedVersionId = 'v2';
    await assert.rejects(f.service.execute('run', request));
    sinon.assert.notCalled(f.store.replace);
    f.parent.publishedVersionId = 'v1';
    await f.service.execute('run', request);
    const payload = await f.payload();
    assert.equal(f.run.sourceRefs[0].oid, 'second');
    assert.equal(payload.completionValues![0].value, 'new');
    assert.deepEqual(payload.frozenInput!.sources[0].values, { summary: 'new' });
  });

  it('does not cancel a newer attempt when the observed attempt loses the transition', async () => {
    const f = await executionFixture();
    f.run.status = 'running';
    f.store.transition.callsFake(async () => {
      f.run.attemptCount++;
      return null;
    });
    await assert.rejects(f.service.cancel('run'));
    sinon.assert.calledOnceWithExactly(f.store.transition, { brandId: 'brand', id: 'run' }, ['running'],
      'cancelRequested', sinon.match.object, 0);
    sinon.assert.notCalled(f.store.revokeCancelled);
    assert.equal(f.run.status, 'running');
    f.generation.enabled = false;
    await assert.rejects(f.service.cancel('run'));
    sinon.assert.calledOnce(f.store.transition);
  });
});

describe('generation selection and projection corrections', () => {
  afterEach(async () => { for (const owner of owners.splice(0)) await cleanupPersistence(owner); });

  it('validates exact JSON answer identity against the pinned questions', async () => {
    const f = await executionFixture(setup => {
      setup.definition.questions[0].id = ' project/summary? ';
    });
    f.request.answers[0].id = 'project/summary?';
    await assert.rejects(f.execute(), { code: 'GENERATION_REQUEST_INVALID' });
    sinon.assert.notCalled(f.store.replace);
    sinon.assert.notCalled(f.now);
    f.request.answers[0].id = ' project/summary? ';
    assert.equal((await f.execute()).status, 'queued');
    assert.deepEqual((await f.payload()).frozenInput!.answers, f.request.answers);
  });

  for (const text of ['😀', 'abc😀', 'é😀']) {
    it('rejects an unrepresentable code point without writing for ' + text, async () => {
      const f = await executionFixture();
      f.definition.contextLimits.maxChunkBytes = 3;
      f.message.passages[0].text = text;
      const id = (await f.add()).documents![0].id;
      f.store.replace.resetHistory();
      f.store.release.resetHistory();
      await assert.rejects(f.service.execute('run', { ...f.request, documentIds: [id], documentsReviewed: true }),
        { code: 'GENERATION_PROFILE_INVALID' });
      sinon.assert.notCalled(f.store.replace);
      sinon.assert.notCalled(f.store.transition);
      sinon.assert.notCalled(f.now);
      sinon.assert.calledOnceWithExactly(f.store.release, f.run, f.store.reserve.lastCall.args[1]);
    });
  }

  it('keeps exact-fit code points, location labels and order when clearing the record', async () => {
    const f = await executionFixture();
    f.definition.contextLimits = { ...f.definition.contextLimits, maxChunkBytes: 4, totalBytes: 8192 };
    f.message.passages[0].text = 'éé😀a界';
    const id = (await f.add()).documents![0].id;
    const view = await f.service.execute('run', { ...f.request, sourceOid: null, documentIds: [id], documentsReviewed: true });
    const payload = await f.payload();
    const chunks = payload.frozenInput!.sourceEvidence.filter(item => item.id.startsWith('document:'));
    assert.deepEqual(chunks.map(chunk => chunk.content), ['éé', '😀', 'a界']);
    assert(chunks.every(chunk => chunk.label.includes('Paragraph 1')));
    assert.deepEqual(payload.frozenInput!.answers, f.request.answers);
    assert.deepEqual(payload.completionValues, []);
    assert.equal(view.questions[0].defaultValue, undefined);
    f.records.getMeta.resetHistory();
    f.records.hasViewAccess.returns(false);
    assert.equal((await f.service.getRun('run')).questions[0].defaultValue, undefined);
    sinon.assert.notCalled(f.records.getMeta);
  });

  for (const explicit of [true, false]) {
    it('keeps the launch subset with current evidence on retry, explicit selection ' + explicit, async () => {
      const f = await executionFixture(setup => {
        setup.form.configuration.componentDefinitions.push({ name: 'other', model: { class: 'TextAreaModel' },
          component: { class: 'TextAreaComponent' } });
        setup.definition.sourceSlots[0].allowedPaths.push('/missing');
        setup.binding.sourceValueMappings.push({ sourceMetadataPointer: '/missing', targetMetadataPointer: '/other' });
        setup.definition.contextLimits.totalBytes = 8192;
      });
      Object.assign(f.record.metadata, { summary: 'edited', missing: 'new' });
      const input = { ...f.request, ...(explicit ? { sourceOid: 'oid' } : {}) };
      const view = await f.service.execute('run', input);
      assert.equal(view.questions[0].defaultValue, 'approved');
      const expected = [{ metadataPointer: '/copy', value: 'approved' }];
      assert.deepEqual((await f.payload()).completionValues, expected);
      f.generation.provider.maxRetries = 2;
      Object.assign(f.run, { status: 'failed', retryable: true });
      f.record.metadata.summary = 'fresh';
      await f.service.execute('run', input);
      const payload = await f.payload();
      assert.deepEqual(payload.completionValues, expected);
      assert.deepEqual(payload.frozenInput!.sources[0].values, { summary: 'fresh', missing: 'new' });
      assert.equal((await f.service.getRun('run')).questions[0].defaultValue, 'approved');
    });
  }

  it('recovers the accepted subset and defaults across repeated lost changes and a later accepted switch', async () => {
    const f = await executionFixture();
    const second = { ...f.record, redboxOid: 'second', metadata: { summary: 'alternate' } };
    f.records.getMeta.withArgs('second').resolves(second);
    f.records.getMeta.withArgs('third').resolves({ ...second, redboxOid: 'third', metadata: { summary: 'third' } });
    f.record.metadata.summary = 'edited';
    f.store.transition.onFirstCall().callsFake(async () => {
      const pending = await f.service.getRun('run');
      assert.equal(pending.questions[0].defaultValue, 'approved');
      return null;
    });
    f.store.transition.onSecondCall().resolves(null);
    for (const sourceOid of ['second', 'third']) {
      await assert.rejects(f.service.execute('run', { ...f.request, sourceOid }), { code: 'GENERATION_INVALID_STATE' });
      assert.equal((await f.service.getRun('run')).questions[0].defaultValue, 'approved');
    }
    await f.execute();
    assert.equal((await f.payload()).completionValues![0].value, 'approved');
    f.generation.provider.maxRetries = 4;
    Object.assign(f.run, { status: 'failed', retryable: true });
    const changed = await f.service.execute('run', { ...f.request, sourceOid: 'second' });
    assert.equal(changed.questions[0].defaultValue, undefined);
    assert.equal(changed.questions[0].label, 'Question');
    f.records.getMeta.withArgs('oid').rejects(new Error('original access removed'));
    const poll = await f.service.getRun('run');
    assert.equal(poll.questions[0].defaultValue, undefined);
    assert.equal(poll.questions[0].id, 'q');
    assert(!JSON.stringify(poll).includes('approved'));
    second.metadata.summary = 'edited again';
    Object.assign(f.run, { status: 'failed', retryable: true });
    await f.execute();
    const payload = await f.payload();
    assert.equal(payload.completionValues![0].value, 'alternate');
    assert.deepEqual(payload.frozenInput!.sources[0].values, { summary: 'edited again' });
    assert.deepEqual(payload.frozenInput!.answers, f.request.answers);
  });
});

describe('older generation execution artifacts', () => {
  afterEach(async () => { for (const owner of owners.splice(0)) await cleanupPersistence(owner); });
  for (const matching of [true, false]) {
    it('suppresses unbound defaults and keeps only matching legacy copies, matching ' + matching, async () => {
      const f = await executionFixture();
      await f.execute();
      const legacy = await f.payload();
      Reflect.deleteProperty(legacy, 'selection');
      if (!matching) legacy.frozenInput!.sources[0].oid = 'lost';
      Object.assign(f.artifact, await f.crypto.encrypt('brand', 'run', legacy));
      Object.assign(f.run, { status: 'failed', retryable: true });
      f.generation.provider.maxRetries = 2;
      f.record.metadata.summary = 'later';
      assert.equal((await f.service.getRun('run')).questions[0].defaultValue, undefined);
      await f.execute();
      assert.deepEqual((await f.payload()).completionValues, matching ? [{ metadataPointer: '/copy', value: 'approved' }] : []);
    });
  }
});

import type { GenerationFieldProvenanceAttributes as Field } from '../../src/model/generation/GenerationProvenance';
import type { ReceiptField } from '../../src/persistence/generation-provenance/GenerationProvenanceRepository';

async function receiptFixture() {
  const f = await executionFixture();
  const rows: Field[] = [];
  const fields = {
    forRun: sinon.stub().callsFake(async () => structuredClone(rows)),
    forRecord: sinon.stub().callsFake(async () => structuredClone(rows)),
    field: sinon.stub().callsFake(async (_brand, id) => structuredClone(rows.find(row => row.id === id))),
    insertOnce: sinon.stub().callsFake(async (values: ReceiptField) => {
      const prior = rows.find(row => row.profileFieldId === values.profileFieldId);
      if (prior) return structuredClone(prior);
      const row = { ...values, id: 'field' };
      rows.push(row);
      return structuredClone(row);
    }),
    review: sinon.stub().callsFake(async (field: Field, reviewer: string) => {
      const row = rows.find(item => item.id === field.id)!;
      if (!row.reviewedBy) Object.assign(row, { reviewedBy: reviewer, reviewedAt: new Date().toISOString(), reviewRequired: false });
      return structuredClone(row);
    }),
  };
  await definePersistenceGroup<object, PersistenceOwner>('generation-provenance', async () => fields).initializeOwned(f.owner);
  const target = { redboxOid: 'saved', metaMetadata: { brandId: 'brand', type: 'plan', createdBy: 'author' },
    metadata: { project: { oid: 'oid' }, answer: 'edited', private: 'sensitive' } };
  f.records.getMeta.withArgs('saved').resolves(target);
  const items = [{ fieldId: 'answer', metadataPointer: '/answer', value: 'generated', operation: 'fill',
    valueHash: canonicalHash('generated'), groundingState: 'requiresReview', reviewRequired: true,
    rationale: 'Explanation', evidence: [{ kind: 'source', id: 'reference', label: 'Source' }] }];
  const candidateDigest = canonicalHash(items.map(({ fieldId, value, valueHash }) => ({ fieldId, value, valueHash })));
  const candidate = { items, candidateDigest, runId: 'run', baseTargetDigest: canonicalHash({}) };
  const encrypt = async () => Object.assign(f.artifact, await f.crypto.encrypt('brand', 'run', {
    candidate: privateCandidate(candidate), documents: ['sensitive'], selection: { prior: 'sensitive' }, rawResponse: 'sensitive', frozenInput: 'sensitive',
  }));
  await encrypt();
  Object.assign(f.run, { status: 'completed', phase: 'population', candidateDigest, attemptCount: 1,
    completedAt: new Date().toISOString(), diagnosticRetentionDays: 0 });
  f.run.targetDescriptor.initialTargetHash = candidate.baseTargetDigest;
  f.store.run.callsFake(async () => structuredClone(f.run));
  const owns = (owner: GenerationRunAttributes) => f.run.status === 'committing' && f.run.commitToken === owner.commitToken &&
    f.run.attemptCount === owner.attemptCount;
  const finish = async (owner: GenerationRunAttributes, committedAt?: string) => {
    if (!owns(owner)) return null;
    Object.assign(f.run, committedAt ? { status: 'committed', committedAt } : { status: 'completed', phase: 'population' });
    return structuredClone(f.run);
  };
  const store = Object.assign(f.store, {
    claim: sinon.stub().callsFake(async (observed, pins, oid) => {
      if (observed.commitLeaseExpiresAt !== f.run.commitLeaseExpiresAt || observed.commitToken !== f.run.commitToken) return null;
      Object.assign(f.run, pins, { status: 'committing', phase: 'saveCommit' });
      f.run.targetDescriptor.targetOid = oid;
      return structuredClone(f.run);
    }),
    renew: sinon.stub().callsFake(async (owner, deadline) => {
      if (!owns(owner)) return null;
      f.run.commitLeaseExpiresAt = deadline;
      return structuredClone(f.run);
    }),
    finish: sinon.stub().callsFake(finish),
    remove: sinon.stub().callsFake(async () => { f.store.artifact.resolves(null); }),
  });
  const request = { targetOid: 'saved', candidateDigest, appliedFieldIds: ['answer'], reviewedFieldIds: [] as string[] };
  return { ...f, store, rows, fields, target, candidate, encrypt, finish, request, commit: () => f.service.commit('run', request) };
}

describe('owned generation save receipts and field history', () => {
  afterEach(async () => { for (const owner of owners.splice(0)) await cleanupPersistence(owner); });

  it('denies restored history before reading fields even for the same authorized viewer', async () => {
    const f = await receiptFixture();
    assert.deepEqual(await f.service.getProvenance('saved'), { recordOid: 'saved', fields: [] });
    sinon.assert.calledOnce(f.fields.forRecord);
    const restored = Object.assign(f.target, { lifecycleOperationId: 'restore-operation' });
    await assert.rejects(f.service.getProvenance('saved'), { code: 'GENERATION_TARGET_FORBIDDEN', status: 403 });
    sinon.assert.calledOnce(f.fields.forRecord);
    assert.equal(restored.lifecycleOperationId, 'restore-operation');
  });

  it('records a saved edit without rewriting metadata and serves private durable views after removal', async () => {
    const f = await receiptFixture();
    const metadata = structuredClone(f.target.metadata);
    const result = await f.commit();
    assert.deepEqual(result, { runId: 'run', targetOid: 'saved', committed: true, provenanceCount: 1 });
    assert.deepEqual(f.target.metadata, metadata);
    sinon.assert.callOrder(f.store.claim, f.store.renew, f.fields.insertOnce, f.store.finish, f.store.remove);
    assert.deepEqual(await f.commit(), result);
    sinon.assert.calledOnce(f.fields.insertOnce);
    f.run.initiatedByUserId = 'another';
    f.binding.enabled = false;
    const history = await f.service.getProvenance('saved');
    assert.equal(history.fields[0].displayState, 'edited');
    assert.deepEqual(history.fields[0].evidence, [{ kind: 'source', label: 'Source', id: 'reference' }]);
    assert(!JSON.stringify(history).includes('sensitive'));
    assert(!Object.hasOwn(history.fields[0], 'generatedValueHash'));
    f.target.metadata.answer = 'generated';
    assert.equal((await f.service.getProvenance('saved')).fields[0].displayState, 'generated');
    f.target.metadata.answer = '';
    const review = await f.service.reviewProvenance('field');
    assert.equal(review.displayState, 'removed');
    assert.equal(review.reviewRequired, false);
    assert.equal(f.rows[0].reviewedBy, 'user');
    assert.deepEqual(await f.service.reviewProvenance('field'), review);
    assert(!Object.hasOwn(review, 'reviewedBy'));
  });

  for (const change of ['disabled', 'account', 'role', 'initiator', 'brand', 'oid', 'creator', 'type', 'deleted', 'moving',
    'edit', 'view', 'link', 'stage', 'profile', 'expired', 'artifact', 'digest', 'item', 'pointer', 'duplicate', 'unknown', 'review']) {
    it('denies invalid save before claim for ' + change, async () => {
      const f = await receiptFixture();
      switch (change) {
        case 'disabled': f.generation.enabled = false; break;
        case 'account': f.account.loginDisabled = true; break;
        case 'role': f.account.roles = []; break;
        case 'initiator': f.run.initiatedByUserId = 'other'; break;
        case 'brand': f.target.metaMetadata.brandId = 'other'; break;
        case 'oid': f.target.redboxOid = 'other'; break;
        case 'creator': f.target.metaMetadata.createdBy = 'other'; break;
        case 'type': f.target.metaMetadata.type = 'other'; break;
        case 'deleted': Object.assign(f.target, { deleted: true }); break;
        case 'moving': Object.assign(f.target, { lifecycleOperationId: 'move' }); break;
        case 'edit': f.records.hasEditAccess.returns(false); break;
        case 'view': f.records.hasViewAccess.returns(false); break;
        case 'link': f.target.metadata.project.oid = 'other'; break;
        case 'stage': f.record.workflow.stage = 'private'; break;
        case 'profile': f.run.profileVersionId = 'other'; break;
        case 'expired': f.run.artifactExpiresAt = new Date(0).toISOString(); break;
        case 'artifact': f.artifact.runId = 'other'; break;
        case 'digest': f.request.candidateDigest = 'b'.repeat(64); break;
        case 'item': f.candidate.items[0].value = 'different'; await f.encrypt(); break;
        case 'pointer': f.candidate.items[0].metadataPointer = '/private'; await f.encrypt(); break;
        case 'duplicate': f.request.appliedFieldIds.push('answer'); break;
        case 'unknown': f.request.appliedFieldIds = ['unknown']; break;
        case 'review': f.request.reviewedFieldIds = ['answer']; f.candidate.items[0].reviewRequired = false; await f.encrypt(); break;
      }
      await assert.rejects(f.commit());
      sinon.assert.notCalled(f.store.claim);
      sinon.assert.notCalled(f.fields.insertOnce);
    });
  }

  it('requires an empty relationship for a document-only target and accepts an empty subset', async () => {
    const f = await receiptFixture();
    f.run.sourceRefs = [];
    await assert.rejects(f.commit());
    f.target.metadata.project.oid = '';
    f.request.appliedFieldIds = [];
    assert.equal((await f.commit()).provenanceCount, 0);
    sinon.assert.notCalled(f.fields.insertOnce);
    assert.equal((await f.commit()).committed, true);
  });

  it('pins subsets on partial failure, checks immutable fields and keeps the first human review', async () => {
    const f = await receiptFixture();
    f.store.renew.onSecondCall().resolves(null);
    await assert.rejects(f.commit());
    assert.equal(f.run.status, 'completed');
    assert.equal(f.run.targetDescriptor.targetOid, 'saved');
    assert.equal(f.rows.length, 1);
    const started = f.run.commitStartedAt;
    await assert.rejects(f.service.commit('run', { ...f.request, appliedFieldIds: [] }));
    await assert.rejects(f.service.commit('run', { ...f.request, reviewedFieldIds: ['answer'] }));
    await assert.rejects(f.service.commit('run', { ...f.request, targetOid: 'other' }));
    Object.assign(f.rows[0], { reviewedBy: 'first', reviewedAt: started, reviewRequired: false, rationale: 'changed' });
    await assert.rejects(f.commit());
    f.rows[0].rationale = 'Explanation';
    await f.commit();
    assert.equal(f.run.commitStartedAt, started);
    assert.equal(f.rows[0].reviewedBy, 'first');
    assert.equal(f.rows.length, 1);
    await assert.rejects(f.service.commit('run', { ...f.request, appliedFieldIds: [] }));
  });

  it('recovers an expired lease but cannot finalize or release a successor', async () => {
    const f = await receiptFixture();
    Object.assign(f.run, { status: 'committing', commitToken: 'previous', commitLeaseExpiresAt: '2099-01-01T00:00:00.000Z' });
    f.run.targetDescriptor.targetOid = 'saved';
    await assert.rejects(f.commit());
    sinon.assert.notCalled(f.store.claim);
    f.run.commitLeaseExpiresAt = new Date(0).toISOString();
    f.store.finish.onFirstCall().callsFake(async () => {
      f.run.commitToken = 'successor';
      return null;
    });
    await assert.rejects(f.commit());
    assert.equal(f.run.commitToken, 'successor');
    assert.equal(f.run.status, 'committing');
    sinon.assert.notCalled(f.store.remove);
  });

  it('recognizes a lost final acknowledgement and retries cleanup at the original deadline', async () => {
    const f = await receiptFixture();
    f.run.diagnosticRetentionDays = 2;
    f.request.reviewedFieldIds = ['answer'];
    f.store.finish.onFirstCall().callsFake(async (owner, time) => {
      await f.finish(owner, time);
      throw new Error('acknowledgement lost');
    });
    f.store.replace.onFirstCall().rejects(new Error('write unavailable'));
    await assert.rejects(f.commit());
    assert.equal(f.run.status, 'committed');
    assert.equal(f.rows[0].reviewedBy, 'user');
    const deadline = new Date(Date.parse(f.run.committedAt!) + 2 * 86_400_000).toISOString();
    f.run.artifactExpiresAt = new Date(0).toISOString();
    await f.commit();
    assert.deepEqual(await f.payload(), { candidate: f.candidate });
    assert.equal(f.artifact.expiresAt, deadline);
    await f.commit();
    assert.equal(f.artifact.expiresAt, deadline);
    sinon.assert.calledOnce(f.store.finish);
  });

  it('rechecks current record access and rejects mismatched durable fields', async () => {
    const f = await receiptFixture();
    await f.commit();
    f.rows[0].brandId = 'other';
    await assert.rejects(f.service.getProvenance('saved'));
    await assert.rejects(f.service.reviewProvenance('field'));
    f.rows[0].brandId = 'brand';
    f.records.hasEditAccess.returns(false);
    await assert.rejects(f.service.reviewProvenance('field'));
    sinon.assert.notCalled(f.fields.review);
    f.records.hasEditAccess.returns(true);
    f.fields.review.callsFake(async () => {
      f.records.hasViewAccess.returns(false);
      return { ...f.rows[0], reviewedBy: 'winner', reviewedAt: new Date().toISOString(), reviewRequired: false };
    });
    await assert.rejects(f.service.reviewProvenance('field'));
    await assert.rejects(f.service.getProvenance('saved'));
  });

  for (const boundary of ['claim', 'finalize']) {
    it('preserves owner cleanup when disconnected at ' + boundary, async () => {
      const f = await receiptFixture();
      if (boundary === 'claim') f.fields.forRun.onFirstCall().callsFake(async () => { f.controller.abort(); return []; });
      else f.store.finish.onFirstCall().callsFake(async (owner, time) => {
        const row = await f.finish(owner, time);
        f.controller.abort();
        return row;
      });
      await assert.rejects(f.commit());
      assert.equal(f.run.status, boundary === 'claim' ? 'completed' : 'committed');
      assert.equal(f.store.remove.callCount, boundary === 'claim' ? 0 : 1);
    });
  }
});

describe('durable generation receipt recovery', () => {
  afterEach(async () => { for (const owner of owners.splice(0)) await cleanupPersistence(owner); });

  it('retries deletion after finalization without reloading expired sources or reapplying the receipt', async () => {
    const f = await receiptFixture();
    f.store.remove.onFirstCall().rejects(new Error('unavailable'));
    await assert.rejects(f.commit());
    assert.equal(f.run.status, 'committed');
    f.records.getMeta.withArgs('oid').rejects(new Error('source no longer accessible'));
    f.run.artifactExpiresAt = new Date(0).toISOString();
    await f.commit();
    sinon.assert.calledTwice(f.store.remove);
    sinon.assert.calledOnce(f.store.claim);
    sinon.assert.calledOnce(f.fields.insertOnce);
    f.records.hasEditAccess.returns(false);
    await assert.rejects(f.commit());
  });

  it('keeps a concurrent review and never exposes its actor', async () => {
    const f = await receiptFixture();
    await f.commit();
    const at = new Date().toISOString();
    f.fields.review.callsFake(async () => Object.assign(f.rows[0], {
      reviewRequired: false, reviewedBy: 'another', reviewedAt: at,
    }));
    const field = await f.service.reviewProvenance('field');
    assert.equal(field.reviewedAt, at);
    assert(!JSON.stringify(field).includes('another'));
    assert.equal(f.rows[0].reviewedBy, 'another');
    f.generation.enabled = false;
    await assert.rejects(f.service.reviewProvenance('field'));
    await assert.rejects(f.service.getProvenance('saved'));
    sinon.assert.calledOnce(f.fields.review);
  });

  it('stops before insertion when the grant changes during the claim', async () => {
    const f = await receiptFixture();
    f.fields.forRun.onFirstCall().callsFake(async () => { f.records.hasEditAccess.returns(false); return []; });
    await assert.rejects(f.commit());
    assert.equal(f.run.status, 'completed');
    sinon.assert.notCalled(f.fields.insertOnce);
    sinon.assert.calledOnce(f.store.finish);
  });
});

function privateCandidate<T extends { items: { evidence: object[] }[] }>(candidate: T) {
  return {
    ...candidate, diagnostics: 'sensitive',
    items: candidate.items.map(item => ({
      ...item, internal: 'sensitive',
      evidence: item.evidence.map(entry => ({ ...entry, content: 'sensitive', text: 'sensitive' })),
    })),
  };
}

describe('scoped candidate evidence and retention', () => {
  afterEach(async () => { for (const owner of owners.splice(0)) await cleanupPersistence(owner); });

  it('filters completed and committed views even while candidate cleanup needs retry', async () => {
    const f = await receiptFixture();
    f.run.diagnosticRetentionDays = 2;
    const original = (await f.payload()).candidate!;
    assert(JSON.stringify(original.items[0].evidence).includes('sensitive'));
    assert.deepEqual((await f.service.getRun('run')).result, f.candidate);
    assert.deepEqual((await f.payload()).candidate, original);
    f.store.replace.onFirstCall().rejects(new Error('unavailable'));
    await assert.rejects(f.commit());
    assert.equal(f.run.status, 'committed');
    assert(JSON.stringify((await f.payload()).candidate).includes('sensitive'));
    const view = await f.service.getRun('run');
    assert.deepEqual(view.result, f.candidate);
    assert(!JSON.stringify(view).includes('sensitive'));
    await f.commit();
    assert.deepEqual(await f.payload(), { candidate: f.candidate });
    assert(!JSON.stringify(await f.payload()).includes('sensitive'));
    assert.deepEqual((await f.service.getRun('run')).result, f.candidate);
    await f.commit();
    sinon.assert.calledTwice(f.store.replace);
  });

  it('repairs historical candidate-only evidence with the same deadline and preserves absent run IDs', async () => {
    const f = await receiptFixture();
    f.run.diagnosticRetentionDays = 2;
    await f.commit();
    const deadline = f.artifact.expiresAt;
    Reflect.deleteProperty(f.candidate, 'runId');
    Object.assign(f.artifact, await f.crypto.encrypt('brand', 'run', { candidate: privateCandidate(f.candidate) }));
    const ciphertext = f.artifact.ciphertext;
    assert.deepEqual(f.artifact.contentKinds, ['candidate']);
    assert(JSON.stringify((await f.payload()).candidate).includes('sensitive'));
    assert.deepEqual((await f.service.getRun('run')).result, f.candidate);
    f.store.replace.onSecondCall().resolves(false);
    await assert.rejects(f.commit(), { code: 'GENERATION_INVALID_STATE' });
    assert.equal(f.artifact.ciphertext, ciphertext);
    await f.commit();
    assert.deepEqual(await f.payload(), { candidate: f.candidate });
    assert.equal(f.artifact.expiresAt, deadline);
    assert.notEqual(f.artifact.ciphertext, ciphertext);
    await f.commit();
    sinon.assert.calledThrice(f.store.replace);
  });

  it('keeps generated structured values, labels, review reasons and compact knowledge references', async () => {
    const f = await receiptFixture();
    const value = { sections: [{ content: 'generated text', active: false }] };
    Object.assign(f.candidate.items[0], { value, valueHash: canonicalHash(value), label: 'Answer', reviewReasonCode: 'REVIEW',
      evidence: [{ id: 'guide', label: 'Guidance', kind: 'knowledge' }] });
    const digest = canonicalHash(f.candidate.items.map(({ fieldId, value, valueHash }) => ({ fieldId, value, valueHash })));
    f.run.candidateDigest = f.request.candidateDigest = f.candidate.candidateDigest = digest;
    f.run.diagnosticRetentionDays = 1;
    await f.encrypt();
    assert.deepEqual((await f.service.getRun('run')).result, f.candidate);
    await f.commit();
    assert.deepEqual(await f.payload(), { candidate: f.candidate });
    assert.deepEqual((await f.service.getRun('run')).result, f.candidate);
  });
});
