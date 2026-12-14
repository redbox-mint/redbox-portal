import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { MongoClient, ObjectId } from 'mongodb';
import { firstValueFrom } from 'rxjs';
import * as sinon from 'sinon';
import { Services as FormServices } from '../../src/services/FormsService';
import { Services as RecordTypeServices } from '../../src/services/RecordTypesService';
import { Services as WorkflowServices } from '../../src/services/WorkflowStepsService';
import { FormWLDef } from '../../src/waterline-models/Form';
import { RecordTypeWLDef } from '../../src/waterline-models/RecordType';
import { WorkflowStepWLDef, type WorkflowStepAttributes } from '../../src/waterline-models/WorkflowStep';
import { cleanupServiceTestGlobals, createMockSails, setupServiceTestGlobals } from './testHelper';

type DefinitionCollections = Record<string, Sails.Model<Sails.WaterlineAttributes>>;
interface DefinitionOrm {
  registerModel(model: unknown): void;
  initialize(
    config: unknown,
    done: (error: Error | null, ontology: { collections: DefinitionCollections }) => void
  ): void;
  teardown(done: (error?: Error) => void): void;
}

const Waterline: { new (): DefinitionOrm; Collection: { extend(definition: unknown): unknown } } = require('waterline');
const normalizeModel = require('sails-hook-orm/lib/validate-model-def');

