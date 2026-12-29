import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { of } from 'rxjs';
import * as sinon from 'sinon';
import { ApplicationRuntime } from '../../src/application/Application';
import { portalGenerationBootstrap } from '../../src/application/portal/generationBootstrap';
import { portalGenerationExpiry } from '../../src/application/portal/generationExpiry';
import { portalGenerationModels } from '../../src/application/portal/generationModels';
import { generationDefaults } from '../../src/config/generationDefaults';
import { canonicalHash } from '../../src/model/generation';
import type { GenerationModelConnectionAttributes, GenerationModelDeploymentAttributes } from '../../src/model/generation/GenerationModels';
import type { GenerationProfileAttributes, GenerationProfileVersionAttributes } from '../../src/model/generation/GenerationProfiles';
import type { KnowledgeCollectionAttributes, KnowledgeCollectionVersionAttributes } from '../../src/model/generation/Knowledge';
import { definePersistenceGroup } from '../../src/persistence/groupRuntime';
import type { PersistenceOwner } from '../../src/persistence/owner';
import { persistenceStatus } from '../../src/persistence/runtime';
import { FakeGenerationProvider } from '../../src/services/generation/providers/FakeGenerationProvider';

const apps: ApplicationRuntime[] = [];
const directory = path.resolve(__dirname, '../../../../support/resources/development/bootstrap-data/generation');
function shipped() {
  return Object.fromEntries(readdirSync(directory).map(name => [name, readFileSync(path.join(directory, name), 'utf8')]));
}
const connectionFile = '10-demo-fake-connection.json';
const modelFile = '20-demo-fake-deployment.json';
const guideFile = '30-fictional-rdmp-guidance.json';
const profileFile = '40-research-activity-rdmp-profile.json';
const bindingFile = '50-research-activity-rdmp-binding.json';
const documentFile = 'fictional-rdmp-guidance.md';
function demo() {
  const files = shipped();
  delete files['11-demo-bedrock-connection.json'];
  delete files['21-demo-bedrock-deployment.json'];
  return files;
}

