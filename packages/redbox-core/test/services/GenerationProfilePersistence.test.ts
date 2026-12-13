import { installActorRepositoryMock } from '../helpers/identityMock';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrandingModel, UserModel } from '../../src/model';
import { Services as Bootstrap } from '../../src/services/GenerationBootstrapService';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Collection, Db, ObjectId } from 'mongodb';
import sinon from 'sinon';
import { of } from 'rxjs';
import { generation } from '../../src/config/generation.config';
import { canonicalHash, GenerationError, type GenerationProfileDefinitionV1 } from '../../src/model/generation';
import { Services as Profiles } from '../../src/services/GenerationProfileService';
import { Services as Bindings } from '../../src/services/GenerationBindingService';
import { Services as Models } from '../../src/services/GenerationModelService';
import { Services as Admin } from '../../src/services/GenerationProfileAdminService';
import { Services as Schemas } from '../../src/services/GenerationSchemaService';
import { authorizeRun } from '../../src/services/generation/authorize-run';
import {
  initializePersistence,
  initializeGenerationRunPersistence, ensureGenerationRunPersistenceIndexes,
  cleanupPersistence,
  mongoDatabase,
  ensureGenerationProfilePersistenceIndexes,
  initializeGenerationProfilePersistence,
  getGenerationProfileRepository,
  ensureGenerationModelPersistenceIndexes,
  initializeGenerationModelPersistence,
} from '../../src/persistence/runtime';
import type { GenerationProfileRepository } from '../../src/persistence/generation-profile/GenerationProfileRepository';
import type { GenerationRunAttributes } from '../../src/waterline-models/GenerationRun';

