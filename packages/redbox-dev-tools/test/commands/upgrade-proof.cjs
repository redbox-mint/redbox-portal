// Called only by gridfs-proof.cjs on its own isolated Mongo server.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { buffer } = require('node:stream/consumers');
const { GridFSBucket, MongoClient } = require('mongodb');
const { migrationSource, upgradeSchema } = require('../../dist/hook-migration/upgrade');
const ts = require('typescript');
const digest = value => createHash('sha256').update(value).digest('hex');

function compile(source) {
  const exports = {};
  const body = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  new Function('exports', 'require', body)(exports, require);
  return exports;
}

module.exports = async function proof(client, docker, id, checksum) {
  const source = client.db('redbox-portal');
  const storage = client.db('redbox-storage');
  const brand = await source.collection('brandingconfig').findOne({ name: 'default' });
  const other = await source.collection('brandingconfig').insertOne({ name: 'second', css: 'custom' });
  const rules = ['draft', 'review'].map(stage => ({
    from: [stage === 'review' ? 'rdmp' : 'legacy', stage, stage],
    to: stage === 'review' ? ['rdmp', stage, stage] : ['rdmp', 'draftStep', 'draftForm'],
    destination:
      stage === 'draft' ? { packageType: 'rdmp', workflow: { stage: 'draftStep', stageLabel: 'Draft' } } : undefined,
    known: ['title', 'files'],
    moves: [{ source: 'oldTitle', target: 'title', shape: 'string' }],
  }));
  const seed = (i, brandId, stage) => ({
    redboxOid: String(i),
    metaMetadata: {
      type: stage === 'review' ? 'rdmp' : 'legacy',
      packageType: stage === 'review' ? 'rdmp' : 'legacy',
      form: stage,
      brandId: String(brandId),
    },
    workflow: { stage, stageLabel: 'Initial' },
    metadata: { oldTitle: 'synthetic', '@context': { title: 'dc:title' } },
  });
  const active = storage.collection('record');
  await active.updateOne(
    {},
    {
      $set: {
        redboxOid: 'fixture',
        'metaMetadata.type': 'legacy',
        'metaMetadata.form': 'draft',
        'metaMetadata.brandId': String(brand._id),
      },
      $rename: { 'metadata.title': 'metadata.oldTitle' },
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
  const consumers = [];
  for (const model of ['report', 'namedquery']) {
    const key = brand._id + '_example';
    const field = model === 'report' ? 'columns' : 'resultObjectMapping';
    const value =
      model === 'report'
        ? [{ property: 'metadata.oldTitle' }]
        : JSON.stringify({ title: '<%= record.metadata.oldTitle %>', oid: '<%= record.redboxOid%>' });
    await source.collection(model).insertOne({
      name: 'example',
      key,
      branding: brand._id,
      ...(model === 'report'
        ? { title: 'Report', filter: {} }
        : {
            mongoQuery: JSON.stringify({ 'metadata.oldTitle': null }),
            queryParams: JSON.stringify({
              title: { type: 'string', path: 'metadata.oldTitle', queryType: 'contains' },
            }),
            collectionName: 'record',
          }),
      [field]: value,
    });
    const row = await source.collection(model).findOne({ key });
    for (const column of model === 'report' ? [field] : [field, 'mongoQuery', 'queryParams']) {
      const old = JSON.stringify(row[column]);
      consumers.push({
        model,
        key,
        field: column,
        source: 'oldTitle',
        target: 'title',
        before: digest(old),
        after: digest(old.replace('oldTitle', 'title').replace(/<%=\s*([\w.]+)\s*%>/g, '{{{$1}}}')),
      });
    }
  }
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
    await run();
    const count = writes;
    const configHash = (await portal.command({ dbHash: 1 })).md5;
    await run();
    assert.equal(writes, count);
    assert.equal((await portal.command({ dbHash: 1 })).md5, configHash);
    assert.equal(await db.collection('recordaudit').countDocuments(), 106);
    assert.equal(
      await db.collection('record').countDocuments({
        'metaMetadata.type': 'rdmp',
        _pendingUpgrade: { $exists: false },
        'metadata.title': { $exists: true },
      }),
      105
    );
    const restored = (await db.collection('deletedrecord').findOne({})).deletedRecordMetadata;
    assert.deepEqual(restored.metadata, { title: 'synthetic', '@context': { title: 'dc:title' } });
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
    assert(record && criteria['metadata.title']);
    const mapping = JSON.parse(query.resultObjectMapping);
    assert.equal(service.runTemplate(mapping.title, { record }), 'synthetic');
    assert.equal(service.runTemplate(mapping.oid, { record }), record.redboxOid);
    record.metadata.title = "O'Brien & <Smith>";
    assert.equal(service.runTemplate(mapping.title, { record }), record.metadata.title);
    const original = resumed.db('redbox-storage');
    assert.equal(await original.collection('record').countDocuments({ 'metaMetadata.type': 'legacy' }), 53);
    assert.equal(await original.collection('recordaudit').countDocuments(), 0);
    const edited = portal.collection('report');
    await edited.updateOne({ key: consumers[0].key }, { $set: { columns: [{ property: 'custom' }] } });
    await assert.rejects(run, /CONSUMER_REVIEW/);
    assert.equal(await edited.countDocuments({ 'columns.property': 'custom' }), 1);
  } finally {
    await resumed.close();
  }
  console.log('Restored multi-brand migration resumed, no duplicate writes, GridFS checksum unchanged.');
};
