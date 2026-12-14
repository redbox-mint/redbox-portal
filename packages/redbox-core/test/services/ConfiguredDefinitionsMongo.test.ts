import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { MongoClient, ObjectId } from 'mongodb';
import { firstValueFrom } from 'rxjs';
import * as sinon from 'sinon';
import { Services as FormServices } from '../../src/services/FormsService';
import { Services as RecordTypeServices } from '../../src/services/RecordTypesService';
import { Services as WorkflowServices } from '../../src/services/WorkflowStepsService';
import type { WorkflowDefinition } from '../../src/persistence/reference/ReferenceRepositories';
import { ensureReferencePersistenceIndexes } from '../../src/persistence/reference/preflight';
import {
  cleanupPersistence, getReferenceRepositories, initializePersistence, initializeReferencePersistence,
} from '../../src/persistence/runtime';
import { createMockSails } from './testHelper';

describe('configured definitions with managed references and Mongo', function () {
  this.timeout(30_000);
  const databaseName = `definition_refresh_${randomUUID().replace(/-/g, '')}`;
  const brand = { id: '0123456789abcdef01234567', name: 'definition-test', css: '', roles: [] };
  const mockSails = createMockSails();
  let refs: ReturnType<typeof getReferenceRepositories>;
  let originalSails: PropertyDescriptor | undefined;
  let client: MongoClient | undefined;
  let url: string;
  async function start() {
    mockSails.config.datastores = { mongodb: { url } };
    await initializePersistence(mockSails);
    await ensureReferencePersistenceIndexes(mockSails);
    await initializeReferencePersistence(mockSails);
    refs = getReferenceRepositories(mockSails);
  }

  async function stop() {
    if (client) await cleanupPersistence(mockSails);
  }

  const collection = (name: string) => client!.db(databaseName).collection(name);
  const typeByName = async (name: string) => {
    const row = await refs.recordTypes.findByName(brand.id, name);
    assert.ok(row);
    return row;
  };

  before(async function () {
    const server = process.env.RECORD_DEFINITION_TEST_MONGO_URL;
    if (!server) this.skip();
    const parsed = new URL(server);
    parsed.pathname = `/${databaseName}`;
    url = parsed.toString();
    client = await new MongoClient(url).connect();
    originalSails = Object.getOwnPropertyDescriptor(globalThis, 'sails');
    Reflect.set(globalThis, 'sails', mockSails);
    mockSails.config.appmode = { bootstrapAlways: true, refreshConfiguredDefinitions: true };
    mockSails.config.recordtype = {
      active: {
        packageType: 'active',
        concurrentModification: { mode: 'observe' },
        deleteRoles: ['Admin'],
        integrationStatus: { action: 'deploy' },
        workflowGuards: { initialStages: ['old'] },
        enforceFormWritePolicy: true,
      },
      retired: { packageType: 'retired' },
    };
    mockSails.config.workflow = {
      active: { old: { config: { form: 'old-form' }, starting: true }, draft: { config: { form: 'active-form' } } },
      retired: { draft: { config: { form: 'retired-form' }, starting: true } },
    };
    await start();
  });

  after(async () => {
    await stop();
    if (client) {
      await client.db(databaseName).dropDatabase();
      await client.close();
      if (originalSails) Object.defineProperty(globalThis, 'sails', originalSails);
      else Reflect.deleteProperty(globalThis, 'sails');
    }
    sinon.restore();
  });

  it('seeds once under concurrent bootstraps and keeps historical links after an ORM restart', async () => {
    // Registry entries are form definitions: objects with component definitions.
    const configuredForms: Record<string, { type: string; componentDefinitions: unknown[] }> = {
      'active-form': { type: 'active', componentDefinitions: [] },
      'old-form': { type: 'active', componentDefinitions: [] },
      'retired-form': { type: 'retired', componentDefinitions: [] },
    };
    const refresh = async () => {
      const types = new RecordTypeServices.RecordTypes();
      const workflows = new WorkflowServices.WorkflowSteps();
      const forms = new FormServices.Forms();
      Reflect.set(forms, 'getFormConfigRegistry', () => configuredForms);
      const recordTypes = await types.bootstrap(brand);
      const steps = await workflows.bootstrap(recordTypes) as WorkflowDefinition[];
      await forms.bootstrapConfiguredForms(brand.id, steps.map(step => String(step.config.form)));
      for (const step of steps) await forms.bootstrap({ ...step, config: { form: String(step.config.form) }, form: step.form ?? undefined }, brand.id);
      return { types, workflows };
    };
    const [first, second] = await Promise.all([refresh(), refresh()]);
    assert.deepEqual(first.types.getAllCache(), second.types.getAllCache());
    assert.equal(await collection('recordtype').countDocuments({ branding: new ObjectId(brand.id) }), 2);
    assert.equal(await collection('workflowstep').countDocuments({}), 3);
    assert.equal(await collection('form').countDocuments({ branding: new ObjectId(brand.id) }), 3);

    const active = await typeByName('active');
    const retired = await typeByName('retired');
    const activeType = { id: active.id };
    const retiredType = { id: retired.id };
    const oldStage = (await firstValueFrom(first.workflows.get(activeType, 'old'))) as WorkflowDefinition;
    const retiredStage = (await firstValueFrom(first.workflows.get(retiredType, 'draft'))) as WorkflowDefinition;
    assert.ok(typeof oldStage.form === 'string' && typeof retiredStage.form === 'string');

    // Historical definitions predate nullable schema overrides.
    await refs.recordTypes.reviseDefinition(retired.id, { recordSchema: null });
    mockSails.config.recordSchema = { enabled: true };
    delete mockSails.config.recordtype.retired;
    delete mockSails.config.workflow.active.old;
    mockSails.config.workflow.active.draft.starting = true;
    delete configuredForms['old-form'];
    delete configuredForms['retired-form'];

    await stop();
    await start();
    const { types, workflows } = await refresh();
    const projected = await firstValueFrom(types.get(brand, 'active', [
      'deleteRoles', 'integrationStatus', 'workflowGuards', 'definitionSettings',
    ]));
    assert.deepEqual(projected, {
      id: active.id,
      deleteRoles: ['Admin'],
      integrationStatus: { action: 'deploy' },
      workflowGuards: { initialStages: ['old'] },
      definitionSettings: { enforceFormWritePolicy: true },
    });
    assert.equal((await firstValueFrom(types.resolveConcurrentModificationPolicy(brand, 'active'))).mode, 'observe');
    const names = await firstValueFrom(types.getAll(brand, ['name']));
    assert.deepEqual(new Set(names), new Set([{ id: active.id, name: 'active' }, { id: retired.id, name: 'retired' }]));

    const loadedOldStage = await firstValueFrom(workflows.get(activeType, 'old')) as WorkflowDefinition;
    assert.ok(loadedOldStage && loadedOldStage.updatedAt && oldStage.updatedAt);
    assert.ok(Date.parse(loadedOldStage.updatedAt) >= Date.parse(String(oldStage.updatedAt)));
    assert.deepEqual(loadedOldStage, { ...oldStage, starting: false, updatedAt: loadedOldStage.updatedAt });
    const starting = (await firstValueFrom(workflows.getFirst(activeType))) as WorkflowDefinition;
    assert.equal(starting.name, 'draft');
    assert.deepEqual(await firstValueFrom(workflows.get(retiredType, 'draft')), retiredStage);
    assert.equal((await refs.forms.findByIds([oldStage.form]))[0].name, 'old-form');
    assert.equal((await refs.forms.findByIds([retiredStage.form]))[0].name, 'retired-form');
    assert.equal((await typeByName('retired')).id, retired.id);
    assert.equal((await firstValueFrom(types.get(brand, 'retired', ['recordSchema']))).recordSchema, null);
  });

  it('collapses legacy duplicate definitions to one row and repoints their links', async () => {
    const db = client!.db(databaseName);
    // Copy a row as an older, unmarked legacy duplicate (as left by releases that recreated definitions).
    const plantDuplicate = async (collection: string, filter: Record<string, unknown>, changes: Record<string, unknown> = {}) => {
      const source = await db.collection(collection).findOne(filter);
      assert.ok(source, `no ${collection} row matches ${JSON.stringify(filter)}`);
      const { _id, refreshManaged, ...rest } = source;
      const _idCopy = new ObjectId();
      await db.collection(collection).insertOne({ ...rest, createdAt: '2001-01-01T00:00:00.000Z', ...changes, _id: _idCopy });
      return _idCopy.toHexString();
    };
    const active = await typeByName('active');
    const retired = await typeByName('retired');
    const activeForm = await refs.forms.findByName('active-form', brand.id);
    assert.ok(activeForm);
    const legacyType = await plantDuplicate('recordtype', { name: 'active' }, { key: randomUUID() });
    const legacyForm = await plantDuplicate('form', { name: 'active-form' });
    // A stage linked to the duplicates, and a second unmarked copy of a historical type.
    await plantDuplicate('workflowstep', { name: 'draft', recordType: new ObjectId(active.id) }, {
      recordType: new ObjectId(legacyType), form: new ObjectId(legacyForm),
    });
    const historicalCopy = await plantDuplicate('recordtype', { name: 'retired' }, { key: randomUUID(), createdAt: '2002-01-01T00:00:00.000Z' });
    assert.ok((await db.collection('recordtype').indexes()).some(index => index.unique && index.key.key === 1));
    await db.collection('recordtype').updateOne({ _id: new ObjectId(retired.id) }, { $unset: { refreshManaged: '' }, $set: { createdAt: '2003-01-01T00:00:00.000Z' } });

    const types = new RecordTypeServices.RecordTypes();
    const workflows = new WorkflowServices.WorkflowSteps();
    const forms = new FormServices.Forms();
    Reflect.set(forms, 'getFormConfigRegistry', () => ({ 'active-form': { type: 'active', componentDefinitions: [] } }));
    const recordTypes = await types.bootstrap(brand);
    const steps = await workflows.bootstrap(recordTypes) as WorkflowDefinition[];
    await forms.bootstrapConfiguredForms(brand.id, steps.map(step => String(step.config.form)));
    for (const step of steps) await forms.bootstrap({ ...step, config: { form: String(step.config.form) }, form: step.form ?? undefined }, brand.id);

    assert.deepEqual((await collection('recordtype').find({ name: 'active' }).toArray()).map(row => row._id.toHexString()), [active.id]);
    assert.deepEqual((await collection('recordtype').find({ name: 'retired' }).toArray()).map(row => row._id.toHexString()), [historicalCopy]);
    assert.equal(recordTypes.length, 2);
    assert.equal(await collection('recordtype').countDocuments({ _id: new ObjectId(legacyType) }), 0);
    assert.equal(await collection('workflowstep').countDocuments({ recordType: new ObjectId(legacyType) }), 0);
    assert.equal(await collection('workflowstep').countDocuments({ recordType: new ObjectId(active.id), name: 'draft' }), 1);
    assert.equal(await collection('workflowstep').countDocuments({ recordType: new ObjectId(historicalCopy) }), 1);
    assert.deepEqual((await collection('form').find({ name: 'active-form' }).toArray()).map(row => row._id.toHexString()), [activeForm.id]);
    assert.equal(await collection('workflowstep').countDocuments({ form: new ObjectId(legacyForm) }), 0);
    assert.equal((await firstValueFrom(workflows.get({ id: active.id }, 'draft')) as WorkflowDefinition).form, activeForm.id);
    assert.equal((await refs.recordTypes.findByKey(`${brand.id}_retired`))?.id, historicalCopy);
    assert.equal((await firstValueFrom(forms.getFormByStartingWorkflowStep(brand, 'retired', true))).name, 'retired-form');
  });

  it('opens the saved form of a historical record when its form is absent from the registry and workflow', async () => {
    const db = client!.db(databaseName);
    const name = 'historical-record-form';
    const earliestForm = new ObjectId();
    const foreignBrand = new ObjectId();
    await db.collection('form').insertMany([
      { _id: earliestForm, name, branding: new ObjectId(brand.id), configuration: { type: 'active' }, createdAt: '2001-01-01' },
      { name, branding: new ObjectId(brand.id), configuration: { type: 'active' }, createdAt: '2002-01-01' },
      { name, branding: foreignBrand, configuration: { type: 'active' } },
      { name, branding: foreignBrand, configuration: { type: 'active' } },
    ]);
    const storedSteps = (await refs.workflows.listAll()) as WorkflowDefinition[];
    assert.ok(storedSteps.every(step => step.config.form !== name));
    const forms = new FormServices.Forms();
    // Configured stages must resolve from the registry; the historical form is in neither.
    Reflect.set(forms, 'getFormConfigRegistry', () => ({ 'active-form': { type: 'active', componentDefinitions: [] } }));

    await forms.bootstrapConfiguredForms(brand.id, ['active-form']);
    const savedRecord = { metaMetadata: { form: name } };
    const form = await firstValueFrom(forms.getFormByName(savedRecord.metaMetadata.form, false, brand.id));

    assert.equal(form?.id, earliestForm.toHexString());
    assert.equal(await collection('form').countDocuments({ name, branding: new ObjectId(brand.id) }), 1);
    assert.equal(await collection('form').countDocuments({ name, branding: new ObjectId(foreignBrand.toHexString()) }), 2);
  });

  it('reads persisted top-level hook settings with definition refresh disabled', async () => {
    const id = new ObjectId();
    const legacyBrand = { ...brand, id: new ObjectId().toHexString() };
    const hookSetting = { enabled: true };
    await client!.db(databaseName).collection('recordtype').insertOne({
      _id: id, name: 'hook-type', branding: new ObjectId(legacyBrand.id), key: `${legacyBrand.id}_hook-type`, hookSetting,
    });
    const types = new RecordTypeServices.RecordTypes();
    const originalAppMode = mockSails.config.appmode;
    mockSails.config.appmode = { bootstrapAlways: false, refreshConfiguredDefinitions: false };
    try {
      const [cached] = await types.bootstrap(legacyBrand);
      assert.deepEqual(Reflect.get(cached, 'hookSetting'), hookSetting);
      const full = await firstValueFrom(types.get(legacyBrand, 'hook-type'));
      assert.deepEqual(Reflect.get(full, 'hookSetting'), hookSetting);
      const expected = { id: id.toHexString(), hookSetting };
      assert.deepEqual(await firstValueFrom(types.get(legacyBrand, 'hook-type', ['hookSetting'])), expected);
      assert.deepEqual(await firstValueFrom(types.getAll(legacyBrand, ['hookSetting'])), [expected]);
      assert.deepEqual((await collection('recordtype').findOne({ _id: id }))?.hookSetting, hookSetting);
    } finally {
      mockSails.config.appmode = originalAppMode;
    }
  });

  it('uses physical IDs for projected reads, refresh and duplicate removal across brands', async () => {
    const types = new RecordTypeServices.RecordTypes();
    const rows = collection('recordtype');
    const owner = new ObjectId();
    const localBrand = { ...brand, id: owner.toHexString() };
    const foreignBrand = new ObjectId();
    const foreign = {
      _id: new ObjectId(), branding: foreignBrand, name: 'active', key: `${foreignBrand}_active`,
      deleteRoles: ['Foreign'], definitionSettings: { enforceFormWritePolicy: false },
    };
    const local = {
      _id: new ObjectId(), id: foreign._id.toHexString(), branding: owner, name: 'active',
      key: `${owner}_active`, refreshManaged: true, hookSetting: { enabled: true },
    };
    await rows.insertMany([local, foreign]);
    const id = local._id.toHexString();
    const selected = { id, hookSetting: local.hookSetting };
    assert.deepEqual(await firstValueFrom(types.get(localBrand, 'active', ['hookSetting'])), selected);
    assert.deepEqual(await firstValueFrom(types.getAll(localBrand, ['id', 'hookSetting'])), [selected]);
    assert.equal((await refs.recordTypes.findByKey(local.key))?.id, id);
    assert.deepEqual(await rows.findOne({ _id: local._id }), local);

    await types.bootstrap(localBrand);
    const updated = await rows.findOne({ _id: local._id });
    assert.ok(updated);
    assert.deepEqual(updated.deleteRoles, ['Admin']);
    assert.deepEqual(updated.definitionSettings, { enforceFormWritePolicy: true });
    assert.equal(updated.id, local.id);
    assert.deepEqual(updated.hookSetting, local.hookSetting);
    assert.deepEqual(await rows.findOne({ _id: foreign._id }), foreign);

    const duplicate = { ...local, _id: new ObjectId(), key: randomUUID(), refreshManaged: false };
    await rows.insertOne(duplicate);
    await types.bootstrap(localBrand);
    assert.equal(await rows.findOne({ _id: duplicate._id }), null);
    assert.deepEqual(await rows.findOne({ _id: local._id }), updated);
    assert.deepEqual(await rows.findOne({ _id: foreign._id }), foreign);
  });

  for (const refreshConfiguredDefinitions of [false, true]) {
    it(`reuses a concurrently installed Party draft without changing its policy or step (refresh=${refreshConfiguredDefinitions})`, async () => {
      const branding = new ObjectId();
      const name = 'party-1.0-draft';
      const draft = {
        _id: new ObjectId(), branding, name,
        configuration: { type: 'party', componentDefinitions: [], metadataWritePolicy: { custom: true } },
      };
      const step = {
        _id: new ObjectId(), recordType: new ObjectId(), name: 'draft', starting: true,
        config: { form: 'generated-view-only' }, form: new ObjectId(),
      };
      const forms = new FormServices.Forms();
      Reflect.set(forms, 'getFormConfigRegistry', () => ({ [name]: { type: 'party', componentDefinitions: [] } }));
      assert.equal(await refs.forms.findByName(name, branding.toHexString()), null);
      await collection('form').insertOne(draft);
      await collection('workflowstep').insertOne(step);
      const original = mockSails.config.appmode;
      mockSails.config.appmode = { bootstrapAlways: true, refreshConfiguredDefinitions };
      try {
        await forms.bootstrap({ id: step._id.toHexString(), definitionOnly: true, config: { form: name } }, branding.toHexString());
        assert.deepEqual(await collection('form').find({ branding, name }).toArray(), [draft]);
        assert.deepEqual(await collection('workflowstep').findOne({ _id: step._id }), step);
      } finally {
        mockSails.config.appmode = original;
      }
    });
  }

  it('repairs colliding managed stages and resumes a failed move before removing the duplicate type', async () => {
    const owner = new ObjectId();
    const winner = new ObjectId();
    const duplicate = new ObjectId();
    const historical = new ObjectId();
    const foreign = new ObjectId();
    const types = collection('recordtype');
    const stages = collection('workflowstep');
    const key = `${owner}_retired`;
    await types.insertMany([
      { _id: winner, name: 'retired', branding: owner, createdAt: '2000-01-01', key: randomUUID() },
      { _id: duplicate, name: 'retired', branding: owner, createdAt: '2001-01-01', key },
    ]);
    const draft = { name: 'draft', refreshManaged: true, starting: true, config: { form: 'old' } };
    const outsider = { ...draft, _id: new ObjectId(), recordType: foreign };
    await stages.insertMany([
      { ...draft, recordType: winner }, { ...draft, recordType: duplicate }, outsider,
      { ...draft, _id: historical, name: 'archived', starting: false, recordType: duplicate },
    ]);
    const bootstrap = () => new RecordTypeServices.RecordTypes().bootstrap({ ...brand, id: owner.toHexString() });
    const fault = sinon.stub(refs.workflows, 'reviseDefinition').rejects(new Error('interrupted move'));
    try {
      await assert.rejects(bootstrap(), /interrupted move/);
      assert.ok(await types.findOne({ _id: duplicate }));
      assert.ok(await stages.findOne({ _id: historical, recordType: duplicate }));
    } finally {
      fault.restore();
    }
    await stop();
    await start();
    await bootstrap();
    await bootstrap();
    assert.ok(await types.findOne({ _id: winner, key }));
    assert.equal(await types.countDocuments({ _id: duplicate }), 0);
    assert.equal(await stages.countDocuments({ recordType: duplicate }), 0);
    assert.equal(await stages.countDocuments({ recordType: winner, name: 'draft' }), 1);
    assert.ok(await stages.findOne({ _id: historical, recordType: winner }));
    assert.deepEqual(await stages.findOne({ _id: outsider._id }), outsider);
  });

  it('refuses duplicate managed identities before creating any missing indexes', async () => {
    const forms = collection('form');
    const stages = collection('workflowstep');
    await forms.dropIndex('refresh_managed_definition');
    await stages.dropIndex('refresh_managed_definition');
    const values = { branding: new ObjectId(), name: 'collision', refreshManaged: true };
    const { insertedIds } = await forms.insertMany([{ ...values }, { ...values }]);
    await assert.rejects(ensureReferencePersistenceIndexes(mockSails), { code: 'index-readiness' });
    assert.equal((await stages.indexes()).some(index => index.name === 'refresh_managed_definition'), false);
    assert.equal(await forms.countDocuments(values), 2);
    await forms.deleteOne({ _id: insertedIds[1] });
    await ensureReferencePersistenceIndexes(mockSails);
  });
});