function setup(files: Record<string, string> = {}, brandId = 'brand', form?: ControlledForm) {
  const events: string[] = [];
  const generation = generationDefaults();
  generation.enabled = true;
  const roles = ['Researcher', 'Librarians', 'Admin'];
  const stage = (form: string) => ({ draft: { starting: true, config: {
    workflow: { stage: 'draft' }, authorization: { editRoles: roles }, form,
  } } });
  const config = { generation, bootstrap: { bootstrapDataPath: 'custom' }, reusableFormDefinitions: {},
    workflow: { demoRdmp: stage('demoRdmp-1.0-draft'), researchActivity: stage('activity') } };
  const warn = sinon.spy();
  const owner = { config, log: { warn } } as unknown as Parameters<typeof portalGenerationBootstrap>[0];
  const brand = { id: brandId, name: 'site' };
  const getDefault = sinon.stub().returns(brand);
  const getRole = sinon.stub().callsFake((_brand, name) => ({ id: brandId + '-' + name, name, branding: brandId }));
  const getFormByName = sinon.stub().callsFake((name, _edit, id) => {
    const fields = JSON.parse(files[profileFile]).definition.targetFields;
    const components = fields.map((field: { metadataPointer: string; expectedComponentClasses: string[]; output: { values?: string[] } }) =>
      ({ name: field.metadataPointer.slice(1), model: { class: 'TextAreaModel' }, component: { class: field.expectedComponentClasses[0],
        config: { options: field.output.values?.map(value => ({ value })) } } }));
    components.push({ name: 'researchActivity', model: { class: 'RecordSelectorModel' }, component: { class: 'RecordSelectorComponent' } });
    return of({ name, branding: id, configuration: { name, type: 'demoRdmp', componentDefinitions: form ? form.components(components) : components } });
  });
  const data = { reference: {
    branding: { get: () => ({ getDefault }) }, roles: { get: () => ({ getRole }) },
    forms: { get: () => ({ getFormByName, buildClientFormConfig: form?.build ?? (async (frame: unknown) => frame) }) },
  } } as unknown as Parameters<typeof portalGenerationBootstrap>[1];
  const list = sinon.stub().callsFake(async () => { events.push('list'); return Object.keys(files).reverse(); });
  const read = sinon.stub().callsFake(async (_root, name) => files[name]);
  let connection: GenerationModelConnectionAttributes | undefined;
  let deployment: GenerationModelDeploymentAttributes | undefined;
  let profile: GenerationProfileAttributes | undefined;
  let version: GenerationProfileVersionAttributes | undefined;
  let collection: KnowledgeCollectionAttributes | undefined;
  const versions: KnowledgeCollectionVersionAttributes[] = [];
  const models = {
    provider: sinon.stub().callsFake(async (_id, key) => connection?.key === key ? connection : undefined), connection: async () => connection,
    createConnection: sinon.stub().callsFake(async fields => {
      events.push('connection');
      return connection = { ...fields, id: 'connection' };
    }),
    deployments: async (_id: string, filter: { key: string }) => deployment && deployment.key === filter.key ? [deployment] : [], deployment: async () => deployment,
    createDeployment: sinon.stub().callsFake(async fields => {
      events.push('deployment');
      return deployment = { ...fields, id: 'model', contentHash: canonicalHash(fields) };
    }),
    publish: sinon.stub().callsFake(async row => {
      events.push('publish-model');
      return deployment = { ...row, status: 'published' };
    }),
  };
  const knowledge = {
    collections: async () => collection ? [structuredClone(collection)] : [],
    createCollection: sinon.stub().callsFake(async (id, fields) => {
      events.push('knowledge');
      return collection = { ...fields, id: 'collection', brandId: id, enabled: true };
    }),
    createVersion: sinon.stub().callsFake(async (id, collectionId, manifest, _actor, retrievalStrategy) =>
      ({ id: 'guide-' + versions.length, collectionId, brandId: id, manifest, retrievalStrategy, status: 'draft' })),
    publishedForCollection: async () => versions,
    published: async (_brand: string, ids: string[]) => versions.filter(v => ids.includes(v.id)),
    publish: sinon.stub().callsFake(async (_id, versionId, prepared, _actor, selection) => {
      assert.deepEqual(selection, collection);
      let saved = versions.find(row => row.id === versionId);
      if (!saved) {
        const draft = await knowledge.createVersion.lastCall.returnValue;
        const documents = prepared.map((row: { input: unknown }) => row.input);
        saved = { ...draft, status: 'published', contentHash: canonicalHash({ manifest: draft.manifest, documents }) };
        versions.push(saved!);
      }
      collection!.publishedVersionId = versionId;
      events.push('select-' + versionId);
      return saved;
    }),
  };
  const profiles = {
    byKey: async () => profile, profile: async () => profile, version: async () => version,
    create: sinon.stub().callsFake(async (id, fields, definition, _actor, check) => {
      await check();
      events.push('profile');
      profile = { ...fields, id: 'profile', brandId: id, enabled: true };
      version = { id: 'version', profileId: 'profile', definition, brandId: id, version: 1, schemaVersion: 1,
        contentHash: canonicalHash(definition), status: 'draft', createdBy: 'bootstrap-data' };
      return { profile, version };
    }),
    publish: sinon.stub().callsFake(async (saved, _actor, check) => {
      await check();
      profile!.publishedVersionId = saved.id;
      return version = { ...saved, status: 'published' };
    }),
    saveBinding: sinon.stub().callsFake(async () => { events.push('binding'); }),
  };
  const healthCheck = sinon.stub().callsFake(async () => {
    events.push('health');
    return { ok: true, capabilities: { structuredOutput: true, nonStreaming: true, textInput: true } };
  });
  const provide = sinon.stub().callsFake(() => Object.assign(new FakeGenerationProvider(), { healthCheck }));
  const factory = portalGenerationModels(owner, data, {}, provide);
  const run = portalGenerationBootstrap(owner, data, factory, '/app', { list, read });
  const step = (name: string) => async () => { events.push(name); };
  const app = new ApplicationRuntime(owner, [{ name: 'consumer', create: () => ({
    initialize: step('initialize'), activate: step('activate'), close: step('close'),
  }) }], {
    preparePersistence: async () => {
      for (const [name, repository] of Object.entries({ 'generation-model': models, 'generation-profile': profiles, knowledge,
        'generation-run': { repairRetention: step('retention') } }))
        await definePersistenceGroup<object, PersistenceOwner>(name, async () => repository).initializeOwned(owner);
    },
    coreBootstrap: [{ name: 'reference', run: step('reference') }],
    postBootstrap: [{ name: 'generation-retention', run: portalGenerationExpiry(owner).bootstrap }, { name: 'generation-bootstrap', run }],
  });
  apps.push(app);
  return { app, owner, warn, getDefault, getRole, getFormByName, files, list, read, run, events, config, generation, healthCheck, provide,
    models, knowledge, profiles, versions, rows: () => ({ connection, deployment, profile, version, collection }) };
}

