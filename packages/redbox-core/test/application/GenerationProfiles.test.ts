import assert from 'node:assert/strict';
import { of } from 'rxjs';
import * as sinon from 'sinon';
import type { GenerationProfileDefinition } from '@researchdatabox/sails-ng-common';
import { portalGenerationModels } from '../../src/application/portal/generationModels';
import { portalGenerationProfiles } from '../../src/application/portal/generationProfiles';
import { generationDefaults } from '../../src/config/generationDefaults';
import { canonicalHash, GenerationError } from '../../src/model/generation';
import { definePersistenceGroup } from '../../src/persistence/groupRuntime';
import type { PersistenceOwner } from '../../src/persistence/owner';
import { cleanupPersistence, initializeOwnedPersistence, persistenceStatus } from '../../src/persistence/runtime';
import { FakeGenerationProvider } from '../../src/services/generation/providers/FakeGenerationProvider';

const owners: PersistenceOwner[] = [];
const rejected = (code: string) => (error: unknown) => error instanceof GenerationError && error.code === code;
const example = { name: 'Example', source: { '/title': 'Synthetic title' }, answers: { method: 'one' } };
const output = { requestedModel: 'demo', content: JSON.stringify({ answers: {
  summary: { value: 'Result', rationale: 'Source', evidenceIds: ['E3'] },
} }) };

