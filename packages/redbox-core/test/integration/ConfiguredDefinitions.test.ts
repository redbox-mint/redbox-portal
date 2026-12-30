import { strict as assert } from 'node:assert';
import { ObjectId } from 'mongodb';
import { firstValueFrom } from 'rxjs';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import type { RecordTypeConfig } from '../../src/config/recordtype.config.js';
import type { WorkflowConfig } from '../../src/config/workflow.config.js';
import { Forms } from '../../src/forms/Forms.js';
import { BrandingModel } from '../../src/model/storage/BrandingModel.js';
import { RecordTypes } from '../../src/recordTypes/RecordTypes.js';
import { Services } from '../../src/workflows/WorkflowSteps.js';
import { initializePersistence, cleanupPersistence, prismaDatabase } from '../../src/persistence/runtime.js';
import { postgresqlPrismaDatabase } from '../../src/persistence/postgresqlRuntime.js';
import { ensureReferencePersistenceIndexes } from '../../src/persistence/reference/preflight.js';
import { initializeReferencePersistence, getReferenceRepositories } from '../../src/persistence/reference/runtime.js';

function unused(): never {
  throw new Error('Definition bootstrap should not require a record or actor.');
}

function stage(name: string) {
  return {
    starting: true,
    config: {
      workflow: { stage: name, stageLabel: name },
      form: name + '-form',
      authorization: { editRoles: [], viewRoles: [] },
    },
  };
}