describe('configured definitions with Waterline and Mongo', function () {
  this.timeout(30_000);
  const databaseName = `definition_refresh_${randomUUID().replace(/-/g, '')}`;
  const brand = { id: '0123456789abcdef01234567', name: 'definition-test', css: '', roles: [] };
  const mockSails = createMockSails();
  let orm: DefinitionOrm | undefined;
  let client: MongoClient | undefined;
  let url: string;
  const definitions = {
    brandingconfig: { identity: 'brandingconfig', attributes: {} },
    recordtype: RecordTypeWLDef,
    workflowstep: WorkflowStepWLDef,
    form: FormWLDef,
  };

  async function start() {
    const adapterPath = require.resolve('sails-mongo');
    delete require.cache[adapterPath];
    const adapter = require(adapterPath);
    const hook = {
      normalizedDSConfigs: { default: { ...adapter.defaults, adapter: 'sails-mongo' } },
      adapters: { 'sails-mongo': adapter },
      getDatastore: () => ({ config: { adapter: 'sails-mongo' }, manager: client!.db(databaseName) }),
    };
    mockSails.config.models = {
      datastore: 'default',
      primaryKey: 'id',
      migrate: 'safe',
      attributes: { id: { type: 'string', columnName: '_id' }, createdAt: { type: 'string', autoCreatedAt: true } },
    };
    const engine = new Waterline();
    for (const [name, model] of Object.entries(definitions)) {
      engine.registerModel(Waterline.Collection.extend(normalizeModel(model, name, hook, mockSails)));
    }
    const collections = await new Promise<DefinitionCollections>((resolve, reject) => {
      engine.initialize({
        adapters: { mongo: adapter },
        datastores: { default: { adapter: 'mongo', url } },
        defaults: { migrate: 'safe', fetchRecordsOnCreate: true },
      }, (error, ontology) => error ? reject(error) : resolve(ontology.collections));
    });
    orm = engine;
    Object.assign(globalThis, { RecordType: collections.recordtype, WorkflowStep: collections.workflowstep, Form: collections.form });
  }

  async function stop() {
    if (!orm) return;
    const engine = orm;
    orm = undefined;
    await new Promise<void>((resolve, reject) => engine.teardown(error => error ? reject(error) : resolve()));
  }

  before(async function () {
    const server = process.env.RECORD_DEFINITION_TEST_MONGO_URL;
    if (!server) this.skip();
    const parsed = new URL(server);
    parsed.pathname = `/${databaseName}`;
    url = parsed.toString();
    client = await new MongoClient(url).connect();
    setupServiceTestGlobals(mockSails);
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
      cleanupServiceTestGlobals();
      for (const name of ['RecordType', 'WorkflowStep', 'Form']) Reflect.deleteProperty(globalThis, name);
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
      sinon.stub(forms as any, 'getFormConfigRegistry').callsFake(() => configuredForms);
      const recordTypes = await types.bootstrap(brand);
      const steps = await workflows.bootstrap(recordTypes) as WorkflowStepAttributes[];
      await forms.bootstrapConfiguredForms(brand.id, steps.map(step => step.config.form));
      for (const step of steps) await forms.bootstrap(step as Parameters<typeof forms.bootstrap>[0], brand.id);
      return { types, workflows };
    };
    const [first, second] = await Promise.all([refresh(), refresh()]);
    assert.deepEqual(first.types.getAllCache(), second.types.getAllCache());
    assert.equal(await RecordType.count({ branding: brand.id }), 2);
    assert.equal(await WorkflowStep.count({}), 3);
    assert.equal(await Form.count({ branding: brand.id }), 3);

    const active = await RecordType.findOne({ name: 'active' });
    const retired = await RecordType.findOne({ name: 'retired' });
    const activeType = { id: active.id };
    const retiredType = { id: retired.id };
    const oldStage = (await firstValueFrom(first.workflows.get(activeType, 'old'))) as WorkflowStepAttributes;
    const retiredStage = (await firstValueFrom(first.workflows.get(retiredType, 'draft'))) as WorkflowStepAttributes;
    assert.ok(typeof oldStage.form === 'string' && typeof retiredStage.form === 'string');

    // Historical definitions predate nullable schema overrides.
    await RecordType.updateOne({ id: retired.id }).set({ recordSchema: null });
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

    const loadedOldStage = await firstValueFrom(workflows.get(activeType, 'old'));
    assert.deepEqual(loadedOldStage, { ...oldStage, starting: false });
    const starting = (await firstValueFrom(workflows.getFirst(activeType))) as WorkflowStepAttributes;
    assert.equal(starting.name, 'draft');
    assert.deepEqual(await firstValueFrom(workflows.get(retiredType, 'draft')), retiredStage);
    assert.equal((await Form.findOne({ id: oldStage.form })).name, 'old-form');
    assert.equal((await Form.findOne({ id: retiredStage.form })).name, 'retired-form');
    assert.equal((await RecordType.findOne({ name: 'retired' })).id, retired.id);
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
    const active = await RecordType.findOne({ name: 'active' });
    const retired = await RecordType.findOne({ name: 'retired' });
    const activeForm = await Form.findOne({ name: 'active-form' });
    const legacyType = await plantDuplicate('recordtype', { name: 'active' }, { key: randomUUID() });
    const legacyForm = await plantDuplicate('form', { name: 'active-form' });
    // A stage linked to the duplicates, and a second unmarked copy of a historical type.
    await plantDuplicate('workflowstep', { name: 'draft', recordType: new ObjectId(active.id) }, {
      recordType: new ObjectId(legacyType), form: new ObjectId(legacyForm),
    });
    const historicalCopy = await plantDuplicate('recordtype', { name: 'retired' }, { key: randomUUID(), createdAt: '2002-01-01T00:00:00.000Z' });
    await db.collection('recordtype').createIndex({ key: 1 }, { unique: true });
    await db.collection('recordtype').updateOne({ _id: new ObjectId(retired.id) }, { $unset: { refreshManaged: '' }, $set: { createdAt: '2003-01-01T00:00:00.000Z' } });

    const types = new RecordTypeServices.RecordTypes();
    const workflows = new WorkflowServices.WorkflowSteps();
    const forms = new FormServices.Forms();
    sinon.stub(forms as any, 'getFormConfigRegistry').callsFake(() => ({ 'active-form': { type: 'active', componentDefinitions: [] } }));
    const recordTypes = await types.bootstrap(brand);
    const steps = await workflows.bootstrap(recordTypes) as WorkflowStepAttributes[];
    await forms.bootstrapConfiguredForms(brand.id, steps.map(step => step.config.form));
    for (const step of steps) await forms.bootstrap(step as Parameters<typeof forms.bootstrap>[0], brand.id);

    assert.deepEqual((await RecordType.find({ name: 'active' })).map(row => row.id), [active.id]);
    assert.deepEqual((await RecordType.find({ name: 'retired' })).map(row => row.id), [historicalCopy]);
    assert.equal(recordTypes.length, 2);
    assert.equal(await RecordType.count({ id: legacyType }), 0);
    assert.equal(await WorkflowStep.count({ recordType: legacyType }), 0);
    assert.equal(await WorkflowStep.count({ recordType: active.id, name: 'draft' }), 1);
    assert.equal(await WorkflowStep.count({ recordType: historicalCopy }), 1);
    assert.deepEqual((await Form.find({ name: 'active-form' })).map(row => row.id), [activeForm.id]);
    assert.equal(await WorkflowStep.count({ form: legacyForm }), 0);
    assert.equal((await firstValueFrom(workflows.get({ id: active.id }, 'draft')) as WorkflowStepAttributes).form, activeForm.id);
    assert.equal((await RecordType.findOne({ key: `${brand.id}_retired` })).id, historicalCopy);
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
    const storedSteps = (await WorkflowStep.find({})) as WorkflowStepAttributes[];
    assert.ok(storedSteps.every(step => step.config.form !== name));
    const forms = new FormServices.Forms();
    // Configured stages must resolve from the registry; the historical form is in neither.
    sinon.stub(forms as any, 'getFormConfigRegistry').returns({ 'active-form': { type: 'active', componentDefinitions: [] } });

    await forms.bootstrapConfiguredForms(brand.id, ['active-form']);
    const savedRecord = { metaMetadata: { form: name } };
    const form = await firstValueFrom(forms.getFormByName(savedRecord.metaMetadata.form, false, brand.id));

    assert.equal(form?.id, earliestForm.toHexString());
    assert.equal(await Form.count({ name, branding: brand.id }), 1);
    assert.equal(await Form.count({ name, branding: foreignBrand.toHexString() }), 2);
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
      assert.deepEqual(Reflect.get(await RecordType.findOne({ id: id.toHexString() }), 'hookSetting'), hookSetting);
    } finally {
      mockSails.config.appmode = originalAppMode;
    }
  });
});
