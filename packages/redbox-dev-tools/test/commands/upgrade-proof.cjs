// Called only by gridfs-proof.cjs on its own isolated Mongo server.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { buffer } = require('node:stream/consumers');
const { GridFSBucket, MongoClient } = require('mongodb');
const { migrationSource, upgradeSchema } = require('../../dist/hook-migration/upgrade');
const ts = require('typescript');
const contacts = { contributor_ci: { text_full_name: 'C' }, contributor_data_manager: { text_full_name: 'D' } };
const digest = value => createHash('sha256').update(value).digest('hex');

function compile(source) {
  const exports = {};
  const body = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  new Function('exports', 'require', body)(exports, require);
  return exports;
}

module.exports = async function proof(client, docker, id, checksum, fullMatrix = true) {
  const source = client.db('redbox-portal');
  const storage = client.db('redbox-storage');
  const brand = await source.collection('brandingconfig').findOne({ name: 'default' });
  const other = await source.collection('brandingconfig').insertOne({ name: 'second', css: 'custom' });
  const rules = ['draft', 'review'].map(stage => ({
    from: [stage === 'review' ? 'rdmp' : 'legacy', stage, stage],
    to: stage === 'review' ? ['rdmp', stage, stage] : ['rdmp', 'draftStep', 'draftForm'],
    destination:
      stage === 'draft' ? { packageType: 'rdmp', workflow: { stage: 'draftStep', stageLabel: 'Draft' } } : undefined,
    known: ['planTitle', 'files', ...Object.keys(contacts)],
    moves: [{ source: 'title', target: 'planTitle', shape: 'string' }],
  }));
  const seed = (i, brandId, stage) => ({
    redboxOid: String(i),
    metaMetadata: {
      type: stage === 'review' ? 'rdmp' : 'legacy',
      packageType: 'rdmp',
      form: stage,
      brandId: String(brandId),
    },
    workflow: { stage, stageLabel: 'Initial' },
    metadata: {
      ...(i === 'deleted' ? {} : contacts),
      title: i === 0 ? "O'Brien" : i === 1 ? 'Water & Land' : i === 4 ? 'Zebra' : i === 5 ? 'Apple' : 'synthetic',
      '@context': { title: 'dc:title' },
    },
  });
  const active = storage.collection('record');
  await active.updateOne(
    {},
    {
      $set: {
        redboxOid: 'fixture',
        // An empty draft precedes the populated draft and review records.
        'metadata.title': '',
        'metadata.contributor_ci': contacts.contributor_ci,
        'metadata.contributor_data_manager': contacts.contributor_data_manager,
        'metaMetadata.type': 'legacy',
        'metaMetadata.packageType': 'rdmp',
        'metaMetadata.form': 'draft',
        'metaMetadata.brandId': String(brand._id),
      },
    }
  );
  await active.insertMany(
    Array.from({ length: 104 }, (_, i) => seed(i, i % 4 < 2 ? brand._id : other.insertedId, i % 2 ? 'review' : 'draft'))
  );
  await storage.collection('deletedrecord').insertOne({
    redboxOid: 'deleted',
    deletedRecordMetadata: seed('deleted', other.insertedId, 'draft'),
    dateDeleted: new Date().toISOString(),
  });
  await active.updateMany(
    {},
    { $set: { dateCreated: '2020-01-01T00:00:00.000Z', lastSaveDate: '2020-01-01T00:00:00.000Z' } }
  );
  const consumers = [];
  const { query, report } = structuredClone(require('./rdmp-v4.json'));
  // Positive fixtures use a compatible range instead of stock contains.
  query.queryParams.title.queryType = '>=';
  // This synthetic group spans both the legacy and rdmp source types.
  const mongoQuery = { ...query.mongoQuery, 'metaMetadata.packageType': 'rdmp' };
  delete mongoQuery['metaMetadata.type'];
  const legacyQuery = { ...query, mongoQuery, sort: [{ 'metadata.title': 'ASC' }] };
  const { reportTemplate } = require('@researchdatabox/redbox-core/dist/loader/ConsumerOutput');
  const columns = [
    ...report.columns,
    { label: 'Alias', property: 'metadata.title', template: "${ _.get(data, 'metadata.title', '')}" },
  ];
  for (const model of ['report', 'namedquery']) {
    const name = model === 'report' ? 'rdmpRecords' : 'listRDMPRecords';
    const key = brand._id + '_' + name;
    const field = model === 'report' ? 'columns' : 'resultObjectMapping';
    await source.collection(model).insertOne({
      name,
      key,
      branding: brand._id,
      ...(model === 'report'
        ? { ...report, columns }
        : {
            ...legacyQuery,
            ...Object.fromEntries(
              ['queryParams', 'mongoQuery', 'resultObjectMapping', 'sort'].map(k => [k, JSON.stringify(legacyQuery[k])])
            ),
          }),
    });
    const row = await source.collection(model).findOne({ key });
    for (const column of model === 'report' ? [field] : [field, 'mongoQuery', 'queryParams', 'sort']) {
      const old = JSON.stringify(row[column]);
      consumers.push({
        model,
        key,
        field: column,
        source: 'title',
        target: 'planTitle',
        before: digest(old),
        after:
          model === 'report'
            ? digest(
                JSON.stringify(
                  columns.map(c => ({
                    ...c,
                    ...(c.template ? { template: reportTemplate(c.template, false) } : {}),
                    ...(c.exportTemplate ? { exportTemplate: reportTemplate(c.exportTemplate, true) } : {}),
                  }))
                )
              )
            : digest(
                old.replaceAll('metadata.title', 'metadata.planTitle').replace(/<%=\s*([\w.]+)\s*%>/g, '{{{$1}}}')
              ),
      });
    }
  }
  consumers.push({
    model: 'namedquery',
    key: consumers[1].key,
    field: 'titleMetadataKey',
    source: 'title',
    target: 'planTitle',
    before: digest('null'),
    after: digest(JSON.stringify('planTitle')),
  });
  upgradeSchema.parse({ fingerprint: 'a'.repeat(64), contexts: [], consumers });
  for (const name of ['redbox-storage', 'redbox-portal']) {
    docker('exec', id, 'mongodump', '--quiet', '--db', name, '--out', '/tmp/snapshot');
    docker(
      'exec',
      id,
      'mongorestore',
      '--quiet',
      '--nsInclude',
      name + '.*',
      '--nsFrom',
      name + '.*',
      '--nsTo',
      'target-' + name + '.*',
      '/tmp/snapshot'
    );
  }
  let db = client.db('target-redbox-storage'),
    portal = client.db('target-redbox-portal');
  // Exercise the generated Waterline calls over the restored native collections.
  const brands = portal.collection('brandingconfig'),
    history = portal.collection('brandingconfighistory');
  const brandingconfig = {
    findOne: async filter => ({ ...(await brands.findOne(filter)), id: String(brand._id) }),
    updateOne: ({ id, ...filter }) => ({
      set: async fields => brands.findOneAndUpdate({ _id: brand._id, ...filter }, { $set: fields }),
    }),
  };
  const brandingconfighistory = { findOne: filter => history.findOne(filter), create: row => history.insertOne(row) };
  const theme = compile(
    require('../../dist/hook-migration/theme').themeMigration('$primary: #123456;', 'fixture').source
  );
  const { BrandingThemeCssService } = require('@researchdatabox/redbox-core');
  const services = { brandingthemecssservice: new BrandingThemeCssService.Services.BrandingThemeCss() };
  for (let i = 0; i < 2; i++)
    await theme.MigrationExports[0].up({ context: { models: { brandingconfig, brandingconfighistory }, services } });
  assert.equal(await history.countDocuments(), 1);
  assert.equal((await brands.findOne({ name: 'default' })).variables.primary, '#123456');
  assert.equal((await brands.findOne({ name: 'second' })).css, 'custom');
  const generated = compile(migrationSource({ identity: { name: 'fixture' }, upgrade: { consumers } }, rules).source);
  for (const { before, after } of generated.fixtures)
    assert.deepEqual(generated.transforms.get(before.metaMetadata.type)(before), after);
  let audits = 0;
  let stop = 'before',
    writes = 0;
  const manager = {
    collection(name) {
      const collection = db.collection(name);
      const update = collection.updateOne.bind(collection);
      collection.updateOne = async (...args) => {
        if (name === 'recordaudit' && stop === 'before') throw Error('interrupt');
        const result = await update(...args);
        writes++;
        if (name === 'recordaudit' && result.upsertedCount) audits++;
        if (stop === 'middle' && audits === 50 && args[1].$unset) throw Error('interrupt');
        if (stop === 'batch' && audits === 101 && name === 'recordaudit') throw Error('interrupt');
        if (name === 'recordaudit' && stop === 'after') throw Error('interrupt');
        return result;
      };
      return collection;
    },
  };
  const models = Object.fromEntries(
    ['record', 'deletedrecord', 'recordaudit', 'brandingconfig'].map(tableName => [
      tableName,
      { tableName, getDatastore: () => ({ manager: tableName === 'brandingconfig' ? portal : manager }) },
    ])
  );
  const run = () => generated.recordMigration.up({ context: { models } });
  for (stop of ['before', 'after', 'middle', 'batch']) await assert.rejects(run, /RECORD_UPGRADE_FAILED/);
  // Restart with an audit already persisted and its cleanup still pending.
  await client.close();
  docker('restart', id);
  const resumed = await MongoClient.connect('mongodb://' + docker('port', id, '27017/tcp'));
  try {
    db = resumed.db('target-redbox-storage');
    portal = resumed.db('target-redbox-portal');
    stop = '';
    const solr = {
      name: 'legacyPlans',
      key: brand._id + '_legacyPlans',
      branding: brand._id,
      reportSource: 'solr',
      solrQuery: { baseQuery: 'q=metaMetadata_type:legacy', searchCore: 'default' },
      columns: [{ property: 'title', template: '${data.title}' }],
    };
    const { insertedId: solrId } = await portal.collection('report').insertOne(solr);
    await assert.rejects(run, /CONSUMER_REVIEW Solr report legacyPlans .*Migrate manually/);
    assert.deepEqual(await portal.collection('report').findOne({ _id: solrId }), solr);
    await portal.collection('report').deleteOne({ _id: solrId });
    // The v4 plural alias is a record consumer. Never skip it or publish
    // a linked report before the stored collection name has been reviewed.
    const legacyQueries = portal.collection('namedquery');
    const linkedQuery = { key: consumers[1].key };
    await legacyQueries.updateOne(linkedQuery, { $set: { collectionName: 'records' } });
    const pluralHash = (await portal.command({ dbHash: 1 })).md5;
    await assert.rejects(run, /CONSUMER_REVIEW .*collectionName records to record/);
    assert.equal((await portal.command({ dbHash: 1 })).md5, pluralHash);
    await legacyQueries.updateOne(linkedQuery, { $set: { collectionName: 'record' } });
    await run();
    const reportRow = await portal.collection('report').findOne({ key: consumers[0].key });
    await portal.collection('report').updateOne({ _id: reportRow._id }, { $set: { columns } });
    // Correct digests alone must not authorise an output regression.
    const named = portal.collection('namedquery');
    const saved = await named.findOne({ key: consumers[1].key });
    // The unrestricted migration above exercises the apostrophe in the first
    // populated draft. A review-only query must skip it and render the ampersand.
    const { verifyResults } = require('@researchdatabox/redbox-core/dist/loader/ConsumerResults');
    const verifyStage = stage =>
      verifyResults(
        db,
        'record',
        { ...saved, mongoQuery: JSON.stringify({ ...JSON.parse(saved.mongoQuery), 'workflow.stage': stage }) },
        {
          ...saved,
          ...legacyQuery,
          sort: JSON.stringify(legacyQuery.sort),
          mongoQuery: { ...legacyQuery.mongoQuery, 'workflow.stage': stage },
        },
        [{ before: { columns }, after: reportRow }],
        [rules[1]],
        require('@researchdatabox/redbox-core/dist/loader/ConsumerSnapshot').consumerSnapshot(db, rules).records
      );
    assert.deepEqual(JSON.parse(saved.sort), [{ 'metadata.planTitle': 'ASC' }]);
    assert(!JSON.stringify(saved).includes('metadata.title'));
    const queryService = require('@researchdatabox/redbox-core/dist/services/NamedQueryService');
    const verifier = new queryService.Services.NamedQueryService();
    verifier.getModel = () => ({ native: callback => callback(null, db.collection('record')) });
    verifier.updateChronicle = () => {};
    const result = await verifier.performNamedQueryFromConfig(
      queryService.readNamedQueryConfig(saved),
      {},
      { id: String(brand._id) },
      0,
      100
    );
    const ordered = result.records.map(r => r.title).filter(t => ['Zebra', 'Apple'].includes(t));
    assert.deepEqual(ordered, ['Apple', 'Zebra']);
    await db
      .collection('record')
      .updateOne({ redboxOid: '1' }, { $set: { 'metadata.planTitle': 'CO<sub>2</sub> flux' } });
    await assert.rejects(verifyStage('review'), /CONSUMER_REVIEW/);
    await db.collection('record').updateOne({ redboxOid: '1' }, { $set: { 'metadata.planTitle': 'Water & Land' } });
    await verifyStage('review');
    await assert.rejects(verifyStage('absent'), /CONSUMER_REVIEW/);
    // An omitted definition with a stale sort must fail before any write.
    const omitted = {
      ...saved,
      key: saved.key + '_unlisted',
      name: 'unlisted',
      sort: JSON.stringify(legacyQuery.sort),
    };
    delete omitted._id;
    const { insertedId } = await named.insertOne(omitted);
    const beforeOmitted = (await portal.command({ dbHash: 1 })).md5;
    await assert.rejects(run(), /CONSUMER_REVIEW/);
    assert.equal((await portal.command({ dbHash: 1 })).md5, beforeOmitted);
    await named.deleteOne({ _id: insertedId });
    const withoutTitle = JSON.parse(saved.resultObjectMapping);
    delete withoutTitle.title;
    await named.updateOne({ _id: saved._id }, { $set: { resultObjectMapping: JSON.stringify(withoutTitle) } });
    const partial = consumers.filter(p => p.field !== 'resultObjectMapping');
    const rejected = compile(
      migrationSource({ identity: { name: 'fixture' }, upgrade: { consumers: partial } }, rules).source
    );
    const unchanged = (await portal.command({ dbHash: 1 })).md5;
    await assert.rejects(rejected.recordMigration.up({ context: { models } }), /CONSUMER_REVIEW/);
    assert.equal((await portal.command({ dbHash: 1 })).md5, unchanged);
    await named.updateOne({ _id: saved._id }, { $set: { resultObjectMapping: saved.resultObjectMapping } });
    await run();
    const count = writes;
    const configHash = (await portal.command({ dbHash: 1 })).md5;
    await run();
    assert.equal(writes, count);
    assert.equal((await portal.command({ dbHash: 1 })).md5, configHash);
    assert.equal(await db.collection('recordaudit').countDocuments(), 106);
    // Include resumed writes on both sides of the audit upsert. Compare
    // snapshots without printing protected record contents on failure.
    for await (const entry of db.collection('recordaudit').find({})) {
      const row = await db.collection(entry.collection).findOne({ _id: entry.rowId });
      const baseline = entry.collection === 'deletedrecord' ? row.deletedRecordMetadata : row;
      assert(require('node:util').isDeepStrictEqual(entry.record, baseline), 'Incorrect migration audit baseline');
    }
    assert.equal(
      await db.collection('record').countDocuments({
        'metaMetadata.type': 'rdmp',
        _pendingUpgrade: { $exists: false },
        'metadata.planTitle': { $exists: true },
      }),
      105
    );
    const restored = (await db.collection('deletedrecord').findOne({})).deletedRecordMetadata;
    assert.deepEqual(restored.metadata, { planTitle: 'synthetic', '@context': { title: 'dc:title' } });
    assert.equal(restored.metaMetadata.packageType, 'rdmp');
    assert.equal(restored.workflow.stageLabel, 'Draft');
    assert.equal(restored.workflow.stage, 'draftStep');
    assert.equal(restored.metaMetadata.form, 'draftForm');
    assert.equal(digest(await buffer(new GridFSBucket(db).openDownloadStreamByName('fixture/legacy'))), checksum);
    for (const patch of consumers) {
      const row = await portal.collection(patch.model).findOne({ key: patch.key });
      assert.equal(digest(JSON.stringify(row[patch.field])), patch.after);
    }
    const query = await portal.collection('namedquery').findOne({ key: consumers[1].key });
    global._ = require('lodash');
    const { NamedQueryService } = require('@researchdatabox/redbox-core/dist/services/NamedQueryService').Services;
    const service = Object.create(NamedQueryService.prototype);
    const criteria = service.setParamsInQuery(JSON.parse(query.mongoQuery), JSON.parse(query.queryParams), {
      title: 'synthetic',
    });
    const record = await db
      .collection('record')
      .findOne(service.toNativeMongoCriteria(criteria, JSON.parse(query.queryParams)));
    assert(record && criteria['metadata.planTitle']);
    const mapping = JSON.parse(query.resultObjectMapping);
    assert.equal(service.runTemplate(mapping.title, { record }), 'synthetic');
    assert.equal(service.runTemplate(mapping.oid, { record }), record.redboxOid);
    record.metadata.planTitle = "O'Brien & <Smith>";
    assert.equal(service.runTemplate(mapping.title, { record }), record.metadata.planTitle);
    const original = resumed.db('redbox-storage');
    assert.equal(await original.collection('record').countDocuments({ 'metaMetadata.type': 'legacy' }), 53);
    assert.equal(await original.collection('recordaudit').countDocuments(), 0);
    await dataRecordReport(db, portal, brand._id, models);
    await dateExtrema(resumed.db('date-extrema'));
    await stockBaseline(resumed);
    if (fullMatrix) {
      for (const [move, rename] of [
        [true, false],
        [false, true],
        [true, true],
      ])
        await stockConsumers(resumed, move, rename);
      await stockConsumers(resumed, true, false, 'populated');
      for (const mode of ['display-first', 'display-last', 'csv-first', 'csv-last', 'csv-page'])
        await stockConsumers(resumed, true, false, mode);
      for (const mode of ['status', 'contains', 'identity']) await stockConsumers(resumed, false, true, mode);
    } else {
      await stockConsumers(resumed, true, true);
    }
    const edited = portal.collection('report');
    await edited.updateOne({ key: consumers[0].key }, { $set: { columns: [{ property: 'custom' }] } });
    await assert.rejects(run, /CONSUMER_REVIEW/);
    assert.equal(await edited.countDocuments({ 'columns.property': 'custom' }), 1);
  } finally {
    await resumed.close();
  }
  console.log('Restored multi-brand migration resumed, no duplicate writes, GridFS checksum unchanged.');
};

