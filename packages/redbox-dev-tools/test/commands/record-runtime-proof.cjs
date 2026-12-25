// Opt-in Docker regression. Pass a local image built from the two-step
// @org/client fixture. The runner creates its own databases and network.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

async function inside() {
  const { lift, exercise, exerciseProbes, diagnose } = require('./runtime.cjs');
  await lift();
  const probe = {
    type: 'rdmp',
    from: 'draft',
    to: 'review',
    operation: 'submit-review',
    allowed: 'Researcher',
    denied: 'Guest',
    locked: 'reserved',
    invalid: 'title',
  };
  const cases = [
    probe,
    { ...probe, from: 'review', to: 'final', operation: 'submit-final' },
    { ...probe, from: 'final', to: undefined, operation: undefined },
    { ...probe, type: 'single', to: undefined, operation: 'update' },
  ];
  const records = [];
  for (const [type, steps] of [
    ['rdmp', ['draft', 'review', 'final']],
    ['single', ['draft']],
  ])
    for (const step of steps)
      for (const deleted of [false, true])
        records.push({
          type,
          step,
          deleted,
          form: type === 'single' ? 'dataRecord-1.0-draft' : step,
          metadata: { title: 'Synthetic' },
        });
  for (const r of records)
    r.snapshot = {
      metaMetadata: { type: r.type, form: r.form, attachmentFields: [], createdBy: 'legacyuser' },
      workflow: { stage: r.step },
      metadata: r.metadata,
    };
  const create = { ...cases.at(-1), operation: 'create' };
  const approve = { ...create, operation: 'approve', allowed: 'Admin', denied: 'Researcher' };
  const shared = structuredClone(records);
  for (const r of shared.filter(r => r.type === 'single'))
    r.snapshot.authorization = { editRoles: ['Researcher', 'Admin'], viewRoles: ['Researcher', 'Admin'] };
  await assert.rejects(exercise({ records: shared, cases: [...cases, approve] }));
  await exercise({ records: shared, cases: [...cases, approve, create] });
  await RecordType.update({ name: 'rdmp' }).set({ workflowGuards: { initialStages: ['draft'] } });
  await assert.rejects(exerciseProbes({ records, cases: [probe] }), e => e.actual === 403 && e.expected === 'saved');
  await RecordType.update({ name: 'rdmp' }).set({ workflowGuards: { initialStages: ['draft', 'review'] } });
  await RecordType.update({ name: 'single' }).set({
    recordValidation: { mode: 'enforce', operations: { create: { mode: 'shadow' } } },
  });
  await assert.rejects(
    exerciseProbes({ records, cases: [create] }),
    e => e.actual === 'shadow' && e.expected === 'enforce'
  );
  await RecordType.update({ name: 'single' }).set({ recordValidation: { mode: 'enforce' } });
  const owned = structuredClone(records);
  for (const r of owned) r.snapshot.authorization = { edit: ['legacyuser'], view: ['legacyuser'], editRoles: [] };
  await exerciseProbes({ records: owned, cases: [{ ...probe, actorSource: 'creator' }] });
  const original = RecordValidationService.resolve;
  let roleDenials = 0;
  RecordValidationService.resolve = async function (input) {
    const result = await original.call(this, input);
    if (
      input.writeKind === 'update' &&
      input.validationOperation === 'approve' &&
      input.actor.roles.includes('Researcher') &&
      result.shouldBlock
    )
      roleDenials++;
    return result;
  };
  try {
    const editorOnly = structuredClone(shared.filter(r => r.type === 'single'));
    for (const r of editorOnly) r.snapshot.authorization.editRoles = ['Admin'];
    await exerciseProbes({ records: editorOnly, cases: [approve] });
    assert(roleDenials > 0);
  } finally {
    RecordValidationService.resolve = original;
  }
  const mixed = structuredClone(records);
  for (const r of mixed.filter(r => r.step === 'review'))
    r.snapshot.authorization = { editRoles: ['Admin'], viewRoles: ['Admin'] };
  await exerciseProbes({
    records: mixed,
    cases: [probe, { ...probe, from: 'review', to: undefined, operation: undefined, allowed: 'Admin' }],
  });
  await RecordType.update({ name: 'single' }).set({
    recordValidation: { mode: 'enforce', operations: { update: { mode: 'shadow' } } },
  });
  await assert.rejects(
    exerciseProbes({ records, cases: [cases.at(-1)] }),
    e => e.actual === 'shadow' && e.expected === 'enforce'
  );
  const restricted = structuredClone(records);
  restricted[0].snapshot.authorization = { editRoles: ['Admin'], viewRoles: ['Researcher'] };
  await assert.rejects(
    exerciseProbes({ records: restricted, cases: [probe] }),
    e => e.actual === 403 && e.expected === 'saved'
  );
  await RecordType.update({ name: 'rdmp' }).set({
    recordValidation: { mode: 'enforce', operations: { 'submit-final': { mode: 'shadow' } } },
  });
  await assert.rejects(
    exerciseProbes({ records, cases: [cases[1]] }),
    e => e.actual === 'shadow' && e.expected === 'enforce'
  );
  await RecordType.update({ name: 'rdmp' }).set({
    recordValidation: { mode: 'enforce' },
    hooks: {
      onUpdate: {
        pre: [
          {
            function: 'sails.services.triggerservice.validateFieldUsingRegex',
            options: {
              fieldDBName: 'metaMetadata.createdBy',
              regexPattern: '^.{15,}$',
              errorLanguageCode: '@title-too-short',
              allowNulls: true,
            },
          },
        ],
      },
    },
  });
  await assert.rejects(
    exerciseProbes({ records, cases: [probe] }),
    e => e.actual === 'not-saved' && e.expected === 'saved'
  );
  const bad = structuredClone(records);
  bad[0].snapshot.metadata.title = '';
  const unresolved = await diagnose({
    records: records.filter(r => r.type === 'single'),
    cases: [{ ...approve, allowed: 'Researcher' }],
  });
  assert(unresolved.some(row => row.rule === 'unresolved' && row.operation === 'approve'));
  const counts = await diagnose({ records: bad, cases: cases.filter(c => c.from !== 'final') });
  assert(counts.some(row => row.rule === 'uncovered' && row.count === 2));
  assert(counts.some(row => row.operation === 'update' && row.count > 0));
  assert(!JSON.stringify(counts).includes('Synthetic'));
  return counts;
}