describe('owned generation bootstrap', () => {
  afterEach(async () => {
    for (const app of apps.splice(0)) await app.stop();
  });

  for (const gate of ['generation', 'bootstrap']) {
    it('does not read files, brand or providers with disabled ' + gate, async () => {
      const f = setup();
      if (gate === 'generation') f.generation.enabled = false;
      else f.generation.bootstrap.enabled = false;
      await f.app.initialize();
      for (const stub of [f.list, f.read, f.getDefault, f.provide, f.models.provider]) sinon.assert.notCalled(stub);
    });
  }

  it('uses the configured absolute directory and tolerates only missing directories', async () => {
    const f = setup();
    f.generation.bootstrap.directory = '/chosen';
    f.list.rejects(Object.assign(new Error('private'), { code: 'ENOENT' }));
    await f.app.initialize();
    sinon.assert.calledOnceWithExactly(f.list, '/chosen');
    sinon.assert.notCalled(f.warn);
    const bad = setup();
    bad.list.rejects(new Error('private filesystem'));
    await assert.rejects(bad.app.initialize(), { message: 'Generation bootstrap unavailable' });
    assert.equal(bad.app.status().failure?.stage, 'postBootstrap:generation-bootstrap');
    assert.equal(bad.events.at(-1), 'close');
    assert(!persistenceStatus(bad.owner).ready);
  });

  it('orders the shipped fake, knowledge, profile and binding after repair, once per owner', async () => {
    const f = setup(shipped());
    sinon.assert.notCalled(f.list);
    const init = f.app.initialize();
    assert.equal(f.app.initialize(), init);
    await init;
    await f.app.activate();
    sinon.assert.calledOnceWithExactly(f.list, '/app/custom/generation');
    assert.deepEqual(f.events, ['initialize', 'reference', 'retention', 'list', 'connection', 'deployment', 'health',
      'publish-model', 'knowledge', 'select-guide-0', 'profile', 'binding', 'activate']);
    assert.equal(f.rows().connection?.endpoint, 'https://fake.invalid/v1');
    assert.deepEqual(f.rows().deployment?.parameters?.fixtureResponse, JSON.parse(f.files[modelFile]).parameters.fixtureResponse);
    assert.equal(f.rows().version?.definition.modelDeploymentId, 'model');
    assert.deepEqual(f.rows().version?.definition.knowledgeCollectionVersionIds, ['guide-0']);
    assert.equal(f.knowledge.publish.firstCall.args[2][0].input.content, f.files[documentFile]);
    assert.equal(f.profiles.saveBinding.firstCall.args[2], 'version');
    assert.equal(f.profiles.saveBinding.firstCall.args[3], true);
    sinon.assert.calledTwice(f.warn);
    const other = setup(demo(), 'other');
    await other.app.initialize();
    assert.equal(other.rows().deployment?.brandId, 'other');
    assert.equal(f.rows().deployment?.brandId, 'brand');
    await f.app.stop();
    assert(!persistenceStatus(f.owner).ready && persistenceStatus(other.owner).ready);
  });

  it('keeps edited providers, retired models and administrator profile pins on restart', async () => {
    const f = setup(demo());
    await f.app.initialize();
    Object.assign(f.rows().connection!, { name: 'Admin', enabled: false });
    f.rows().deployment!.status = 'retired';
    f.rows().version!.definition.purpose = 'Edited';
    const before = structuredClone(f.rows());
    await f.run();
    assert.deepEqual(f.rows(), before);
    sinon.assert.calledOnce(f.profiles.create);
    sinon.assert.calledOnce(f.healthCheck);
    sinon.assert.calledOnce(f.knowledge.publish);
    sinon.assert.calledOnce(f.models.createConnection);
    sinon.assert.calledOnce(f.models.createDeployment);
  });

  it('restores prior immutable guidance before publishing a newly supplied profile', async () => {
    const files = demo();
    const profile = files[profileFile];
    delete files[profileFile];
    delete files[bindingFile];
    const f = setup(files);
    await f.app.initialize();
    const original = files[documentFile];
    files[documentFile] = 'New text';
    await f.run();
    assert.equal(f.rows().collection?.publishedVersionId, 'guide-1');
    files[documentFile] = original;
    files[profileFile] = profile;
    await f.run();
    assert.equal(f.versions.length, 2);
    assert.deepEqual(f.rows().version?.definition.knowledgeCollectionVersionIds, ['guide-0']);
    assert.deepEqual(f.events.slice(-2), ['select-guide-0', 'profile']);
    sinon.assert.notCalled(f.warn);
  });

  it('does not pin stale guidance after a failed selection or a missing document', async () => {
    const files = demo();
    const profile = files[profileFile];
    delete files[profileFile];
    const f = setup(files);
    await f.app.initialize();
    files[profileFile] = profile;
    files[documentFile] = 'changed';
    f.knowledge.publish.rejects(new Error('private driver'));
    await f.run();
    files[guideFile] = files[guideFile].replace(documentFile, '../private.md');
    await f.run();
    sinon.assert.notCalled(f.profiles.create);
    assert(!JSON.stringify(f.warn.args).includes('private'));
  });

  it('skips malformed and unsafe items without logging paths, payloads or exception details', async () => {
    const connection = JSON.parse(demo()[connectionFile]);
    const f = setup({ 'private.json': '{private', 'one.json': JSON.stringify({ ...connection, token: 'private' }),
      'two.json': JSON.stringify({ ...connection, endpoint: 'https://fake.invalid/v1?private' }),
      'three.json': JSON.stringify({ ...connection, nonSecretHeaders: { Authorization: 'private' } }),
      'four.json': JSON.stringify({ ...connection, dataPolicy: { apiKey: 'private' } }),
      'five.json': JSON.stringify({ ...connection, key: 'Mixed_Case' }) });
    await f.app.initialize();
    assert.equal(f.warn.callCount, 5);
    assert(!JSON.stringify(f.warn.args).includes('private'));
    sinon.assert.calledOnce(f.models.createConnection);
    assert.equal(f.rows().connection?.key, 'mixed-case');
  });

  for (const invalid of ['role', 'form', 'source', 'copy', 'workflow']) {
    it('rejects an invalid binding ' + invalid, async () => {
      const f = setup(demo());
      const binding = JSON.parse(f.files[bindingFile]);
      if (invalid === 'role') f.getRole.returns(undefined);
      if (invalid === 'form') f.getFormByName.returns(of(null));
      if (invalid === 'source') binding.sourceRelationship.sourceSlotId = 'missing';
      if (invalid === 'copy') binding.sourceValueMappings = [{ sourceMetadataPointer: '/title', targetMetadataPointer: '/title' }];
      if (invalid === 'workflow') binding.targetStartingWorkflowStage = 'missing';
      f.files[bindingFile] = JSON.stringify(binding);
      await f.app.initialize();
      sinon.assert.calledOnce(f.profiles.publish);
      sinon.assert.notCalled(f.profiles.saveBinding);
      sinon.assert.calledOnce(f.warn);
    });
  }

  for (const invalid of ['date', 'authority', 'chunk', 'missing', 'duplicate']) {
    it('checks knowledge before writing any rows for invalid ' + invalid, async () => {
      const f = setup(demo());
      const guide = JSON.parse(f.files[guideFile]);
      const doc = guide.documents[0];
      if (invalid === 'date') doc.effectiveFrom = 'invalid';
      if (invalid === 'authority') doc.authority = 'unknown';
      if (invalid === 'chunk') { f.generation.context.maxChunkBytes = 1; f.files[documentFile] = '🙂'; }
      if (invalid === 'missing') delete f.files[documentFile];
      if (invalid === 'duplicate') guide.documents.push(doc);
      f.files[guideFile] = JSON.stringify(guide);
      await f.app.initialize();
      sinon.assert.notCalled(f.knowledge.createCollection);
      sinon.assert.notCalled(f.profiles.create);
      sinon.assert.notCalled(f.profiles.saveBinding);
    });
  }

  it('detects a changed knowledge selection during profile creation', async () => {
    const f = setup(demo());
    f.profiles.create.callsFake(async () => {
      f.rows().collection!.selectionId = 'changed';
      return { version: { id: 'unpublished' } };
    });
    await f.app.initialize();
    sinon.assert.calledOnce(f.profiles.create);
    sinon.assert.notCalled(f.profiles.publish);
    sinon.assert.notCalled(f.profiles.saveBinding);
  });

  it('keeps a failed health check private and leaves the model draft alone on restart', async () => {
    const f = setup(demo());
    f.healthCheck.rejects(new Error('private failure'));
    await f.app.initialize();
    await f.run();
    sinon.assert.calledOnce(f.healthCheck);
    sinon.assert.notCalled(f.models.publish);
    sinon.assert.notCalled(f.profiles.create);
    assert.equal(f.rows().deployment?.status, 'draft');
    assert(!JSON.stringify(f.warn.args).includes('private'));
  });

  it('waits for late provider settlement during teardown without publishing or exposing errors', async () => {
    const f = setup(demo());
    f.generation.provider.timeoutMs = 20;
    f.files[connectionFile] = JSON.stringify({ ...JSON.parse(f.files[connectionFile]), timeoutMs: 20 });
    const late = Promise.withResolvers<void>();
    f.healthCheck.returns(late.promise);
    await f.app.initialize();
    sinon.assert.calledOnce(f.healthCheck);
    sinon.assert.notCalled(f.models.publish);
    assert(persistenceStatus(f.owner).operations > 0);
    const stopping = f.app.stop();
    late.reject(new Error('private provider'));
    await stopping;
    assert.equal(persistenceStatus(f.owner).operations, 0);
    assert(!JSON.stringify(f.warn.args).includes('private'));
  });
});