// v4.6.1 listDRRecords returns the whole metadata object, without RDMP aliases.
async function dataRecordReport(db, portal, branding, models) {
  const { query, report } = structuredClone(require('./data-record-v4.json'));
  // A caller can replace or omit this placeholder. The report patch below
  // must still be applied even though the stored stage excludes the draft.
  query.mongoQuery['workflow.stage'] = 'other';
  query.queryParams.stage = { type: 'string', path: 'workflow.stage', whenUndefined: 'ignore' };
  report.filter.push({ type: 'text', paramName: 'stage' });
  query.queryParams.title.required = true;
  query.queryParams.title.queryType = '>=';
  const { reportTemplate } = require('@researchdatabox/redbox-core/dist/loader/ConsumerOutput');
  const { queryName } = report.databaseQuery;
  await portal.collection('namedquery').insertOne({
    ...query,
    name: queryName,
    key: branding + '_' + queryName,
    branding,
    ...Object.fromEntries(['mongoQuery', 'queryParams', 'resultObjectMapping'].map(k => [k, JSON.stringify(query[k])])),
  });
  const key = branding + '_dataRecords';
  const templates = [
    '${data.metadata.description}',
    "${ _.get(data, 'metadata.description', '')}",
    "<%= _.get(data, 'metadata.description') %>",
    '<%= data.metadata.description %>',
    '<%= metadata.description %>',
    '${metadata.description}',
  ];
  const columns = [
    ...report.columns,
    { label: 'Title', property: 'title', template: '<%= data.title %>' },
    { label: 'Value', property: 'metadata.description', exportTemplate: '${data.recordTableMeta.val}' },
    { label: 'People', property: 'metadata.people', multivalue: true, template: '${data.recordTableMeta.val.name}; ' },
    {
      label: 'Description',
      property: 'metadata.description',
      template: '${data.recordTableMeta.col.label} - ${data.metadata.description}',
    },
    ...templates.map(template => ({
      label: 'Description',
      property: 'metadata.description',
      template,
      exportTemplate: template,
    })),
  ];
  await portal.collection('report').insertOne({ ...report, branding, key, name: 'dataRecords', columns });
  const context = ['dataRecord', 'draft', 'dataRecord-1.0-draft'];
  await db.collection('record').insertOne({
    metaMetadata: { brandId: String(branding), type: context[0], form: context[2] },
    workflow: { stage: context[1] },
    metadata: { title: "O'Brien", description: 'Water & Land', people: [{ name: 'Alice' }, { name: 'Bob' }] },
    redboxOid: 'data-record',
    dateCreated: '2020-01-01T00:00:00.000Z',
    lastSaveDate: '2020-01-01T00:00:00.000Z',
  });
  const after = columns.map(c => {
    if (c.property !== 'metadata.description')
      return {
        ...c,
        ...(c.template ? { template: reportTemplate(c.template, false) } : {}),
        ...(c.exportTemplate ? { exportTemplate: reportTemplate(c.exportTemplate, true) } : {}),
      };
    const property = 'metadata.summary';
    if (c.label === 'Value') return { ...c, property, exportTemplate: '{{{recordTableMeta.val}}}' };
    if (!c.exportTemplate) return { ...c, property, template: '{{recordTableMeta.col.label}} - {{metadata.summary}}' };
    return { ...c, property, template: '{{metadata.summary}}', exportTemplate: '{{{metadata.summary}}}' };
  });
  const move = { source: 'description', target: 'summary' };
  const patch = {
    model: 'report',
    key,
    field: 'columns',
    ...move,
    before: digest(JSON.stringify(columns)),
    after: digest(JSON.stringify(after)),
  };
  const rules = [
    {
      from: context,
      to: context,
      sourcePackageType: 'dataRecord',
      known: ['title', 'summary', 'people'],
      moves: [{ ...move, shape: 'string' }],
    },
  ];
  const generated = compile(
    migrationSource({ identity: { name: 'fixture' }, upgrade: { consumers: [patch] } }, rules).source
  );
  for (let i = 0; i < 2; i++) await generated.recordMigration.up({ context: { models } });
  const persisted = await portal.collection('report').findOne({ key });
  assert.deepEqual(persisted.columns, after);
  assert(!JSON.stringify(persisted).includes('metadata.description'));
}

