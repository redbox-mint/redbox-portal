'use strict';
const assert = require('node:assert/strict');
const sails = require('sails');
const { firstValueFrom } = require('rxjs');
const { generateAllShims } = require('@researchdatabox/redbox-core');
async function run() {
  assert.equal(process.env.NODE_ENV, 'production');
  assert.equal(process.env.LOAD_DEFAULT_FORMS, 'false');
  assert(!process.env.REGENERATE_SHIMS);
  const { skipped, recordContractContributorState } = await generateAllShims(process.cwd());
  assert.equal(skipped, true);
  const options = {
    recordContractContributorState,
    hooks: { grunt: false },
    log: { level: 'warn' },
    datastores: { mongodb: { url: 'mongodb://mongodb:27017/redbox-portal' } },
    vocab: { bootstrapRvaImports: false },
    bootstrapTimeout: 240000,
    session: { secret: 'isolated-fixture-only-secret' },
    sockets: { onlyAllowOrigins: ['http://localhost:1337'] },
    security: { csrf: false },
  };
  await new Promise((resolve, reject) => sails.lift(options, error => (error ? reject(error) : resolve())));
  assert.equal(sails.config.recordtype.rdmp.recordValidation.mode, 'enforce');
  assert(!sails.services.exampleservice);
  const brand = BrandingService.getDefault();
  const type = await firstValueFrom(RecordTypesService.get(brand, 'rdmp'));
  for (const id of ['draft', 'review']) {
    assert.equal(sails.config.workflow.rdmp[id].config.form, id);
    const step = await firstValueFrom(WorkflowStepsService.get(type, id));
    assert.equal(step.config.form, id);
    assert.equal((await firstValueFrom(FormsService.getFormByName(id, true, brand.id))).name, id);
  }
  const user = { username: 'test-researcher', roles: [RolesService.getRole(brand, 'Researcher')] };
  const initial = {
    metadata: { title: 'Valid' },
    metaMetadata: { type: 'rdmp', brandId: brand.id, form: 'draft', attachmentFields: [] },
  };
  const created = await RecordsService.create(brand, initial, type, user, false, false);
  console.log('create', created.outcome, created.problems);
  assert.equal(created.outcome, 'saved');
  for (const [role, title, expected] of [
    ['Guest', 'Valid', true],
    ['Researcher', '', true],
    ['Researcher', 'Valid', false],
  ]) {
    const candidate = await RecordsService.getMeta(String(created.oid));
    candidate.metadata.title = title;
    candidate.metaMetadata.form = 'review';
    candidate.workflow.stage = 'review';
    const result = await RecordValidationService.resolve({
      candidate,
      writeKind: 'transition',
      currentStep: 'draft',
      targetStep: 'review',
      validationOperation: 'submit-review',
      actor: { authenticated: true, roles: [role] },
    });
    console.log(
      'transition',
      role,
      result.status,
      result.mode,
      result.shouldBlock,
      result.diagnostics.map(d => d.code)
    );
    assert.equal(result.mode, 'enforce');
    assert.equal(result.shouldBlock, expected);
    if (!title) assert(result.blockingErrors.length);
  }
  const { createRecordSaveContext } = require('@researchdatabox/redbox-core');
  const review = await firstValueFrom(WorkflowStepsService.get(type, 'review'));
  for (const [role, title, outcome] of [
    ['Guest', 'Valid', 'not-saved'],
    ['Researcher', '', 'not-saved'],
    ['Researcher', 'Valid', 'saved'],
  ]) {
    const record = await RecordsService.getMeta(String(created.oid));
    record.metadata.title = title;
    const actor = { username: 'test-researcher', roles: [RolesService.getRole(brand, role)] };
    const context = createRecordSaveContext({
      operation: 'transition',
      routeFamily: 'internal',
      targetStep: 'review',
      validationOperation: 'submit-review',
    });
    const result = await RecordsService.updateMeta(
      brand,
      String(created.oid),
      record,
      actor,
      false,
      false,
      review,
      undefined,
      context
    );
    console.log('update', role, result.outcome, result.problems);
    assert.equal(result.outcome, outcome);
    if (outcome === 'not-saved')
      assert.equal(result.problems[0].kind, role === 'Guest' ? 'authorization' : 'validation');
    const stored = await RecordsService.getMeta(String(created.oid));
    assert.equal(stored.workflow.stage, outcome === 'saved' ? 'review' : 'draft');
  }
  console.log('WORKFLOW OK');
}
run().then(
  () => process.exit(0),
  error => {
    console.error(error);
    process.exit(1);
  }
);