type Component = { name: string; [key: string]: unknown };
type ControlledForm = {
  components(fields: Component[]): Component[];
  build?(frame: { componentDefinitions: Component[] }, mode: string, roles: string[], metadata: unknown, reusable: unknown,
    brand: string, variables: unknown, access: import('../../src/forms/Forms').FormRecordAccessContext,
    preserve: boolean, suppress: boolean, options: { hydrateVocabulary: boolean }): Promise<unknown>;
};

describe('generation bootstrap profile and form safeguards', () => {
  afterEach(async () => {
    for (const app of apps.splice(0)) await app.stop();
  });

  for (const invalid of ['missing', 'unknown', 'scalar tags', 'mixed tags']) {
    it('rejects ' + invalid + ' on a later target before creating a profile', async () => {
      const files = demo();
      const profile = JSON.parse(files[profileFile]);
      const field = profile.definition.targetFields.at(-1);
      if (invalid === 'missing') delete field.grounding;
      if (invalid === 'unknown') field.grounding = 'private-mode';
      if (invalid === 'scalar tags') field.knowledgeTags = 'private-tag';
      if (invalid === 'mixed tags') field.knowledgeTags = ['private-tag', 4];
      files[profileFile] = JSON.stringify(profile);
      const f = setup(files);
      await f.app.initialize();
      sinon.assert.calledOnce(f.models.publish);
      sinon.assert.notCalled(f.profiles.create);
      sinon.assert.notCalled(f.profiles.publish);
      sinon.assert.notCalled(f.profiles.saveBinding);
      sinon.assert.calledTwice(f.warn);
      assert(!JSON.stringify(f.warn.args).includes('private'));
    });
  }

  it('accepts all four evidence modes and optional string tags', async () => {
    const files = demo();
    const profile = JSON.parse(files[profileFile]);
    profile.definition.targetFields[0].grounding = 'sourceOrGuidance';
    profile.definition.targetFields[0].knowledgeTags = ['storage'];
    files[profileFile] = JSON.stringify(profile);
    const f = setup(files);
    await f.app.initialize();
    assert.deepEqual(new Set(f.rows().version!.definition.targetFields.map(field => field.grounding)),
      new Set(['sourceRequired', 'sourceOrGuidance', 'inferenceAllowed', 'guidanceRequired']));
    sinon.assert.calledOnce(f.profiles.publish);
    sinon.assert.calledOnce(f.profiles.saveBinding);
    sinon.assert.notCalled(f.warn);
  });

  for (const required of [true, undefined, false]) {
    it('checks extra record slots with required set to ' + String(required), async () => {
      const files = demo();
      const profile = JSON.parse(files[profileFile]);
      profile.definition.sourceSlots.push({ ...profile.definition.sourceSlots[0], id: 'extra', required });
      files[profileFile] = JSON.stringify(profile);
      const f = setup(files);
      await f.app.initialize();
      sinon.assert.calledOnce(f.profiles.publish);
      assert.equal(f.profiles.saveBinding.callCount, required === false ? 1 : 0);
      assert.equal(f.warn.callCount, required === false ? 0 : 1);
    });
  }

  for (const required of [true, false]) {
    it('checks document-only launches with a record slot marked ' + String(required), async () => {
      const files = demo();
      const profile = JSON.parse(files[profileFile]);
      profile.definition.sourceSlots[0].required = required;
      profile.definition.documentSources = { formats: ['txt'], maxFiles: 1, maxFileBytes: 1024, maxTextBytes: 1024 };
      files[profileFile] = JSON.stringify(profile);
      const binding = JSON.parse(files[bindingFile]);
      delete binding.sourceRecordType;
      delete binding.sourceRelationship;
      delete binding.sourceWorkflowStages;
      delete binding.sourceModes;
      files[bindingFile] = JSON.stringify(binding);
      const f = setup(files);
      await f.app.initialize();
      sinon.assert.calledOnce(f.profiles.publish);
      assert.equal(f.profiles.saveBinding.callCount, required ? 0 : 1);
    });
  }

  for (const prune of [false, true]) {
    it('constructs related-display forms for each trusted role with pruning ' + String(prune), async () => {
      const seen: string[] = [];
      const f = setup(demo(), 'tenant', {
        components: fields => [...fields, { name: 'activityTitle', component: { class: 'SimpleInputComponent' },
          relatedDisplay: { relationId: 'activities' } }],
        async build(frame, mode, roles, metadata, _reusable, brand, _variables, access, preserve, suppress, options) {
          const [role] = roles;
          assert.deepEqual(frame.componentDefinitions.at(-1)?.relatedDisplay, { relationId: 'activities' });
          assert.deepEqual([mode, metadata, brand, preserve, suppress, options.hydrateVocabulary], ['edit', null, 'site', false, true, false]);
          assert.deepEqual(access.brand, { id: 'tenant', name: 'site' });
          assert.deepEqual(access.user.roles, [{ id: 'tenant-' + role, name: role }]);
          assert.equal(roles.length, 1);
          seen.push(role);
          if (prune && role === 'Admin') frame.componentDefinitions = frame.componentDefinitions.filter(field => field.name !== 'researchActivity');
          return frame;
        },
      });
      await f.app.initialize();
      assert.deepEqual(seen, ['Researcher', 'Librarians', 'Admin']);
      assert.equal(f.profiles.saveBinding.callCount, prune ? 0 : 1);
      assert.equal(f.warn.callCount, prune ? 1 : 0);
    });
  }

  it('rejects a matching role name from a different brand before form construction', async () => {
    const f = setup(demo());
    f.getRole.callsFake((_brand, name) => ({ id: 'other-role', name, branding: { id: 'other' } }));
    await f.app.initialize();
    sinon.assert.notCalled(f.getFormByName);
    sinon.assert.notCalled(f.profiles.saveBinding);
    sinon.assert.calledOnce(f.warn);
  });

  for (const target of ['selector', 'direct']) {
    for (const layer of ['enabled', 'model', 'layout', 'component', 'parent', 'readonly', 'editMode', 'expression']) {
      it('checks the ' + layer + ' layer on a ' + target + ' relationship', async () => {
        const files = demo();
        const binding = JSON.parse(files[bindingFile]);
        const selector = target === 'selector';
        const nested = layer === 'parent';
        binding.sourceRelationship.metadataPointer = (nested ? '/wrapper' : '') + '/researchActivity' + (selector ? '/oid' : '');
        files[bindingFile] = JSON.stringify(binding);
        const f = setup(files, 'brand', {
          components(fields) {
            const relation = {
              name: 'researchActivity',
              model: { class: selector ? 'RecordSelectorModel' : 'SimpleInputModel', config: { disabled: layer === 'model' } },
              layout: { class: 'DefaultLayout', config: { disabled: layer === 'layout' } },
              component: { class: selector ? 'RecordSelectorComponent' : 'SimpleInputComponent', config: {
                disabled: layer === 'component' || layer === 'expression', readonly: layer === 'readonly', editMode: layer !== 'editMode',
              } },
              expressions: layer === 'expression' ? [{ config: { target: 'component.disabled' } }] : [],
            };
            return [...fields.filter(field => field.name !== relation.name), nested ? {
              name: 'wrapper', layout: { config: { disabled: true } },
              component: { class: 'GroupComponent', config: { componentDefinitions: [relation] } },
            } : relation];
          },
        });
        await f.app.initialize();
        const allowed = layer === 'enabled' || layer === 'expression';
        sinon.assert.calledOnce(f.profiles.publish);
        assert.equal(f.profiles.saveBinding.callCount, allowed ? 1 : 0);
        assert.equal(f.warn.callCount, allowed ? 0 : 1);
      });
    }
  }

  for (const target of ['generated', 'copied']) {
    it('rejects a layout-disabled ' + target + ' field', async () => {
      const files = demo();
      if (target === 'copied') {
        const binding = JSON.parse(files[bindingFile]);
        binding.sourceValueMappings = [{ sourceMetadataPointer: '/title', targetMetadataPointer: '/copy' }];
        files[bindingFile] = JSON.stringify(binding);
      }
      const f = setup(files, 'brand', {
        components(fields) {
          const field = fields.find(row => row.name === 'title')!;
          const disabled = { ...field, layout: { config: { disabled: true } } };
          return target === 'copied' ? [...fields, { ...disabled, name: 'copy' }] : fields.map(row => row === field ? disabled : row);
        },
      });
      await f.app.initialize();
      sinon.assert.calledOnce(f.profiles.publish);
      sinon.assert.notCalled(f.profiles.saveBinding);
      sinon.assert.calledOnce(f.warn);
    });
  }
});
