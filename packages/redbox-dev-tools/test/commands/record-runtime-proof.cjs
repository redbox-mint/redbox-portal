// Opt-in Docker regression. Pass a local image built from the two-step
// @org/client fixture. The runner creates its own databases and network.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

async function inside() {
  const { lift, exercise } = require('./runtime.cjs');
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
  await exercise({ records, cases });
  await RecordType.update({ name: 'rdmp' }).set({
    recordValidation: { mode: 'enforce', operations: { 'submit-final': { mode: 'shadow' } } },
  });
  await assert.rejects(
    exercise({ records, cases: [cases[1]] }),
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
              fieldDBName: 'metadata.title',
              regexPattern: '^.{15,}$',
              errorLanguageCode: '@title-too-short',
              allowNulls: false,
            },
          },
        ],
      },
    },
  });
  await assert.rejects(exercise({ records, cases: [probe] }), e => e.actual === 'not-saved' && e.expected === 'saved');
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
  const final = JSON.parse(JSON.stringify(review).replaceAll('review', 'final'));
  const single = {
    ...draft,
    name: 'dataRecord-1.0-draft',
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
    () => process.exit(0),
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
    runtime.runRecordPortal(root, { cases: [], records: [] }, ['node', 'proof.cjs', 'inside']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