// Stock definitions from v4.6.1 config/namedQuery.js and config/report.js.
async function stockConsumers(client, move, rename, status = false) {
  const { queries, reports } = structuredClone(require('./stock-consumers-v4.json'));
  // Keep stock search semantics for the static rejection cases only.
  for (const q of Object.values(queries))
    if (q.queryParams?.title && !['contains', 'populated'].includes(status)) q.queryParams.title.queryType = '>=';
  queries.listDraftInactiveRDMPRecords.queryParams.lastSaveDateToCheck = {
    type: 'string',
    queryType: '<=',
    path: 'lastSaveDate',
    whenUndefined: 'defaultValue',
    defaultValue: '2021-01-01T00:00:00.000Z',
  };
  if (status === 'contains') queries.listRDMPRecords.queryParams.title.defaultValue = 'River';
  if (status === 'identity') queries.listRDMPRecords.resultObjectMapping.identity = '<%= record.id %>';
  if (status === 'status') {
    Object.assign(queries.listRDMPRecords.resultObjectMapping, {
      status: '<%= record.workflow.stage %>',
      statusLabel: '<%= record.workflow.stageLabel %>',
    });
    reports.rdmpRecords.columns.push(
      { label: 'Status', property: 'metadata.status' },
      { label: 'Status label', property: 'metadata.statusLabel' }
    );
  }
  const { reportTemplate } = require('@researchdatabox/redbox-core/dist/loader/ConsumerOutput');
  const db = client.db('stock-' + move + '-' + rename + '-' + status);
  const branding = '012345678901234567890123';
  const from = ['rdmp', 'draft', 'default-1.0-draft'];
  const to = rename ? ['managementPlan', 'editing', 'planForm'] : from;
  const rule = {
    from,
    to,
    sourcePackageType: 'rdmp',
    destination: rename ? { packageType: 'plan', workflow: { stage: to[1], stageLabel: 'Editing' } } : undefined,
    known: [move ? 'planTitle' : 'title', ...Object.keys(contacts)],
    moves: move ? [{ source: 'title', target: 'planTitle', shape: 'string' }] : [],
  };
  const consumers = [];
  const approve = (model, key, field, src, dst) => {
    if (src === dst) return;
    consumers.push({
      model,
      key,
      field,
      source: move ? 'title' : 'rdmp',
      target: move ? 'planTitle' : 'managementPlan',
      before: digest(JSON.stringify(src)),
      after: digest(JSON.stringify(dst)),
    });
  };
  for (const [name, q] of Object.entries(queries)) {
    const key = branding + '_' + name;
    const row = { name, key, branding, ...q };
    for (const field of ['mongoQuery', 'resultObjectMapping', 'queryParams', 'sort']) {
      row[field] = JSON.stringify(q[field]) ?? '';
      if (q.mongoQuery['metaMetadata.type'] !== 'rdmp') continue;
      let next = row[field].replace(/<%=\s*([\w.]+)\s*%>/g, '{{{$1}}}');
      if (move) next = next.replaceAll('metadata.title', 'metadata.planTitle');
      if (rename && field === 'mongoQuery')
        next = next.replace('"rdmp"', '"managementPlan"').replace('"draft"', '"editing"');
      approve('namedquery', key, field, row[field], next);
    }
    if (move && ['listDraftInactiveRDMPRecords', 'listRDMPRecords'].includes(name))
      approve('namedquery', key, 'titleMetadataKey', null, 'planTitle');
    await db.collection('namedquery').insertOne(row);
  }
  for (const [name, r] of Object.entries(reports)) {
    const key = branding + '_' + name;
    await db.collection('report').insertOne({ name, key, branding, ...r });
    if (name === 'rdmpRecords')
      approve(
        'report',
        key,
        'columns',
        r.columns,
        r.columns.map(c => ({
          ...c,
          ...(c.template ? { template: reportTemplate(c.template, false) } : {}),
          ...(c.exportTemplate ? { exportTemplate: reportTemplate(c.exportTemplate, true) } : {}),
        }))
      );
  }
  const cell = /^(display|csv)-(first|last|page)$/.exec(status);
  const changed = cell?.[1] === 'display' ? 'Effects of <i>Eucalyptus</i> on rainfall' : '+1.5°C warming projections';
  const titles = cell
    ? ['Sample', changed]
    : ['River sample', 'Zebra', 'Apple', status === 'contains' ? 'river' : 'Mango'];
  if (cell?.[2] === 'first') titles.reverse();
  if (cell?.[2] === 'page') titles.unshift(...Array(100).fill('Sample'));
  const seed = {
    metaMetadata: { type: 'rdmp', packageType: 'rdmp', form: from[2], brandId: branding },
    workflow: { stage: 'draft' },
    dateCreated: '2020-01-01T00:00:00.000Z',
    lastSaveDate: '2020-01-01T00:00:00.000Z',
  };
  await db
    .collection('record')
    .insertMany(titles.map((title, i) => ({ ...seed, redboxOid: String(i + 1), metadata: { ...contacts, title } })));
  if (status === 'populated') {
    // The case-sensitive counterexample is beyond both the first sample
    // and the first page. Defaults alone produce identical results.
    const titles = [...Array(100).fill('Unrelated'), 'PrivateNeedle', 'privateneedle draft'];
    await db.collection('record').insertMany(
      titles.map((title, i) => ({
        ...seed,
        redboxOid: 'later' + i,
        metadata: { ...contacts, title },
      }))
    );
  }
  const models = Object.fromEntries(
    ['record', 'deletedrecord', 'recordaudit', 'brandingconfig'].map(tableName => [
      tableName,
      { tableName, getDatastore: () => ({ manager: db }) },
    ])
  );
  let skipped;
  const run = (patches, rules = [rule]) => {
    const upgrade = upgradeSchema.parse({
      contexts: rename ? [{ from, to, sourcePackageType: 'rdmp' }] : [],
      fingerprint: 'a'.repeat(64),
      consumers: patches,
    });
    const generated = compile(migrationSource({ identity: { name: 'fixture' }, upgrade }, rules).source);
    return generated.recordMigration.up({ context: { models, log: { info: (_, counts) => (skipped = counts) } } });
  };
  await assert.rejects(run(consumers.filter(p => p.model !== 'report')), /CONSUMER_REVIEW/);
  if (rename)
    await assert.rejects(
      run(consumers.filter(p => !p.key.endsWith('_listDraftInactiveRDMPRecords'))),
      /CONSUMER_REVIEW/
    );
  if (move) await assert.rejects(run(consumers.filter(p => p.field !== 'titleMetadataKey')), /CONSUMER_REVIEW/);
  if (cell || status === 'populated') {
    const definitions = async () =>
      Promise.all(['namedquery', 'report'].map(model => db.collection(model).find().sort({ _id: 1 }).toArray()));
    const prior = await definitions();
    for (let i = 0; i < 2; i++) {
      await assert.rejects(run(consumers), {
        message: cell
          ? 'CONSUMER_REVIEW column 2 ' + (cell[1] === 'display' ? 'markup' : 'CSV escaping') + ' count 1'
          : 'CONSUMER_REVIEW contains on metadata.title is case-insensitive in v5',
      });
      assert.deepEqual(await definitions(), prior);
    }
    return;
  }
  if (status) {
    for (let i = 0; i < 2; i++) await assert.rejects(run(consumers), /CONSUMER_REVIEW/);
    assert.equal(await db.collection('record').countDocuments({ 'workflow.stage': 'editing' }), 4);
    return;
  }
  await run(consumers);
  assert.deepEqual(skipped, { skippedQueries: 5, skippedReports: 5 });
  const hash = (await db.command({ dbHash: 1 })).md5;
  await run(consumers);
  assert.equal((await db.command({ dbHash: 1 })).md5, hash);
  for (const p of consumers) {
    const row = await db.collection(p.model).findOne({ key: p.key });
    assert.equal(digest(JSON.stringify(row[p.field])), p.after);
  }
  if (move && !rename) {
    for (const [type, queryName, reportName, stages] of [
      ['dataRecord', 'listDRRecords', 'dataRecords', ['draft']],
      [
        'dataPublication',
        'listDPRecords',
        'dataPublications',
        ['draft', 'queued', 'embargoed', 'published', 'retired'],
      ],
    ]) {
      consumers.length = 0;
      const rules = [];
      for (const stage of stages) {
        const context = [type, stage, type + '-1.0-' + stage];
        rules.push({
          from: context,
          to: context,
          sourcePackageType: type,
          moves: stage === 'draft' ? rule.moves : [],
          known: [stage === 'draft' ? 'planTitle' : 'title'],
        });
        const titles =
          type === 'dataRecord'
            ? ['Zebra', 'Apple', 'Mango', ...Array.from({ length: 100 }, (_, i) => 'Sample ' + i)]
            : [stage + ' paper'];
        for (const title of titles)
          await db.collection('record').insertOne({
            ...seed,
            redboxOid: type + stage + title,
            metadata: { title },
            workflow: { stage },
            metaMetadata: { type, packageType: type, form: context[2], brandId: branding },
          });
      }
      const key = branding + '_' + queryName;
      const query = await db.collection('namedquery').findOne({ key });
      for (const field of ['queryParams', 'mongoQuery'])
        approve(
          'namedquery',
          key,
          field,
          query[field],
          query[field].replaceAll('metadata.title', 'metadata.planTitle')
        );
      approve('namedquery', key, 'titleMetadataKey', null, 'planTitle');
      const columns = reports[reportName].columns;
      approve(
        'report',
        branding + '_' + reportName,
        'columns',
        columns,
        columns.map(c => ({
          ...c,
          ...(c.template ? { template: reportTemplate(c.template, false) } : {}),
          ...(c.exportTemplate ? { exportTemplate: reportTemplate(c.exportTemplate, true) } : {}),
        }))
      );
      for (let n = 0; n < 2; n++) {
        if (stages.length > 1) await assert.rejects(run(consumers, rules), /CONSUMER_REVIEW/);
        else await run(consumers, rules);
      }
      if (stages.length > 1) assert.deepEqual(await db.collection('namedquery').findOne({ key }), query);
    }
  }
  if (rename && !move) {
    const named = db.collection('namedquery');
    const name = 'scopedDraft';
    const key = branding + '_' + name;
    const mongoQuery = JSON.stringify({ 'metaMetadata.packageType': 'rdmp', 'metaMetadata.form': from[2] });
    const expected = JSON.stringify({ 'metaMetadata.packageType': 'plan', 'metaMetadata.form': to[2] });
    const { _id, ...draft } = await named.findOne({ name: 'listDraftInactiveRDMPRecords' });
    await named.insertOne({ ...draft, name, key, mongoQuery });
    await assert.rejects(run(consumers), /CONSUMER_REVIEW/);
    approve('namedquery', key, 'mongoQuery', mongoQuery, expected);
    await run(consumers);
    assert.equal((await named.findOne({ key })).mongoQuery, expected);
  }
  if (move && rename) {
    const { consumerSnapshot } = require('@researchdatabox/redbox-core/dist/loader/ConsumerSnapshot');
    await consumerSnapshot(db, [rule]).records.deleteOne({ redboxOid: '1' });
    await assert.rejects(run(consumers), /CONSUMER_REVIEW/);
  }
}