if (process.argv[2] === 'prepare') {
  const root = path.dirname(require.resolve('@org/client')) + '/';
  const read = f => require(root + f).default;
  const write = (f, x) =>
    fs.writeFileSync(
      root + f + '.js',
      'exports.default=' + JSON.stringify(x) + '; Object.defineProperty(exports,"__esModule",{value:true});'
    );
  const { rdmp: w } = read('config/workflow'),
    { rdmp: t } = read('config/recordtype');
  const draft = read('form-config/draft'),
    review = read('form-config/review');
  t.enforceFormWritePolicy = true;
  for (const form of [draft, review]) form.metadataWritePolicy = { reserved: { readOnly: true } };
  for (const form of [draft, review]) for (const op of Object.values(form.validationOperations ?? {})) delete op.roles;
  const final = JSON.parse(JSON.stringify(review).replaceAll('review', 'final'));
  const single = {
    ...draft,
    name: 'dataRecord-1.0-draft',
    validationOperations: {
      create: { enabledValidationGroups: ['all'] },
      approve: { roles: ['Admin'], enabledValidationGroups: ['all'], allowedTargetSteps: [] },
      update: { enabledValidationGroups: ['all'], allowedTargetSteps: [] },
    },
    componentDefinitions: draft.componentDefinitions.slice(0, 1),
  };
  review.componentDefinitions.push(
    JSON.parse(JSON.stringify(draft.componentDefinitions[1]).replaceAll('review', 'final'))
  );
  write('config/workflow', {
    rdmp: { ...w, final: JSON.parse(JSON.stringify(w.review).replaceAll('review', 'final')) },
    single: { draft: { ...w.draft, config: { ...w.draft.config, form: single.name } } },
  });
  write('config/recordtype', { rdmp: t, single: { ...t, packageType: 'single' } });
  fs.writeFileSync(
    root + 'form-config/index.js',
    'exports.FormConfigExports=' + JSON.stringify({ draft, review, final, [single.name]: single })
  );
} else if (process.argv[2] === 'inside')
  inside().then(
    counts => process.stdout.write('\nREDBOX_SHADOW ' + JSON.stringify(counts) + '\n', () => process.exit(0)),
    () => process.exit(1)
  );
else {
  const image = process.argv[2];
  assert(/^[\w./:-]+$/.test(image) && image);
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'runtime-proof-'));
  const runtime = require('../../dist/hook-migration/record-runtime');
  try {
    fs.copyFileSync(path.resolve(__dirname, '../../templates/record-runtime.cjs'), path.join(root, 'runtime.cjs'));
    fs.copyFileSync(__filename, path.join(root, 'proof.cjs'));
    fs.writeFileSync(
      path.join(root, 'Dockerfile'),
      `FROM ${image}
COPY runtime.cjs proof.cjs ./
RUN node proof.cjs prepare && LOAD_DEFAULT_FORMS=false NODE_ENV=production node -e "require('@researchdatabox/redbox-core').generateAllShims(process.cwd(),{forceRegenerate:true}).then(()=>process.exit(0)).catch(()=>process.exit(1))"
`
    );
    const counts = runtime.runRecordPortal(
      root,
      { diagnosticShadow: true, cases: [{ operation: 'submit-review' }, { operation: 'submit-final' }], records: [] },
      ['node', 'proof.cjs', 'inside']
    );
    assert(counts.some(row => row.operation === 'update' && row.count > 0));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