for (const [provider, url] of [
  ['MongoDB', process.env.PERSISTENCE_TEST_MONGO_URL],
  ['PostgreSQL', process.env.REDBOX_PRISMA_POSTGRESQL_TEST_URL],
] as const) {
  (url ? describe : describe.skip)(provider + ' configured definition refresh', function () {
    this.timeout(30000);
    const pg = provider === 'PostgreSQL';
    const app = {
      config: { datastores: pg ? { postgresql: { url, groups: ['reference'] } } : { mongodb: { url } } },
      log: { warn() {} },
    };
    const branding = new ObjectId().toHexString();
    const brand = Object.assign(new BrandingModel(), { id: branding });
    before(async () => {
      if (!pg) await initializePersistence(app);
      await ensureReferencePersistenceIndexes(app);
      await initializeReferencePersistence(app);
    });
    after(async () => {
      await cleanupPersistence(app);
    });
    afterEach(async () => {
      const refs = getReferenceRepositories(app);
      for (const { id } of await refs.recordTypes.listForBrand(branding)) {
        if (pg) {
          const db = await postgresqlPrismaDatabase(app, url!);
          await db.orm.redbox.WorkflowStep.where({ recordType: id }).deleteAndCount();
        } else {
          const db = await prismaDatabase(app, 'mongodb');
          await db.orm.workflowstep.where({ recordType: id }).deleteAndCount();
        }
      }
      await refs.recordTypes.removeForBrand(branding);
      for (const form of await refs.forms.list(branding)) await refs.forms.removeByName(form.name, branding);
    });

    function fixture() {
      const refs = getReferenceRepositories(app);
      const recordtype: RecordTypeConfig = {
        dataset: {
          packageType: 'dataset',
          packageName: 'example',
          deleteRoles: ['Admin'],
          workflowGuards: { initialStages: ['draft'] },
          integrationStatus: { roles: ['Admin'], action: 'export' },
          enforceFormWritePolicy: true,
        },
      };
      const workflow: WorkflowConfig = { dataset: { draft: stage('draft') } };
      const registry: Record<string, unknown> = {
        'draft-form': { componentDefinitions: [], metadataWritePolicy: { locked: { readOnly: true } } },
        standalone: { componentDefinitions: [] },
      };
      const config = { appmode: { bootstrapAlways: true, refreshConfiguredDefinitions: true }, recordtype, workflow };
      const types = new RecordTypes({
        repository: refs.recordTypes,
        config,
        log: nothingLogger,
        storageCapability: () => undefined,
      });
      const workflows = new Services.WorkflowSteps({
        references: refs,
        config,
        log: nothingLogger,
        initialiseDashboardSettings: async () => {},
      });
      const forms = new Forms({
        repository: refs,
        config,
        log: nothingLogger,
        recordTypes: types,
        workflowSteps: workflows,
        formRegistry: () => registry,
        defaultBrand: () => brand,
        records: {
          getMeta: unused,
          hasViewAccess: unused,
          hasEditAccess: unused,
          hasTransitionRoleAuthorization: unused,
        },
        validation: { discoverOperations: unused },
        vocabulary: { getEntries: unused, defaultBrand: unused },
      });
      async function refresh() {
        await types.bootstrap(brand);
        const steps = await workflows.bootstrap(await refs.recordTypes.listForBrand(branding));
        await forms.bootstrapConfiguredForms(
          branding,
          steps.map(step => String(step.config.form))
        );
        for (const step of steps) {
          await forms.bootstrap({ id: step.id, form: step.form, config: { form: String(step.config.form) } }, branding);
        }
      }
      return { refs, recordtype, workflow, registry, forms, refresh };
    }

    it('joins concurrent first lifts and retains historical links while clearing removed settings', async () => {
      const { refs, recordtype, workflow, registry, forms, refresh } = fixture();
      await Promise.all([refresh(), fixture().refresh()]);
      const types = await refs.recordTypes.listForBrand(branding);
      assert.equal(types.length, 1);
      const [type] = types;
      assert.deepEqual(type.workflowGuards, recordtype.dataset.workflowGuards);
      assert.deepEqual(type.integrationStatus, recordtype.dataset.integrationStatus);
      assert.deepEqual(type.deleteRoles, ['Admin']);
      assert.deepEqual(type.definitionSettings, { enforceFormWritePolicy: true });
      const steps = await refs.workflows.listForRecordType(type.id);
      assert.equal(steps.length, 1);
      assert.equal((await refs.forms.list(branding)).length, 2);
      const draft = await refs.forms.findByName('draft-form', branding);
      assert.ok(draft);
      assert.equal(steps[0].form, draft.id);
      assert.deepEqual(draft.configuration, forms.registeredFormDefault('draft-form'));
      await refresh();
      assert.deepEqual(await refs.recordTypes.findByName(branding, 'dataset'), type);
      assert.deepEqual(await refs.workflows.listForRecordType(type.id), steps);
      assert.deepEqual(await refs.forms.findByName('draft-form', branding), draft);

      recordtype.dataset = { packageType: 'dataset', packageName: 'updated' };
      workflow.dataset = { review: stage('review') };
      delete registry['draft-form'];
      registry['review-form'] = { componentDefinitions: [] };
      registry.standalone = { componentDefinitions: [], type: 'updated' };
      await refresh();
      const updated = await refs.recordTypes.findByName(branding, 'dataset');
      assert.equal(updated?.id, type.id);
      assert.equal(updated.packageName, 'updated');
      assert.equal(updated.workflowGuards, null);
      assert.equal(updated.integrationStatus, null);
      assert.equal(updated.deleteRoles, null);
      assert.deepEqual(updated.definitionSettings, {});
      const old = await refs.workflows.findByName(type.id, 'draft');
      assert.equal(old?.id, steps[0].id);
      assert.equal(old.starting, false);
      assert.equal(old.form, draft.id);
      assert.equal((await refs.workflows.findStarting(type.id))?.name, 'review');
      assert.equal((await firstValueFrom(forms.getFormByName('draft-form', false, branding)))?.id, draft.id);
      assert.deepEqual(
        (await refs.forms.findByName('standalone', branding))?.configuration,
        forms.registeredFormDefault('standalone')
      );
    });

    it('consolidates legacy duplicates, repairs keys and preserves editor overrides and hidden history', async () => {
      const { refs, refresh } = fixture();
      await refresh();
      const type = await refs.recordTypes.findByName(branding, 'dataset');
      const form = await refs.forms.findByName('draft-form', branding);
      assert.ok(type && form);
      const draft = await refs.workflows.findByName(type.id, 'draft');
      await refs.recordTypes.reviseDefinition(type.id, { key: branding + '_old' });
      const duplicate = await refs.recordTypes.createDefinition({ branding, name: 'dataset' });
      const editor = await refs.forms.createDefinition({ branding, name: 'draft-form', configuration: {} });
      const configuration = { name: 'draft-form', type: 'custom', componentDefinitions: [] };
      assert.ok(await refs.forms.replaceConfiguration(editor, configuration, true));
      const common = { recordType: duplicate.id, form: form.id, config: { form: 'draft-form' }, starting: false };
      await refs.workflows.createDefinition({ ...common, name: 'draft' });
      const hidden = await refs.workflows.createDefinition({ ...common, name: 'legacy', hidden: true });
      await refresh();
      assert.equal((await refs.recordTypes.listForBrand(branding)).length, 1);
      assert.equal((await refs.recordTypes.findByKey(branding + '_dataset'))?.id, type.id);
      assert.equal((await refs.workflows.listForRecordType(type.id)).length, 2);
      assert.equal((await refs.workflows.findByName(type.id, 'draft'))?.id, draft?.id);
      assert.equal((await refs.workflows.findByName(type.id, 'legacy'))?.id, hidden.id);
      assert.equal((await refs.workflows.findByName(type.id, 'legacy'))?.form, editor.id);
      const overrides = await refs.forms.listByName('draft-form', branding);
      assert.equal(overrides.length, 1);
      assert.equal(overrides[0].id, editor.id);
      assert.deepEqual(overrides[0].configuration, configuration);
    });

    it('rejects missing or invalid active forms even when a stored copy exists', async () => {
      const { registry, refresh } = fixture();
      await refresh();
      delete registry['draft-form'];
      await assert.rejects(refresh(), /missing or invalid.*draft-form/);
      registry['draft-form'] = { componentDefinitions: {} };
      await assert.rejects(refresh(), /missing or invalid.*draft-form/);
    });
  });
}