// v4 stores moment().format() strings. The only review-stage witness and
// the incompatible CSV cell are both on the exclusive upper boundary.
async function dateExtrema(db) {
  const moment = require('moment');
  const { verifyResults } = require('@researchdatabox/redbox-core/dist/loader/ConsumerResults');
  const { reportTemplate } = require('@researchdatabox/redbox-core/dist/loader/ConsumerOutput');
  const branding = '012345678901234567890123';
  const path = 'metaMetadata.createdOn';
  const query = {
    branding,
    name: 'byCreation',
    collectionName: 'record',
    brandIdFieldPath: 'metaMetadata.brandId',
    mongoQuery: JSON.stringify({ 'metaMetadata.type': 'rdmp', [path]: null }),
    resultObjectMapping: '{}',
    sort: '[{"redboxOid":"ASC"}]',
    queryParams: JSON.stringify({
      after: { type: 'string', path, queryType: '>', required: true },
      before: { type: 'string', path, queryType: '<', required: true },
    }),
  };
  const columns = [{ label: 'Title', property: 'title', template: '${ data.title }' }];
  const before = {
    branding,
    name: 'createdPlans',
    reportSource: 'database',
    title: 'Plans',
    databaseQuery: { queryName: query.name },
    filter: [{ type: 'date-range', paramName: 'created', database: { fromProperty: 'after', toProperty: 'before' } }],
    columns,
  };
  const after = { ...before, columns: columns.map(c => ({ ...c, template: reportTemplate(c.template, false) })) };
  const rules = ['draft', 'review'].map(stage => ({
    to: ['rdmp', stage, stage],
    from: ['rdmp', stage, stage],
    moves: [],
  }));
  for (const [table, format] of Object.entries({
    localSeconds: date => date.local().format('YYYY-MM-DDTHH:mm:ss'),
    localMinutes: date => date.local().format('YYYY-MM-DDTHH:mm'),
    zonedMinutes: date => date.utcOffset(630).format('YYYY-MM-DDTHH:mmZ'),
    offset: date => date.utcOffset(630).format(),
    utc: date => date.utc().format(),
    millis: date => date.toISOString(),
  })) {
    const records = db.collection(table);
    await records.insertMany(
      Array.from({ length: 12 }, (_, i) => {
        const stage = i === 11 ? 'review' : 'draft';
        const createdOn = format(moment.utc([2020, 0, i + 1, 12]));
        return {
          redboxOid: 'oid' + i,
          metaMetadata: { brandId: branding, type: 'rdmp', form: stage, createdOn },
          workflow: { stage },
          metadata: { title: 'Study ' + i },
          dateCreated: createdOn,
          lastSaveDate: createdOn,
        };
      })
    );
    const verify = () => verifyResults(db, table, query, query, [{ before, after }], rules, db.collection('prior'));
    await verify();
    if (table === 'millis') {
      // This report exposes no filter. Its named query's fixed window
      // excludes the first record even during the full-range comparison.
      const fixed = {
        ...query,
        queryParams: JSON.stringify({
          after: {
            type: 'string',
            path,
            queryType: '>',
            whenUndefined: 'defaultValue',
            defaultValue: '2020-01-01T12:00:00.000Z',
          },
          before: {
            type: 'string',
            path,
            queryType: '<',
            whenUndefined: 'defaultValue',
            defaultValue: '2021-01-01T00:00:00.000Z',
          },
        }),
      };
      const prior = db.collection('prior');
      const window = { before: { ...before, filter: [] }, after: { ...after, filter: [] } };
      // Only the direct query sees this CSV-sensitive value. An exposed
      // report must still detect it when linked alongside the fixed one.
      await records.updateOne({ redboxOid: 'oid0' }, { $set: { 'metadata.title': '+outside the report' } });
      await verifyResults(db, table, fixed, fixed, [window], rules, prior);
      await assert.rejects(
        verifyResults(db, table, fixed, fixed, [window, { before, after }], rules, prior),
        /CSV escaping/
      );
      await records.updateOne({ redboxOid: 'oid0' }, { $set: { 'metadata.title': 'Study 0' } });
      // A synthetic upper bound shares its path with a static lower bound.
      const upper = {
        ...query,
        mongoQuery: JSON.stringify({ 'metaMetadata.type': 'rdmp', [path]: { '>': '2020-01-01T12:00:00.000Z' } }),
        queryParams: JSON.stringify({ before: JSON.parse(fixed.queryParams).before }),
      };
      await verifyResults(db, table, upper, upper, [window, { before, after }], rules, prior);
    }
    // Force both engines to omit the same endpoint. Agreement alone must
    // not be sufficient for the full-range report to pass.
    const { Services } = require('@researchdatabox/redbox-core/dist/services/ReportsService');
    const renderer = Services.Reports.prototype;
    const build = renderer.buildNamedQueryParamMap;
    try {
      renderer.buildNamedQueryParamMap = function (...args) {
        return { ...build.apply(this, args), before: format(moment.utc([2020, 0, 12, 12])) };
      };
      await assert.rejects(verify, /incomplete date range/);
    } finally {
      renderer.buildNamedQueryParamMap = build;
    }
    await records.updateOne({ redboxOid: 'oid11' }, { $set: { 'metadata.title': '+1.5°C warming projections' } });
    await assert.rejects(verify, /CSV escaping/);
    // This interior value is beyond the first eight distinct samples.
    await records.updateOne({ redboxOid: 'oid9' }, { $set: { 'metaMetadata.createdOn': '2020-01-10Tinvalid' } });
    await assert.rejects(verify, /unsupported date range format/);
  }
}