async function setup(brandId = 'brand') {
  const generation = generationDefaults();
  generation.enabled = true;
  const stage = (form: string, stageLabel: string, starting = true) => ({ starting, config: { form, workflow: { stageLabel } } });
  const config = { generation, reusableFormDefinitions: {}, workflow: {
    project: { first: stage('project-form', 'start') },
    plan: { draft: stage('plan-form', 'draft'), final: stage('final-form', 'final', false) },
  } };
  const owner = { config, log: { warn: sinon.stub() } } as unknown as Parameters<typeof portalGenerationProfiles>[0];
  owners.push(owner);
  const brand = { id: brandId, name: brandId + '-site' };
  const types = ['project', 'plan'].map(name => ({ name, branding: brandId }));
  const rows = ['project-form', 'plan-form', 'final-form'].map((name, index) => ({
    name, branding: brandId, configuration: { type: index ? 'plan' : 'project', label: name, hidden: 'private configuration' },
  }));
  const field = { name: 'summary', model: { class: 'TextAreaModel' }, component: { class: 'TextAreaComponent', config: { label: 'Summary', maxLength: 200 } } };
  const build = sinon.stub().callsFake(async frame => ({ componentDefinitions: [
    frame.type === 'project' ? { ...field, name: 'title' } : field,
  ] }));
  const data = { reference: {
    branding: { get: () => ({ getBrandById: () => brand }) },
    roles: { get: () => ({ getAdmin: () => ({ id: 'admin', name: 'Admin' }) }) },
    translation: { get: () => ({ t: (key: string, _context: unknown, _lang: string, name: string) => name + ':' + key }) },
    forms: { get: () => ({ listForms: () => of(rows), buildClientFormConfig: build }) },
  } } as unknown as Parameters<typeof portalGenerationProfiles>[1];
  const definition: GenerationProfileDefinition = {
    purpose: 'Plan', systemInstructions: 'Use supplied facts', targetForm: { recordType: 'plan', formName: 'plan-form' },
    sourceSlots: [{ id: 'source', recordType: 'project', allowedPaths: ['/title'], maxBytes: 512 }],
    targetFields: [{ id: 'summary', label: 'Summary', metadataPointer: '/summary', operation: 'fill', grounding: 'sourceRequired',
      expectedComponentClasses: ['TextAreaComponent'], output: { kind: 'string', maxLength: 200 }, knowledgeTags: ['topic'] }],
    questions: [{ id: 'method', labelKey: 'method', required: true, type: 'enum', options: [{ value: 'one', labelKey: 'choice' }] }],
    modelDeploymentId: 'model', knowledgeCollectionVersionIds: ['guidance'],
    contextLimits: { totalBytes: 4096, maxKnowledgeChunks: 2, maxChunkBytes: 1024 }, fixtureTests: [structuredClone(example)],
  };
  const profile = { id: 'profile', key: 'plan', name: 'Plan', enabled: true, brandId };
  const version = { id: 'version', brandId, profileId: profile.id, version: 1, definition, status: 'draft',
    createdBy: 'a'.repeat(24), contentHash: canonicalHash(definition), internal: 'private state' };
  const profiles = {
    byKey: sinon.stub().resolves(profile), profile: sinon.stub().resolves(profile), profiles: sinon.stub().resolves([profile]),
    version: sinon.stub().resolves(version), versions: sinon.stub().resolves([version]), bindings: sinon.stub().resolves([]),
    edit: sinon.stub().callsFake(async (saved, next, check) => { await check(); return { ...saved, definition: next }; }),
    publish: sinon.stub().callsFake(async (saved, _actor, check) => { await check(); saved.status = 'published'; return saved; }),
    copy: sinon.stub().callsFake(async (saved, _actor, check) => { await check(); return { ...saved, status: 'draft', version: 2 }; }),
    retire: sinon.stub().resolves({ ...version, status: 'retired' }), remove: sinon.stub().resolves(), discard: sinon.stub().resolves(),
    create: sinon.stub().callsFake(async (_brand, fields, _definition, _actor, check) => {
      await check();
      return { profile: { ...profile, ...fields }, version };
    }),
  };
  const connection = { brandId, id: 'connection', adapterId: 'fake', enabled: true, key: 'demo', name: 'Provider',
    endpoint: 'https://fake.invalid/v1', authStrategy: 'none', timeoutMs: 1000, dataPolicy: { hidden: 'private' } };
  const deployment = { brandId, id: 'model', modelId: 'demo', status: 'published', connectionId: 'connection', key: 'demo', name: 'Demo', version: 1 };
  const modelStore = { deployments: sinon.stub().resolves([deployment]), deployment: sinon.stub().resolves(deployment),
    connection: sinon.stub().resolves(connection) };
  const guidance = { brandId, id: 'guidance', collectionId: 'collection', status: 'published', version: 1 };
  const knowledge = {
    collections: sinon.stub().resolves([{ brandId, id: 'collection', name: 'Guidance' }]),
    publishedForCollection: sinon.stub().resolves([guidance]), published: sinon.stub().resolves([guidance]),
    documents: sinon.stub().resolves([{ brandId, id: 'doc', collectionVersionId: 'guidance', title: 'Policy', authority: 'binding' }]),
    chunks: sinon.stub().resolves([{ brandId, collectionVersionId: 'guidance', documentId: 'doc', chunkKey: 'policy',
      content: 'Synthetic guidance', contentHash: 'hash', tags: ['topic'] }]),
  };
  const runs = { profileUsage: sinon.stub().resolves(0) };
  const identity = { one: sinon.stub().resolves({ id: version.createdBy, name: 'Author', roles: [{ branding: brandId }] }) };
  const reference = { recordTypes: { listForBrand: sinon.stub().resolves(types) } };
  initializeOwnedPersistence(owner);
  for (const [name, repo] of Object.entries({ 'generation-profile': profiles, 'generation-model': modelStore,
    'generation-run': runs, knowledge, identity, reference }))
    await definePersistenceGroup<object, PersistenceOwner>(name, async () => repo).initializeOwned(owner);
  const invoke = sinon.stub().resolves(output);
  const models = portalGenerationModels(owner, data, {}, () => Object.assign(new FakeGenerationProvider(), { invoke }));
  const factory = portalGenerationProfiles(owner, data, models);
  const service = factory(brandId);
  const save = () => service.save(brandId, version.id, { name: 'Plan', expectedContentHash: version.contentHash, definition }, 'actor');
  const publish = () => service.publish(brandId, version.id, { expectedContentHash: version.contentHash }, 'actor');
  return { owner, config, generation, field, rows, build, version, profiles, runs, deployment, modelStore, models, knowledge,
    factory, service, definition, invoke, save, publish, identity };
}

