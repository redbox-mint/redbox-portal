// Opt-in Docker regression. Pass a local image built from the two-step
// @org/client fixture. The runner creates its own databases and network.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

async function inside() {
  const { browser, lift, exercise, exerciseProbes, diagnose } = require('./runtime.cjs');
  await lift();
  // Run the current migration verifier against this portal's native datastore.
  const { verifyResults } = require('./proof-core/loader/ConsumerResults');
  const db = sails.models.record.getDatastore().manager;
  const branding = String(BrandingService.getDefault().id);
  const { query } = require('./data-record-v4.json');
  query.queryParams.title.required = true;
  query.queryParams.title.queryType = '>=';
  const row = {
    ...query,
    branding,
    name: 'listDRRecords',
    sort: '',
    ...Object.fromEntries(['queryParams', 'mongoQuery', 'resultObjectMapping'].map(k => [k, JSON.stringify(query[k])])),
  };
  const to = ['dataRecord', 'draft', 'dataRecord-1.0-draft'];
  await db.collection('queryproof').insertOne({
    redboxOid: 'required-title',
    metadata: { title: 'River study', startDate: '2020-01-01' },
    workflow: { stage: to[1] },
    metaMetadata: { type: to[0], brandId: branding, form: to[2] },
    dateCreated: '2020-01-01T00:00:00.000Z',
    lastSaveDate: '2020-01-01T00:00:00.000Z',
  });
  await verifyResults(db, 'queryproof', row, row, [], [{ to, from: to, moves: [] }], db.collection('priorproof'));
  const compareDates = () =>
    verifyResults(db, 'queryproof', row, row, [], [{ to, from: to, moves: [] }], db.collection('priorproof'));
  const filters = query.queryParams;
  delete filters.title.required;
  filters.dateCreatedAfter = { type: 'string', path: 'dateCreated', queryType: '>', required: true };
  filters.dateCreatedBefore = { type: 'string', path: 'dateCreated', queryType: '<', required: true };
  row.queryParams = JSON.stringify(filters);
  // A single timestamp still needs a nonempty open interval.
  await compareDates();
  const stock = require('./data-record-v4.json').report;
  const report = {
    ...stock,
    branding,
    name: 'dataRecords',
    filter: structuredClone(stock.filter[1]),
    columns: [{ label: 'Title', property: 'title' }],
  };
  const originalReport = structuredClone(report);
  await verifyResults(
    db,
    'queryproof',
    row,
    row,
    [{ before: report, after: report }],
    [{ to, from: to, moves: [] }],
    db.collection('priorproof')
  );
  assert.deepEqual(report, originalReport);
  const early = await db.collection('queryproof').findOne({});
  delete early._id;
  await db.collection('queryproof').insertOne({
    ...early,
    redboxOid: 'later',
    metadata: { title: 'river survey', startDate: '2020-05-01' },
    dateCreated: '2021-01-01T00:00:00.000Z',
  });
  // A text range on the same string path may have one or two bounds.
  const textParam = queryType => ({ type: 'string', path: 'metadata.title', required: true, queryType });
  for (const bounds of [{ first: textParam('>') }, { first: textParam('>='), last: textParam('<=') }]) {
    const textQuery = {
      ...row,
      mongoQuery: JSON.stringify({ 'metaMetadata.type': to[0], 'metadata.title': null }),
      queryParams: JSON.stringify(bounds),
    };
    const textReport = {
      ...report,
      filter: Object.keys(bounds).map(paramName => ({ type: 'text', paramName, property: 'title' })),
    };
    await verifyResults(
      db,
      'queryproof',
      textQuery,
      textQuery,
      [{ before: textReport, after: textReport }],
      [{ to, from: to, moves: [] }],
      db.collection('priorproof')
    );
  }
  filters.title.queryType = 'contains';
  row.queryParams = JSON.stringify({
    ...filters,
    dateCreatedAfter: {
      type: 'string',
      path: 'dateCreated',
      queryType: '>=',
      whenUndefined: 'defaultValue',
      defaultValue: '1900-01-01T00:00:00.000Z',
    },
    dateCreatedBefore: { ...filters.dateCreatedBefore, queryType: '<=' },
  });
  const mismatch = /contains on metadata.title is case-insensitive in v5/;
  await assert.rejects(compareDates(), mismatch);
  row.queryParams = JSON.stringify({
    ...JSON.parse(row.queryParams),
    dateCreatedBefore: {
      ...filters.dateCreatedBefore,
      queryType: '<=',
      required: false,
      whenUndefined: 'defaultValue',
      defaultValue: '2020-06-01T00:00:00.000Z',
    },
  });
  await assert.rejects(compareDates(), mismatch);
  row.queryParams = JSON.stringify({ faculty: { type: 'string', path: 'metadata.faculty', required: true } });
  const fixed = { 'metaMetadata.type': to[0], 'metadata.title': { contains: 'River' }, 'metadata.faculty': null };
  for (const criterion of [fixed, { $and: [{ $or: [fixed] }] }]) {
    row.mongoQuery = JSON.stringify(criterion);
    await assert.rejects(compareDates(), mismatch);
  }
  // Date-only bounds are independent of stock contains semantics.
  row.mongoQuery = JSON.stringify({ 'metaMetadata.type': to[0], 'metadata.startDate': null });
  row.queryParams = JSON.stringify({
    startAfter: { type: 'string', path: 'metadata.startDate', queryType: '>', required: true },
    startBefore: { type: 'string', path: 'metadata.startDate', queryType: '<', required: true },
  });
  await compareDates();
  const collection = db.collection('queryproof');
  const moves = [
    { source: 'aim_project_name', target: 'projectName' },
    { source: 'software_equipment', target: 'softwareEquipment' },
  ];
  const verifyMoves = () =>
    verifyResults(db, 'queryproof', row, row, [], [{ to, from: to, moves }], db.collection('priorproof'));
  row.mongoQuery = JSON.stringify({ 'metaMetadata.type': to[0] });
  row.queryParams = '{}';
  await collection.updateOne({ redboxOid: 'required-title' }, { $set: { 'metadata.projectName': 'Synthetic' } });
  await assert.rejects(verifyMoves(), /CONSUMER_REVIEW/);
  await collection.updateOne({ redboxOid: 'later' }, { $set: { 'metadata.softwareEquipment': 'Synthetic' } });
  await verifyMoves();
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
          metadata:
            type === 'rdmp' ? { title: 'Synthetic', ready: 'true', notes: 'Synthetic' } : { title: 'Synthetic' },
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
  const inReview = { ...probe, from: 'review', to: undefined };
  const inFinal = { ...cases[1], from: 'final', to: undefined };
  const firstTransition = { ...probe, operation: undefined };
  const all = {
    records: shared,
    cases: [
      ...cases,
      approve,
      create,
      inReview,
      inFinal,
      firstTransition,
      { ...cases[1], operation: undefined },
      { ...probe, operation: 'return-draft', to: undefined, invalid: 'ready' },
      { ...probe, to: undefined, operation: 'save-draft' },
    ],
  };
  // Omit only the review return from the unguarded workflow.
  await RecordType.update({ name: 'rdmp' }).set({ workflowGuards: {} });
  const withoutReturn = [
    ...all.cases,
    { ...cases[1], from: 'draft' },
    { ...cases[1], from: 'draft', operation: undefined },
    { ...probe, from: 'final', operation: undefined },
    { ...probe, from: 'final', to: 'draft', operation: 'return-draft' },
    { ...probe, from: 'final' },
    { ...probe, from: 'final', to: 'draft', operation: undefined },
  ];
  await assert.rejects(exercise({ records: shared, cases: withoutReturn }), /Missing reachable transition probe/);
  const transitions = { draft: { review: true }, review: { final: true } };
  await RecordType.update({ name: 'rdmp' }).set({
    workflowGuards: { transitions, initialStages: ['draft', 'review'] },
    recordValidation: {
      mode: 'enforce',
      operations: {
        'save-draft': { enabledValidationGroups: ['none'] },
        'return-draft': { enabledValidationGroups: ['none'] },
      },
    },
  });
  await RecordType.update({ name: 'single' }).set({ concurrentModification: { mode: 'strict' } });
  await assert.rejects(
    exercise({ ...all, cases: all.cases.filter(c => c !== inReview) }),
    /Missing in-place operation probe/
  );
  await assert.rejects(
    exercise({ ...all, cases: all.cases.filter(c => c !== firstTransition) }),
    /Missing reachable transition probe/
  );
  await exercise(all);
  await assert.rejects(
    exerciseProbes({ records: shared, cases: [{ ...inReview, denied: inReview.allowed }] }),
    /No refused save/
  );
  // The named draft override accepts empty titles on create, live update
  // and restored update. Ordinary writes must still reject the same input.
  assert.equal(
    await db.collection(sails.models.record.tableName).countDocuments({
      'metaMetadata.type': 'rdmp',
      'workflow.stage': 'draft',
      'metadata.title': '',
    }),
    3
  );
  await assert.rejects(
    exerciseProbes({
      records: shared,
      cases: [{ ...probe, to: undefined, operation: 'save-draft', invalid: 'ready' }],
    }),
    /RECORD_NO_BLOCKING_VALIDATOR/
  );
  await RecordType.update({ name: 'single' }).set({ workflowGuards: { saves: { draft: { roles: ['Admin'] } } } });
  await exerciseProbes({ records: shared, cases: [approve] });
  await RecordType.update({ name: 'single' }).set({
    workflowGuards: { saves: { draft: { roles: ['Researcher'] } } },
  });
  const dual = { ...approve, allowed: ['Admin', 'Researcher'] };
  await exerciseProbes({
    records: shared,
    cases: [
      { ...dual, denied: 'Admin' },
      { ...dual, denied: 'Researcher' },
    ],
  });
  await RecordType.update({ name: 'single' }).set({
    workflowGuards: {},
    concurrentModification: { mode: 'last-write-wins' },
  });
  const setReviewGuard = rule =>
    RecordType.update({ name: 'rdmp' }).set({
      workflowGuards: {
        saves: { review: rule },
        transitions: { ...transitions, review: { final: true, draft: { roles: ['Admin'] } } },
      },
    });
  await setReviewGuard({ roles: ['Researcher'] });
  await assert.rejects(exercise(all), /Missing reachable transition probe/);
  const reverse = {
    ...probe,
    from: 'review',
    to: 'draft',
    operation: undefined,
    allowed: 'Admin',
    denied: 'Researcher',
  };
  const editors = structuredClone(shared);
  for (const r of editors.filter(r => r.step === 'review'))
    r.snapshot.authorization = { editRoles: ['Researcher', 'Admin'], viewRoles: ['Researcher', 'Admin'] };
  const namedReturn = { ...reverse, operation: 'return-draft' };
  const namedOnly = [...all.cases, namedReturn];
  await assert.rejects(exercise({ records: editors, cases: namedOnly }), /Missing reachable transition probe/);
  await exercise({ records: editors, cases: [...namedOnly, reverse] });
  const brandForReturn = BrandingService.getDefault();
  const admin = { username: 'rehearsal-Admin', roles: [RolesService.getRole(brandForReturn, 'Admin')] };
  for (const write of [namedReturn, reverse]) {
    const fresh = structuredClone(editors.find(r => r.step === 'review' && !r.deleted).snapshot);
    delete fresh.metadata.notes;
    fresh.metaMetadata.brandId = brandForReturn.id;
    fresh.redboxOid = require('node:crypto').randomUUID();
    await sails.models.record.create(fresh);
    const { reply } = await browser(brandForReturn, 'rdmp', admin, fresh.metadata, write, fresh.redboxOid);
    if (write.operation) assert.equal(reply.meta.outcome, 'saved');
    else assert.equal(reply.status, 400);
    assert.equal((await RecordsService.getMeta(fresh.redboxOid)).workflow.stage, write.operation ? 'draft' : 'review');
  }
  // Both actors can edit. Only the creator satisfies the named save and
  // transition conditions. Neither denial may change the live or restored record.
  const mine = { condition: '<%= user.username === record.metaMetadata.createdBy %>' };
  await RecordType.update({ name: 'rdmp' }).set({
    workflowGuards: { saves: { review: mine }, transitions: { review: { final: mine } } },
  });
  const combined = { allowed: 'Researcher', denied: 'Researcher', actorSource: 'creator' };
  await exerciseProbes({ records: editors, cases: [inReview, cases[1]].map(c => ({ ...c, ...combined })) });
  await RecordType.update({ name: 'rdmp' }).set({
    workflowGuards: {
      initialStages: ['draft', 'review'],
      transitions: { draft: { review: { condition: '<%= metadata.ready %>' } } },
    },
  });
  await exerciseProbes({ records: shared, cases: [probe, { ...probe, invalid: 'ready' }] });
  await setReviewGuard({ roles: ['Admin'] });
  // Editing requires Researcher and saving requires Admin.
  const joint = structuredClone(editors.filter(r => r.step === 'review'));
  for (const r of joint) r.snapshot.authorization.editRoles = ['Researcher'];
  await exerciseProbes({
    records: joint,
    cases: [{ ...inReview, allowed: ['Researcher', 'Admin'], denied: ['Researcher', 'Guest'] }],
  });
  for (const condition of ['<%= metadata.ready %>', "<%= user.username === 'rehearsal-Admin' %>"]) {
    await setReviewGuard({ condition });
    await exerciseProbes({ records: editors, cases: [reverse] });
  }
  await setReviewGuard({ roles: ['Researcher'] });
  for (const r of editors.filter(r => r.step === 'review'))
    r.snapshot.authorization = { edit: ['legacyuser'], editRoles: ['Admin'], viewRoles: ['Admin', 'Researcher'] };
  for (const actorSource of ['creator', 'firstEditor']) {
    const scoped = all.cases.map(c => (c.from === 'review' ? { ...c, actorSource } : c));
    await exerciseProbes({ records: editors, cases: [...scoped.filter(c => c.from === 'review'), reverse] });
  }
  await RecordType.update({ name: 'rdmp' }).set({ workflowGuards: { initialStages: ['draft'] } });
  await exerciseProbes({ records, cases: [probe] });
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
    // Edit access short-circuits operation validation. Use a separate
    // editable record to prove the operation itself refuses this actor.
    await exerciseProbes({ records: shared, cases: [approve] });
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
  await assert.rejects(exerciseProbes({ records: restricted, cases: [probe] }), /No authorized ordinary editor/);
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
  await assert.rejects(exerciseProbes({ records, cases: [probe] }), /No authorized ordinary editor|No permitted save/);
  const good = structuredClone(records.find(r => r.step === 'review' && !r.deleted));
  good.snapshot.metaMetadata.createdBy = 'long-enough-creator';
  await assert.rejects(
    exerciseProbes({ records: [good, ...records], cases: [inReview] }),
    /No authorized ordinary editor|No permitted save/
  );
  await RecordType.update({ name: 'rdmp' }).set({
    hooks: {
      onCreate: {
        pre: [
          {
            function: 'sails.services.rdmpservice.processRecordCounters',
            options: { counters: [{ field_name: 'ready', strategy: 'global', prefix: '' }] },
          },
        ],
      },
    },
  });
  const brand = BrandingService.getDefault();
  const actor = { username: 'rehearsal-Researcher', roles: [RolesService.getRole(brand, 'Researcher')] };
  const storage = sails.models.record.getDatastore().manager;
  // A broken form must stop a permitted submission before any mutation.
  const { Controllers } = require('@researchdatabox/redbox-core/dist/controllers/RecordController');
  const prototype = Controllers.Record.prototype;
  const originalForm = prototype.getForm;
  const beforeOpen = await sails.models.record.count();
  try {
    for (const envelope of [
      { status: 500, displayErrors: [{ code: 'vocabulary-unavailable' }] },
      { data: {}, meta: { formName: 'draft' } },
    ]) {
      prototype.getForm = function (req, res) {
        return this.sendResp(req, res, envelope);
      };
      await assert.rejects(
        browser(brand, 'rdmp', actor, { title: 'Synthetic', ready: '1', notes: 'Synthetic' }, {}),
        /Record form retrieval failed/
      );
    }
    assert.equal(await sails.models.record.count(), beforeOpen);
  } finally {
    prototype.getForm = originalForm;
  }
  const changes = async capture => {
    await Counter.destroy({ name: 'ready' });
    // Compare every storage collection delta, including audit and hook rows.
    const counts = async () => {
      const result = {};
      for (const { name } of await storage.listCollections({ type: 'collection' }).toArray())
        result[name] = await storage.collection(name).countDocuments();
      return result;
    };
    const before = await counts();
    const response = await browser(
      brand,
      'rdmp',
      actor,
      { title: 'Synthetic', ready: '1', notes: 'Synthetic' },
      {},
      undefined,
      capture
    );
    const reply = capture ? response.reply : response;
    assert.equal(reply.meta.outcome, 'saved');
    const counter = await Counter.findOne({ name: 'ready' });
    assert.equal(Number(counter.value), 1);
    const delta = {};
    for (const [name, count] of Object.entries(await counts())) {
      const added = count - (before[name] ?? 0);
      if (added) delta[name] = added;
    }
    assert.equal(delta[sails.models.record.tableName], 1);
    return [(await RecordsService.getMeta(String(reply.meta.oid))).metadata.ready, counter.value, delta];
  };
  assert.deepEqual(await changes(true), await changes(false));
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
  draft.validationOperations = {
    'return-draft': { allowedTargetSteps: ['draft'], enabledValidationGroups: ['all'] },
    'save-draft': { allowedTargetSteps: [], enabledValidationGroups: ['all'] },
  };
  for (const form of [draft, review])
    form.componentDefinitions.push(
      JSON.parse(JSON.stringify(form.componentDefinitions[0]).replaceAll('title', 'ready'))
    );
  for (const form of [draft, review])
    form.componentDefinitions.find(c => c.name === 'ready').model.config.validators = [];
  for (const form of [draft, review]) {
    const notes = JSON.parse(JSON.stringify(form.componentDefinitions[0]).replaceAll('title', 'notes'));
    if (form === review) notes.model.config.validators = [];
    form.componentDefinitions.push(notes);
  }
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
    fs.copyFileSync(require.resolve('./data-record-v4.json'), path.join(root, 'data-record-v4.json'));
    fs.mkdirSync(path.join(root, 'loader'));
    fs.mkdirSync(path.join(root, 'services'));
    for (const name of ['NamedQueryService', 'ReportsService'])
      fs.writeFileSync(
        path.join(root, 'services', name + '.js'),
        "module.exports = require('@researchdatabox/redbox-core/dist/services/" + name + "');"
      );
    for (const name of [
      'ConsumerResults',
      'ConsumerPaths',
      'ConsumerOutput',
      'V4ReportRenderer',
      'V4NamedQuery',
      'V4Waterline',
      'LegacyTemplate',
    ])
      fs.copyFileSync(
        require.resolve('@researchdatabox/redbox-core/dist/loader/' + name),
        path.join(root, 'loader', name + '.js')
      );
    // The base fixture predates ReportsService's staged named-query lookup.
    // Use the built service alongside the current consumer verifier.
    fs.copyFileSync(
      require.resolve('@researchdatabox/redbox-core/dist/services/ReportsService'),
      path.join(root, 'ReportsService.js')
    );
    fs.copyFileSync(__filename, path.join(root, 'proof.cjs'));
    fs.writeFileSync(
      path.join(root, 'Dockerfile'),
      `FROM ${image}
COPY runtime.cjs proof.cjs data-record-v4.json ./
COPY ReportsService.js ./packages/redbox-core/dist/services/ReportsService.js
COPY loader ./proof-core/loader
COPY services ./proof-core/services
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