const mongoUrl = process.env.GENERATION_PROFILE_TEST_MONGO_URL || process.env.MONGO_TEST_URL;
(mongoUrl ? describe : describe.skip)('Generation profile Mongo lifecycle', function () {
  this.timeout(30000);
  const brand = 'brand-a',
    actor = 'author',
    model = new ObjectId().toHexString();
  const definition = (purpose = 'Draft a plan'): GenerationProfileDefinitionV1 => ({
    purpose,
    systemInstructions: 'Use approved documents',
    sourceSlots: [],
    questions: [],
    documentSources: { formats: ['txt'], maxFiles: 1, maxFileBytes: 1024, maxTextBytes: 1024 },
    targetFields: [
      {
        id: 'summary',
        metadataPointer: '/summary',
        expectedComponentClasses: ['TextAreaComponent'],
        output: { kind: 'string', maxLength: 200 },
        operation: 'fill',
        grounding: 'inferenceAllowed',
      },
    ],
    knowledgeCollectionVersionIds: [],
    modelDeploymentId: model,
    contextLimits: { totalBytes: 4096, maxKnowledgeChunks: 1, maxChunkBytes: 1024 },
  });
  let app: Sails.Application,
    db: Db,
    repo: GenerationProfileRepository,
    profiles: Profiles.GenerationProfileService,
    admin: Admin.GenerationProfileAdminService;
  const originals = new Map<string, PropertyDescriptor | undefined>();
  function install(key: string, value: unknown) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Reflect.set(globalThis, key, value);
  }
  const create = (name = 'Plan') => profiles.create(brand, { key: name, name, definition: definition() }, actor);
  const ok = async () => {};
  const driver = () => Object.getPrototypeOf(db.collection('generationprofile')) as Collection;
  const conflict = (error: GenerationError) => error.code === 'GENERATION_TARGET_CONFLICT';
  beforeEach(async () => {
    const url = new URL(mongoUrl!);
    url.pathname = '/profile_' + randomUUID().replaceAll('-', '');
    app = {
      services: {},
      config: {
        datastores: { mongodb: { url: url.href } },
        generation: { ...structuredClone(generation), enabled: true },
        workflow: {
          plan: {
            draft: {
              starting: true,
              config: { form: 'plan-form', workflow: { stage: 'draft' }, authorization: { editRoles: ['Editor'] } },
            },
          },
        },
      },
    } as unknown as Sails.Application;
    install('sails', app);
    await initializePersistence(app);
    await ensureGenerationRunPersistenceIndexes(app);
    await initializeGenerationRunPersistence(app);
    db = await mongoDatabase(app, 'mongodb');
    await ensureGenerationProfilePersistenceIndexes(app);
    await initializeGenerationProfilePersistence(app);
    await ensureGenerationModelPersistenceIndexes(app);
    await initializeGenerationModelPersistence(app);
    await db.collection('generationmodeldeployment').insertOne({
      _id: new ObjectId(model),
      brandId: brand,
      key: 'demo',
      status: 'published',
      contentHash: 'model',
      version: 1,
    });
    repo = getGenerationProfileRepository(app);
    profiles = new Profiles.GenerationProfileService();
    admin = new Admin.GenerationProfileAdminService();
    Object.assign(app.services, {
      generationprofileservice: profiles,
      generationschemaservice: new Schemas.GenerationSchemaService(),
    });
    sinon.stub(admin, 'validate').resolves([]);
  });
  afterEach(async () => {
    sinon.restore();
    for (const [key, descriptor] of originals)
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    originals.clear();
    try {
      await db.dropDatabase();
    } finally {
      await cleanupPersistence(app);
    }
  });
  it('drains the entire guarded mutation and rejects stale repository instances', async () => {
    const { version } = await create();
    let entered!: () => void, finish!: () => void;
    const started = new Promise<void>(resolve => {
      entered = resolve;
    });
    const release = new Promise<void>(resolve => {
      finish = resolve;
    });
    const pending = repo.edit(version, definition('saved'), async () => {
      entered();
      await release;
    });
    await started;
    const closing = cleanupPersistence(app);
    try {
      await assert.rejects(repo.version(brand, version.id));
    } finally {
      finish();
      await pending;
      await closing;
      await initializePersistence(app);
      db = await mongoDatabase(app, 'mongodb');
      await initializeGenerationProfilePersistence(app);
    }
    await assert.rejects(repo.version(brand, version.id));
    assert.equal((await getGenerationProfileRepository(app).version(brand, version.id))?.definition.purpose, 'saved');
  });
  it('rejects legacy aliases without rewriting physical names or slugs', async () => {
    const { profile } = await create();
    const table = db.collection('generationprofile');
    for (const change of [{ key: 'Plan!' }, { key: 'plan', nameLower: 'PLAN' }]) {
      await table.updateOne({ _id: new ObjectId(profile.id) }, { $set: change });
      await assert.rejects(ensureGenerationProfilePersistenceIndexes(app), /noncanonical/);
      assert.ok(await table.findOne({ _id: new ObjectId(profile.id), ...change }));
    }
  });
  it('guards exact keys, canonical IDs, ownership, timestamps and immutable publication', async () => {
    const { profile, version } = await create(' Mixed_Plan ');
    assert.equal(profile.key, 'mixed-plan');
    assert.equal(profile.nameLower, 'mixed_plan');
    assert.equal(profile.latestVersionId, version.id);
    assert.equal(version.contentHash, canonicalHash(version.definition));
    assert.equal(new Date(version.createdAt!).toISOString(), version.createdAt);
    assert.equal(await repo.byKey(brand, 'Mixed_Plan'), null);
    assert.equal(await repo.version('other', version.id), null);
    await assert.rejects(repo.remove({ ...profile, key: 'Mixed_Plan' }, [version], async () => 0));
    await assert.rejects(repo.version(brand, 'ABCDEF0123456789ABCDEF01'));
    await assert.rejects(repo.copy({ ...version, profileId: new ObjectId().toHexString() }, actor, ok));
    await profiles.publish(brand, version.id, actor);
    await assert.rejects(repo.edit(version, definition('late'), ok));
    await assert.rejects(repo.discard(version));
    await assert.rejects(repo.remove(profile, [version], async () => 0));
    assert.equal((await profiles.resolvePublished(brand, profile.id)).id, version.id);
  });
  it('never changes the rejected definition or hash on unique name conflicts including concurrent renames', async () => {
    const a = await create('First'),
      b = await create('Second');
    const save = (item: typeof a, name: string) =>
      admin.save(
        brand,
        item.version.id,
        { name, expectedContentHash: item.version.contentHash, definition: definition('Edited ' + item.profile.name) },
        actor
      );
    await assert.rejects(save(a, ' SECOND '), conflict);
    assert.deepEqual(await repo.version(brand, a.version.id), a.version);
    const results = await Promise.allSettled([save(a, 'Taken'), save(b, 'TAKEN')]);
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
    const loser = results[0].status === 'fulfilled' ? b : a;
    assert.deepEqual(await repo.version(brand, loser.version.id), loser.version);
    assert.equal((await repo.profile(brand, loser.profile.id))?.name, loser.profile.name);
  });
  it('admits a single winner among publish, edit and delete on the same draft', async () => {
    for (let i = 0; i < 4; i++) {
      const { profile, version } = await create('Race ' + i);
      const results = await Promise.allSettled([
        repo.publish(version, actor, ok),
        repo.edit(version, definition('edited'), ok),
        repo.remove(profile, [version], async () => 0),
      ]);
      assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
      const p = await repo.profile(brand, profile.id),
        v = await repo.version(brand, version.id);
      if (!p) {
        assert.equal(v, null);
        continue;
      }
      assert.equal(p.latestVersionId, v?.id);
      assert.equal(p.publishedVersionId, v?.status === 'published' ? v.id : '');
      assert.equal(v?.contentHash, canonicalHash(v?.definition));
    }
  });
  it('fences stale deletion after a concurrent binding, run, or replacement save', async () => {
    const { profile, version } = await create();
    await assert.rejects(repo.remove(profile, [version], async () => 1));
    const table = db.collection('generationbinding');
    const row = await table.insertOne({ brandId: brand, profileId: profile.id, key: 'link' });
    await assert.rejects(repo.remove(profile, [version], async () => 0));
    await table.deleteOne({ _id: row.insertedId });
    const saved = await repo.edit(version, definition('new'), ok);
    await assert.rejects(repo.remove(profile, [version], async () => 0));
    await repo.remove(profile, [saved], async () => 0);
    assert.equal(await repo.profile(brand, profile.id), null);
    assert.equal(await repo.version(brand, version.id), null);
  });
  it('blocks another writer and deployment retirement inside a publication claim', async () => {
    const { profile, version } = await create();
    const models = new Models.GenerationModelService();
    await repo.publish(version, actor, async () => {
      await assert.rejects(
        repo.remove(profile, [version], async () => 0),
        conflict
      );
      await assert.rejects(repo.edit(version, definition('later'), ok), conflict);
      await assert.rejects(models.retireDeployment(brand, model));
    });
    await assert.rejects(models.retireDeployment(brand, model));
    await profiles.retire(brand, version.id, actor);
    assert.equal((await models.retireDeployment(brand, model)).status, 'retired');
    assert.equal((await models.deleteModel(brand, 'demo')).deleted, false);
  });
  it('rejects concurrent copies, handles discard and keeps the prior publication', async () => {
    const { profile, version } = await create();
    const published = await profiles.publish(brand, version.id, actor);
    const copies = await Promise.allSettled([repo.copy(published, actor, ok), repo.copy(published, actor, ok)]);
    assert.equal(copies.filter(r => r.status === 'fulfilled').length, 1);
    const draft = (await repo.versions(brand, profile.id)).find(v => v.status === 'draft')!;
    assert.equal(draft.version, 2);
    await admin.discard(brand, draft.id);
    assert.equal((await repo.profile(brand, profile.id))?.latestVersionId, version.id);
    assert.equal((await profiles.resolvePublished(brand, profile.id)).id, version.id);
  });
  it('compensates failed attach checks on create, rename, edit and draft copy', async () => {
    const fail = async () => {
      throw new Error('model deleted');
    };
    await assert.rejects(repo.create(brand, { name: 'Fail', key: 'fail' }, definition(), actor, fail));
    assert.deepEqual(await repo.profiles(brand), []);
    assert.deepEqual(await repo.versions(brand), []);
    const { profile, version } = await create();
    await assert.rejects(repo.edit(version, definition('rejected'), fail, { name: 'Changed', actor }));
    assert.deepEqual(await repo.version(brand, version.id), version);
    assert.equal((await repo.profile(brand, profile.id))?.name, profile.name);
    const published = await repo.publish(version, actor, ok);
    await assert.rejects(repo.copy(published, actor, fail));
    assert.deepEqual(await repo.versions(brand), [published]);
    assert.equal((await repo.profile(brand, profile.id))?.latestVersionId, version.id);
  });
  it('prevents deletion of the rollback model during a failed attachment', async () => {
    const { version } = await create();
    const models = new Models.GenerationModelService();
    await assert.rejects(
      repo.edit(version, { ...definition(), modelDeploymentId: '' }, async () => {
        assert.equal((await models.deleteModel(brand, 'demo')).deleted, false);
        throw new Error('rejected');
      }),
      /rejected/
    );
    assert.deepEqual(await repo.version(brand, version.id), version);
  });
  it('retains an interrupted publication and the previous live link when pointer completion fails', async () => {
    const { profile, version } = await create();
    const live = await repo.publish(version, actor, ok);
    const next = await repo.copy(live, actor, ok);
    const stub = sinon.stub(driver(), 'updateOne').rejects(new Error('offline'));
    await assert.rejects(repo.publish(next, actor, ok), /offline/);
    stub.restore();
    assert.equal((await profiles.resolvePublished(brand, profile.id)).id, live.id);
    assert.equal((await repo.version(brand, next.id))?.status, 'published');
    await assert.rejects(repo.retire(brand, live.id, actor), conflict);
    assert.ok((await db.collection('generationprofile').findOne({ _id: new ObjectId(profile.id) }))?.mutationClaim);
  });
  it('recovers an acknowledgement lost after committing a published version', async () => {
    const { profile, version } = await create();
    const table = db.collection('generationprofileversion');
    const commit = table.findOneAndUpdate.bind(table);
    const stub = sinon.stub(driver(), 'findOneAndUpdate').callThrough();
    stub.onSecondCall().callsFake(async (filter, update) => {
      await commit(filter, update);
      throw new Error('lost acknowledgement');
    });
    await repo.publish(version, actor, ok);
    stub.restore();
    assert.equal((await profiles.resolvePublished(brand, profile.id)).id, version.id);
  });
  it('removes only its own incomplete creation after a failed version insert', async () => {
    const other = await create('Other');
    const stub = sinon.stub(driver(), 'insertOne').callThrough();
    stub.onSecondCall().rejects(new Error('insert failed'));
    await assert.rejects(create(), /insert failed/);
    stub.restore();
    assert.deepEqual(await repo.profiles(brand), [other.profile]);
    assert.deepEqual(await repo.versions(brand), [other.version]);
    await create();
  });
  it('releases a failed publication without exposing a draft pointer', async () => {
    const { profile, version } = await create();
    const stub = sinon.stub(driver(), 'findOneAndUpdate').callThrough();
    stub.onSecondCall().rejects(new Error('injected'));
    await assert.rejects(repo.publish(version, actor, ok), /injected/);
    stub.restore();
    assert.equal((await repo.profile(brand, profile.id))?.publishedVersionId, '');
    assert.deepEqual(await repo.version(brand, version.id), version);
    await repo.remove(profile, [version], async () => 0);
  });
  it('retries interrupted pointer and unlock updates and preserves an acknowledged publication', async () => {
    const { profile, version } = await create();
    const stub = sinon.stub(driver(), 'updateOne').callThrough();
    stub.onFirstCall().rejects(new Error('pointer'));
    stub.onThirdCall().rejects(new Error('unlock'));
    await repo.publish(version, actor, ok);
    stub.restore();
    assert.equal((await profiles.resolvePublished(brand, profile.id)).id, version.id);
    await profiles.createDraft(brand, profile.id, version.id, actor);
  });
  it('leaves failed cleanup fenced and never releases another owner', async () => {
    const { profile, version } = await create();
    const stub = sinon.stub(driver(), 'replaceOne').rejects(new Error('cleanup'));
    await assert.rejects(
      repo.edit(version, definition('edited'), async () => {
        throw new Error('attach');
      }),
      /cleanup/
    );
    stub.restore();
    const table = db.collection('generationprofile');
    const row = await table.findOne({ _id: new ObjectId(profile.id) });
    assert.ok(row?.mutationClaim);
    await assert.rejects(
      repo.remove(profile, [version], async () => 0),
      conflict
    );
    assert.equal((await table.findOne({ _id: row._id }))?.mutationClaim, row.mutationClaim);
  });
  async function publishedBindingFixture() {
    const { profile, version } = await create();
    await profiles.publish(brand, version.id, actor);
    const bindings = new Bindings.GenerationBindingService();
    install('FormsService', {
      getFormByName: () =>
        of({
          configuration: {
            name: 'plan-form',
            type: 'plan',
            componentDefinitions: [
              {
                name: 'summary',
                model: { class: 'TextAreaModel', config: {} },
                component: { class: 'TextAreaComponent', config: {} },
              },
            ],
          },
        }),
    });
    return { profile, version, bindings };
  }
  it('preserves disabled bindings across JSON bootstrap and defaults enabled only on insert', async () => {
    const { profile, bindings } = await publishedBindingFixture();
    const directory = await mkdtemp(join(tmpdir(), 'profile-binding-'));
    const logger = { warn: sinon.spy(), verbose: sinon.spy(), debug: sinon.spy(), info: sinon.spy() };
    Object.assign(app, { log: logger });
    Object.assign(app.config, {
      bootstrap: { bootstrapDataPath: directory },
      log: { createNamespaceLogger: () => logger, customLogger: logger },
    });
    Object.assign(app.config.generation.bootstrap, { enabled: true, directory: '.' });
    Object.assign(app.services, { generationbindingservice: bindings });
    const bootstrap = new Bootstrap.GenerationBootstrapService();
    const manifest = {
      kind: 'binding',
      key: 'My_Action',
      profileKey: profile.key,
      allowedRoles: ['Editor'],
      targetRecordType: 'plan',
      targetStartingWorkflowStage: 'draft',
      maxSuccessfulRunsPerIntent: 1,
      allowMultipleTargetsPerSource: true,
      action: { labelKey: 'plan' },
    };
    const table = db.collection('generationbinding');
    const apply = async (name: string, settings: Record<string, unknown> = {}) => {
      await writeFile(join(directory, 'binding.json'), JSON.stringify({ ...manifest, name, ...settings }));
      await bootstrap.bootstrap({ id: brand } as BrandingModel);
      const row = await table.findOne({ brandId: brand, key: 'my-action' });
      assert.ok(row);
      return row;
    };
    const launch = () =>
      bindings.authorizeLaunch({
        actor: {
          brandId: brand,
          userId: actor,
          username: actor,
          roles: ['Editor'],
          branding: 'default',
          portal: 'rdmp',
        },
        brand: { id: brand } as BrandingModel,
        user: {} as UserModel,
        bindingKey: manifest.key,
      });
    try {
      const initial = await apply('Initial');
      assert.equal(initial.enabled, true);
      await launch();
      assert.equal((await apply('Disabled', { enabled: false })).enabled, false);
      const writes = sinon.spy(driver(), 'findOneAndUpdate');
      const updated = await apply('Renamed');
      assert.equal(updated.name, 'Renamed');
      assert.equal(updated.enabled, false);
      assert.deepEqual(updated._id, initial._id);
      const write = writes.getCalls().find(call => call.thisValue.collectionName === 'generationbinding');
      assert.ok(write);
      assert.equal(Object.hasOwn(Reflect.get(write.args[1], '$set'), 'enabled'), false);
      await assert.rejects(launch(), (e: GenerationError) => e.code === 'GENERATION_ACTION_NOT_AVAILABLE');
      assert.equal(logger.warn.callCount, 0);
      for (const enabled of [null, 0, 'true']) {
        assert.deepEqual(await apply('Invalid', { enabled }), updated);
      }
      assert.equal(logger.warn.callCount, 3);
      assert.equal((await apply('Enabled', { enabled: true })).enabled, true);
      await launch();
      assert.equal((await apply('Repeated')).enabled, true);
      assert.equal(await table.countDocuments({ brandId: brand }), 1);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
  it('preserves missing and null binding JSON and rechecks role, workflow and source authorization', async () => {
    const { profile, version, bindings } = await publishedBindingFixture();
    const input = {
      key: ' My_Action ',
      name: ' Plan ',
      profileId: profile.id,
      enabled: true,
      allowedRoles: ['Editor'],
      targetRecordType: 'plan',
      targetStartingWorkflowStage: 'draft',
      targetMode: 'create',
      maxSuccessfulRunsPerIntent: 1,
      allowMultipleTargetsPerSource: true,
      createdBy: actor,
      updatedBy: actor,
      action: { labelKey: 'plan' },
    };
    const binding = await bindings.createOrUpdate(brand, input);
    assert.equal(binding.sourceModes, null);
    assert.equal(binding.sourceRelationship, null);
    const table = db.collection('generationbinding');
    await table.updateOne({ _id: new ObjectId(binding.id) }, { $unset: { sourceModes: '' } });
    const updated = await bindings.createOrUpdate(brand, { ...input, key: 'MY_ACTION', name: 'Updated' });
    assert.equal(updated.id, binding.id);
    assert.equal('sourceModes' in updated, false);
    assert.equal(updated.sourceRelationship, null);
    assert.equal(await repo.binding('other', binding.id), null);
    await assert.rejects(bindings.createOrUpdate(brand, { ...input, sourceModes: ['invalid'] }));
    let roles = ['Editor'];
    installActorRepositoryMock();
    install('User', { findOne: () => ({ populate: async () => ({ roles: roles.map(name => ({ name })) }) }) });
    install('BrandingService', { getBrandById: () => ({}) });
    const run: GenerationRunAttributes = {
      id: 'run',
      initiatedByUsername: actor,
      modelDeploymentId: model,
      knowledgeCollectionVersionIds: [],
      status: 'queued',
      phase: 'provider',
      attemptCount: 1,
      retryable: false,
      artifactExpiresAt: new Date().toISOString(),
      diagnosticRetentionDays: 0,
      initiatedByUserId: actor,
      brandId: brand,
      bindingId: binding.id,
      profileVersionId: version.id,
      sourceRefs: [],
      targetDescriptor: { recordType: 'plan', mode: 'create' },
    };
    await authorizeRun(run);
    roles = ['Reader'];
    await assert.rejects(authorizeRun(run));
    roles = ['Editor'];
    await assert.rejects(authorizeRun({ ...run, brandId: 'other' }));
    await table.updateOne(
      { _id: new ObjectId(binding.id) },
      { $set: { sourceRecordType: 'activity', sourceModes: ['edit'] } }
    );
    let canEdit = false;
    Object.assign(app.services, {
      recordsservice: {
        getMeta: async () => ({ metaMetadata: { brandId: brand, type: 'activity' } }),
        hasViewAccess: () => true,
        hasEditAccess: () => canEdit,
      },
    });
    const sourced = { ...run, sourceRefs: [{ oid: 'source', recordType: 'activity', slotId: 'source' }] };
    await assert.rejects(authorizeRun(sourced));
    canEdit = true;
    await authorizeRun(sourced);
    await table.updateOne({ _id: new ObjectId(binding.id) }, { $set: { targetStartingWorkflowStage: 'other' } });
    await assert.rejects(authorizeRun(sourced));
  });
});