describe('native generation profile administration', () => {
  afterEach(async () => {
    for (const owner of owners.splice(0)) await cleanupPersistence(owner);
  });

  it('projects effective forms, stages, actor labels and guidance without private rows', async () => {
    const f = await setup();
    const view = await f.service.overview('brand');
    assert.equal(view.forms[1].label, 'brand-site:plan-form · brand-site:draft');
    assert.equal(view.forms[1].fields[0].pointer, '/summary');
    assert.equal(view.profiles[0].versions[0].createdByName, 'Author');
    assert.deepEqual(view.guidance[0].topics, ['topic']);
    assert(!JSON.stringify(view).includes('private'));
    const args = f.build.firstCall.args;
    assert.notEqual(args[0], f.rows[0].configuration);
    assert.equal(args[1], 'edit');
    assert.deepEqual(args[2], ['Admin', 'Researcher', 'Librarians']);
    assert.equal(args[4], f.config.reusableFormDefinitions);
    assert.equal(args[7].user.roles[0].id, 'admin');
    assert.equal(args[9], true);
    f.identity.one.resolves({ id: f.version.createdBy, name: 'Foreign', roles: [{ branding: 'other' }] });
    assert.equal((await f.service.overview('brand')).profiles[0].versions[0].createdByName, 'brand-site:ai-profiles-actor-admin');
  });

  it('keeps disabled overview readable and isolates brands, owners and foreign versions', async () => {
    const f = await setup(), other = await setup('other');
    f.generation.enabled = false;
    assert.equal((await f.service.overview('brand')).enabled, false);
    await assert.rejects(f.save(), rejected('GENERATION_NOT_CONFIGURED'));
    await assert.rejects(f.service.overview('other'), rejected('GENERATION_SOURCE_FORBIDDEN'));
    sinon.assert.notCalled(other.profiles.profiles);
    other.profiles.version.resolves(f.version);
    await assert.rejects(other.save(), rejected('GENERATION_ACTION_NOT_AVAILABLE'));
    sinon.assert.notCalled(other.profiles.edit);
    f.rows[0].branding = 'other';
    await assert.rejects(f.service.catalog('brand'), rejected('GENERATION_SOURCE_FORBIDDEN'));
  });

  it('returns translated draft warnings and blocks changed form publication and stale writes', async () => {
    const f = await setup();
    f.field.component.config.maxLength = 10;
    assert((await f.save()).problems.some(problem => problem.messageKey === 'ai-profiles-problem-field-changed'));
    await assert.rejects(f.publish(), rejected('GENERATION_PROFILE_INVALID'));
    await assert.rejects(f.service.save('brand', 'version', { name: 'Plan', definition: f.definition, expectedContentHash: 'old' }, 'actor'),
      rejected('GENERATION_TARGET_CONFLICT'));
    sinon.assert.calledOnce(f.profiles.edit);
    sinon.assert.notCalled(f.profiles.publish);
  });

  it('round-trips editor document settings and rejects unexpected or excessive nested settings', async () => {
    const f = await setup();
    const catalog = await f.service.catalog('brand');
    assert.deepEqual(Object.keys(catalog.limits.documents).sort(), ['formats', 'maxFileBytes', 'maxFiles', 'maxTextBytes']);
    f.definition.documentSources = structuredClone(catalog.limits.documents);
    assert.deepEqual((await f.save()).problems, []);
    Object.assign(f.definition.targetFields[0].output, { unknown: 'extra' });
    await assert.rejects(f.save(), rejected('GENERATION_REQUEST_INVALID'));
    let nested: object = {};
    for (let i = 0; i < 70; i++) nested = { nested };
    Object.assign(f.definition, { nested });
    await assert.rejects(f.save(), rejected('GENERATION_REQUEST_INVALID'));
    sinon.assert.calledOnce(f.profiles.edit);
  });

  it('rechecks model claims during edit and retirement during publication', async () => {
    const f = await setup();
    f.modelStore.deployment.onSecondCall().resolves({ ...f.deployment, status: 'deleting' });
    await assert.rejects(f.save(), rejected('GENERATION_TARGET_CONFLICT'));
    f.modelStore.deployment.resetHistory();
    f.modelStore.deployment.onSecondCall().resolves({ ...f.deployment, status: 'retired' });
    await assert.rejects(f.publish(), rejected('GENERATION_TARGET_CONFLICT'));
    assert.equal(f.version.status, 'draft');
  });

  it('respects draft uniqueness, usage, immutable publication, duplication, discard and retirement', async () => {
    const f = await setup();
    await assert.rejects(f.service.newVersion('brand', 'version', 'actor'), rejected('GENERATION_INVALID_STATE'));
    f.runs.profileUsage.resolves(1);
    assert.equal((await f.service.remove('brand', 'plan')).deleted, false);
    assert.equal((await f.service.discard('brand', 'version')).deleted, false);
    sinon.assert.notCalled(f.profiles.remove);
    f.runs.profileUsage.resolves(0);
    assert.equal((await f.service.duplicate('brand', 'plan', { name: 'Copy' }, 'actor')).name, 'Copy');
    assert.equal((await f.service.create('brand', { name: 'New', targetFormName: 'plan-form', sourceRecordType: 'project' }, 'actor')).name, 'New');
    assert.equal((await f.publish()).status, 'published');
    assert.equal((await f.service.newVersion('brand', 'version', 'actor')).version, 2);
    assert.equal((await f.service.remove('brand', 'plan')).hasPublished, true);
    await assert.rejects(f.save(), rejected('GENERATION_TARGET_CONFLICT'));
    assert.equal((await f.service.retire('brand', 'version', 'actor')).status, 'retired');
  });

  it('builds real evidence aliases, translated options and pinned guidance with shared model cooldown', async () => {
    const f = await setup();
    const [result] = await f.service.runTests('brand', 'version', 'actor');
    assert(result.passed);
    assert.equal(result.fields[0].value, 'Result');
    const request = f.invoke.firstCall.args[0];
    const evidence = JSON.parse(request.messages.at(-1).content.split('\n')[1]);
    assert.equal(evidence.reviewedAnswers[0].selectedOptions[0].label, 'brand-site:choice');
    assert.equal(evidence.approvedKnowledge[0].content, 'Synthetic guidance');
    assert.equal(evidence.projectFacts[0].id, 'E3');
    assert(request.responseSchema.properties.answers);
    sinon.assert.notCalled(f.runs.profileUsage);
    await assert.rejects(f.models('brand').tryPrompt('brand', 'actor', { mode: 'text', prompt: 'sample',
      draft: { name: 'Model', connectionId: 'connection', modelId: 'demo' } }), rejected('GENERATION_RATE_LIMITED'));
    f.invoke.resolves({ ...output, content: '{"answers":{"summary":{"value":"private","evidenceIds":["bad"],"rationale":""}}}' });
    const failed = await f.service.runTests('brand', 'version', 'second');
    assert.equal(failed[0].fields[0].errorKey, 'ai-profiles-test-rule-failed');
    assert(!JSON.stringify(failed).includes('private'));
  });

  it('bounds fixture count, bytes and answers and skips document-only tests', async () => {
    const f = await setup();
    const run = () => f.service.runTests('brand', 'version', 'actor');
    f.definition.fixtureTests = Array(6).fill(example);
    await assert.rejects(run(), rejected('GENERATION_REQUEST_INVALID'));
    f.definition.fixtureTests = [{ ...example, source: { '/title': 'x'.repeat(513) } }];
    await assert.rejects(run(), rejected('GENERATION_REQUEST_INVALID'));
    f.definition.fixtureTests = [{ ...example, answers: { method: 'unknown' } }];
    await assert.rejects(run(), rejected('GENERATION_REQUEST_INVALID'));
    f.definition.sourceSlots = [];
    f.definition.documentSources = { formats: ['txt'], maxFiles: 1, maxFileBytes: 100, maxTextBytes: 100 };
    assert.equal((await run())[0].fields[0].errorKey, 'ai-profiles-test-documents-unavailable');
    sinon.assert.notCalled(f.invoke);
  });

  it('keeps a timed-out synthetic provider admitted until it settles during shutdown', async () => {
    const f = await setup();
    const late = Promise.withResolvers<typeof output>();
    f.generation.provider.timeoutMs = 25;
    f.invoke.returns(late.promise);
    await assert.rejects(f.service.runTests('brand', 'version', 'actor'), rejected('GENERATION_PROVIDER_TIMEOUT'));
    assert(f.invoke.firstCall.args[1].aborted);
    const closing = cleanupPersistence(f.owner);
    assert(persistenceStatus(f.owner).operations > 0);
    late.resolve(output);
    await closing;
    assert.equal(persistenceStatus(f.owner).operations, 0);
  });
});

