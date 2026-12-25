import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { ObjectId, type Db } from 'mongodb';
import * as sinon from 'sinon';
import { FormConfigExports } from '../../src/form-config';
import { Forms } from '../../src/forms/Forms';
import { ensureReferencePersistenceIndexes } from '../../src/persistence/reference/preflight';
import {
  cleanupPersistence, getReferenceRepositories, initializePersistence, initializeReferencePersistence, mongoDatabase,
} from '../../src/persistence/runtime';
import { nothingLogger } from '@researchdatabox/sails-ng-common';

const migration = require('../../../../api/migrations/20261106T120000-party-record-form');
const url = process.env.MONGO_TEST_URL;

(url ? describe : describe.skip)('Party form migration against MongoDB', function () {
  this.timeout(30000);
  const suffix = randomUUID();
  let service: Forms;
  const app = {
    log: nothingLogger,
    get forms() { return service; },
    config: {
      appmode: { bootstrapAlways: false },
      datastores: {
        mongodb: { url: `${url}/party-${suffix}` },
        redboxStorage: { url: `${url}/party-storage-${suffix}` },
      },
    },
  };
  const draftName = 'party-1.0-draft';
  const run = () => migration.up({ context: app });
  let db: Db;
  let refs: ReturnType<typeof getReferenceRepositories>;
  let registry: Record<string, unknown>;
  const sandbox = sinon.createSandbox();

  before(async () => {
    await initializePersistence(app);
    db = await mongoDatabase(app, 'mongodb');
    await ensureReferencePersistenceIndexes(app);
    await initializeReferencePersistence(app);
    refs = getReferenceRepositories(app);
    service = new Forms({
      repository: refs,
      config: app.config,
      log: app.log,
      formRegistry: () => registry,
      defaultBrand: sinon.stub(),
      records: {
        resolveRelatedMetadata: sinon.stub(),
        getMeta: sinon.stub(),
        hasViewAccess: sinon.stub(),
        hasEditAccess: sinon.stub(),
        hasTransitionRoleAuthorization: sinon.stub(),
      },
      validation: { discoverOperations: sinon.stub() },
      recordTypes: { get: sinon.stub() },
      workflowSteps: { getFirst: sinon.stub(), getAllForRecordType: sinon.stub() },
      vocabulary: { defaultBrand: () => 'default', getEntries: async () => null },
    });
  });
  beforeEach(() => { registry = FormConfigExports; });
  afterEach(async () => {
    sandbox.restore();
    await db.collection('recordtype').deleteMany({});
    await db.collection('workflowstep').deleteMany({});
    await db.collection('form').deleteMany({});
  });
  after(async () => {
    try {
      await db?.dropDatabase();
    } finally {
      await cleanupPersistence(app);
    }
  });

  async function fixture(linked = true) {
    const branding = new ObjectId().toHexString();
    const type = await refs.recordTypes.createDefinition({ branding, name: 'party' });
    const create = (name: string, brand = branding) =>
      refs.forms.createDefinition({ branding: brand, name, configuration: { type: 'party' } });
    const old = await create('generated-view-only');
    const step = await refs.workflows.createDefinition({
      name: 'draft', starting: true, recordType: type.id, ...(linked ? { form: old.id } : {}),
      config: { form: old.name, workflow: { stage: 'stock' } },
    });
    const current = async () => (await refs.workflowForms(type.id))[0];
    const edit = (values: Record<string, unknown>) =>
      db.collection('workflowstep').updateOne({ _id: new ObjectId(step.id) }, { $set: values });
    return { branding, create, step, current, edit };
  }

  it('creates the local definition from the registry and replays without replacing it', async () => {
    const { branding, create, current } = await fixture(false);
    const foreign = await create(draftName, new ObjectId().toHexString());
    await run();
    const first = await current();
    assert.equal(first.form?.branding, branding);
    assert.notEqual(first.form?.id, foreign.id);
    assert.deepEqual(first.config, { form: draftName, workflow: { stage: 'stock' } });
    await run();
    assert.equal((await current()).form?.id, first.form?.id);
    assert.equal((await refs.forms.listByName(draftName, branding)).length, 1);
  });

  it('leaves the stock workflow retryable without a registry target and reuses an installed draft', async () => {
    const { create, current } = await fixture();
    const before = await current();
    registry = {};
    await assert.rejects(run(), /Missing party-1.0-draft/);
    assert.deepEqual(await current(), before);
    const draft = await create(draftName);
    await run();
    assert.equal((await current()).form?.id, draft.id);
    assert.equal((await current()).config.form, draftName);
  });

  it('finishes an interrupted legacy bootstrap without changing the attached draft identity', async () => {
    const { create, edit, current } = await fixture();
    const draft = await create(draftName);
    await edit({ form: new ObjectId(draft.id) });
    await run();
    assert.equal((await current()).form?.id, draft.id);
    assert.equal((await current()).config.form, draftName);
  });

  it('preserves a custom association selected after eligibility was read, including on replay', async () => {
    const { create, edit, current } = await fixture();
    const custom = await create('local');
    const list = refs.workflows.listForRecordType.bind(refs.workflows);
    sandbox.stub(refs.workflows, 'listForRecordType').callsFake(async id => {
      const rows = await list(id);
      await edit({ form: new ObjectId(custom.id) });
      return rows;
    });
    await assert.rejects(run(), /changed during migration/);
    sandbox.restore();
    await run();
    assert.equal((await current()).form?.id, custom.id);
    assert.equal((await current()).config.form, 'generated-view-only');
  });

  it('preserves a config-only edit after bootstrap and reuses the interrupted draft on retry', async () => {
    const { branding, step, edit, current } = await fixture();
    const config = { ...step.config, workflow: { stage: 'edited' } };
    const update = refs.workflows.setStartingConfig.bind(refs.workflows);
    sandbox.stub(refs.workflows, 'setStartingConfig').callsFake(async (expected, target) => {
      assert.equal((await current()).form?.id, step.form);
      await edit({ config });
      return update(expected, target);
    });
    await assert.rejects(run(), /changed during migration/);
    assert.deepEqual((await current()).config, config);
    assert.equal((await current()).form?.id, step.form);
    const installed = await refs.forms.findByName(draftName, branding);
    assert.ok(installed);
    sandbox.restore();
    await run();
    assert.equal((await current()).form?.id, installed.id);
    assert.deepEqual((await current()).config, { ...config, form: draftName });
  });
});