// Known v4.6.1 results. Each stock query gets two matches, then a filter
// retaining only the first. Lowercase "river" must not match "River".
async function stockBaseline(client) {
  const { legacyQuery } = require('@researchdatabox/redbox-core/dist/loader/V4NamedQuery');
  const { queries } = require('./stock-consumers-v4.json');
  const db = client.db('v4-baseline');
  const brand = { id: '012345678901234567890123' };
  for (const [name, q] of Object.entries(queries)) {
    const rows = db.collection(name);
    const user = q.collectionName === 'user';
    const date = '2020-01-01T00:00:00.000Z';
    for (const i of [1, 2])
      await rows.insertOne(
        user
          ? {
              username: 'user' + i,
              name: 'User' + i,
              email: 'example' + i + '@example.invalid',
              type: i === 1 ? 'local' : 'oidc',
              createdAt: date,
              updatedAt: date,
              lastLogin: date,
            }
          : {
              redboxOid: 'record' + i,
              metaMetadata: {
                brandId: brand.id,
                type: q.mongoQuery['metaMetadata.type'] ?? 'workspace',
                packageType: 'workspace',
              },
              workflow: { stage: q.mongoQuery['workflow.stage'] ?? 'draft' },
              metadata: { ...contacts, title: i === 1 ? 'River' : 'river', embargoUntil: date },
              dateCreated: date,
              lastSaveDate: name === 'listDraftInactiveRDMPRecords' && i === 2 ? '2022-01-01T00:00:00.000Z' : date,
            }
      );
    const run = await legacyQuery(rows, db.collection('originals'), q);
    if (name === 'listRDMPRecords') {
      const identity = await legacyQuery(rows, db.collection('originals'), {
        ...q,
        resultObjectMapping: { identity: '<%= record.id %>' },
      });
      const original = await rows.findOne({ redboxOid: 'record1' });
      assert.equal(
        (await identity({ title: 'River' }, brand, 0, 1)).records[0].metadata.identity,
        String(original._id)
      );
    }
    const params = user
      ? { userType: 'local' }
      : name === 'listDraftInactiveRDMPRecords'
        ? { lastSaveDateToCheck: String(-Math.floor((Date.now() - Date.parse('2021-01-01')) / 86400000)) }
        : { title: 'River' };
    for (const [filter, expected] of [
      [{}, [1, 2]],
      [params, [1]],
    ]) {
      const page = await run(filter, brand, 0, 10);
      assert.equal(page.summary.numFound, expected.length, name);
      assert.deepEqual(
        Array.from(page.records, r => (user ? r.metadata.username : r.oid)),
        expected.map(i => (user ? 'user' : 'record') + i),
        name
      );
    }
  }
}