import { GenerationProfiles } from '../../src/services/generation/GenerationProfiles';

describe('generation profile administration boundaries', () => {
  afterEach(async () => {
    for (const owner of owners.splice(0)) await cleanupPersistence(owner);
  });

  for (const limit of [0, -1, 1.5, 201]) {
    it(`saves a row warning and blocks publication and trials for length ${limit}`, async () => {
      const f = await setup();
      f.definition.targetFields[0].maxLength = limit;
      const { problems } = await f.save();
      sinon.assert.calledOnce(f.profiles.edit);
      assert(problems.some(p => p.section === 'fields' && p.row === 'summary' && p.messageKey === 'ai-profiles-problem-length'));
      if (limit > 200) assert(problems.some(p => p.messageKey === 'ai-profiles-problem-field-changed'));
      await assert.rejects(f.publish(), rejected('GENERATION_PROFILE_INVALID'));
      await assert.rejects(f.service.runTests('brand', 'version', 'actor'), rejected('GENERATION_PROFILE_INVALID'));
      sinon.assert.notCalled(f.profiles.publish);
      sinon.assert.notCalled(f.invoke);
    });
  }

  it('rejects invalid overrides in direct lifecycle writes before touching the model or saving', async () => {
    const f = await setup();
    const profiles = new GenerationProfiles({
      config: () => f.generation, profileStore: () => f.profiles, models: () => f.modelStore, knowledgeStore: () => f.knowledge,
    } as unknown as ConstructorParameters<typeof GenerationProfiles>[0]);
    for (const limit of [0, -1, 1.5]) {
      f.definition.targetFields[0].maxLength = limit;
      await assert.rejects(profiles.updateDraft('brand', 'version', f.definition), rejected('GENERATION_PROFILE_INVALID'));
      await assert.rejects(profiles.publish('brand', 'version', 'actor'), rejected('GENERATION_PROFILE_INVALID'));
    }
    sinon.assert.notCalled(f.modelStore.deployment);
    sinon.assert.notCalled(f.profiles.edit);
    sinon.assert.notCalled(f.profiles.publish);
  });

  it('allows the output default and narrower or equal positive editor overrides', async () => {
    const f = await setup();
    assert.deepEqual((await f.save()).problems, []);
    f.definition.targetFields[0].maxLength = 200;
    assert.deepEqual((await f.save()).problems, []);
    f.definition.targetFields[0].maxLength = 50;
    f.field.component.config.maxLength = 100;
    assert.deepEqual((await f.save()).problems, []);
    await f.publish();
    sinon.assert.calledOnce(f.profiles.publish);
  });

  it('never reads an empty fixture key for missing or empty prefill expressions', async () => {
    const f = await setup();
    f.definition.fixtureTests = [{ name: 'No default', source: { '': 'one' }, answers: {} }];
    const run = () => f.service.runTests('brand', 'version', 'actor');
    await assert.rejects(run(), rejected('GENERATION_REQUEST_INVALID'));
    f.definition.questions[0].sourceDefaultExpression = '';
    await assert.rejects(run(), rejected('GENERATION_REQUEST_INVALID'));
    sinon.assert.notCalled(f.invoke);
    f.definition.questions[0].required = false;
    f.definition.fixtureTests[0].source = { '': 'hidden fixture value' };
    await run();
    const message = f.invoke.firstCall.args[0].messages.at(-1).content;
    assert(!message.includes('hidden fixture value'));
    assert.equal(JSON.parse(message.split('\n')[1]).reviewedAnswers[0].value, null);
  });

  it('uses an allowed default only when an own answer is absent', async () => {
    const f = await setup();
    f.definition.questions = [{ id: 'approved', type: 'boolean', label: 'Approved', required: false, sourceDefaultExpression: '/title' }];
    f.definition.fixtureTests = [
      { name: 'Default', source: { '/title': true }, answers: {} },
      { name: 'False', source: { '/title': true }, answers: { approved: false } },
      { name: 'Null', source: { '/title': true }, answers: { approved: null } },
    ];
    await f.service.runTests('brand', 'version', 'actor');
    const values = f.invoke.getCalls().map(call => JSON.parse(call.args[0].messages.at(-1).content.split('\n')[1]).reviewedAnswers[0].value);
    assert.deepEqual(values, [true, false, null]);
  });

  it('enforces distinct save and publication hash bounds before lookup and retains conflicts', async () => {
    const f = await setup();
    const publish = (length: number) => f.service.publish('brand', 'version', { expectedContentHash: 'x'.repeat(length) }, 'actor');
    await assert.rejects(publish(201), rejected('GENERATION_REQUEST_INVALID'));
    await assert.rejects(f.service.save('brand', 'version', {
      name: 'Plan', definition: f.definition, expectedContentHash: 'x'.repeat(101),
    }, 'actor'), rejected('GENERATION_REQUEST_INVALID'));
    sinon.assert.notCalled(f.profiles.version);
    await assert.rejects(publish(200), rejected('GENERATION_TARGET_CONFLICT'));
    sinon.assert.calledOnce(f.profiles.version);
    await f.publish();
    sinon.assert.calledOnce(f.profiles.publish);
  });
});
