// Standalone P1 rehearsal. The only writable databases are inside this disposable server.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { MongoClient, ObjectId } = require('mongodb');
const { firstValueFrom, of } = require('rxjs');
const Waterline = require('waterline');
const normalize = require('sails-hook-orm/lib/validate-model-def');
const { inventoryScript, liveEvidence } = require('../../dist/hook-migration/live-inventory');
const core = file => require('@researchdatabox/redbox-core/dist/' + file);
const { auth } = core('config/auth.config');
const { probes, runtimePatterns } = core('services/pathRuleProbes');
const { newlyProtectedPaths, normalizeRulePath } = core('services/PathRulesService');
const UrlPattern = require('url-pattern');
const protectedPatterns = newlyProtectedPaths.map(path => new UrlPattern(normalizeRulePath(path)));
let freshCache;
const { assertUpgradeSettings, coreBootstrap } = core('bootstrap');
const { createGeneratedBootstrap } = core('loader/bootstrapShimRuntime');
const originalMigration = require('../../../../api/migrations/20261224T000000-core-path-rules');
const migration = require('../../../../api/migrations/20261226T010000-complete-core-path-rules');
const legacy = require('../resources/hook-migration/v4.6.1-auth-rules.json');
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', timeout: 60000 }).trim();
const scratch = fs.mkdtempSync(path.join(path.resolve(process.argv[2]), 'portal-'));
fs.mkdirSync(path.join(scratch, 'api/form-config'), { recursive: true });
fs.writeFileSync(
  path.join(scratch, 'api/form-config/index.js'),
  'exports.forms = { draft: { componentDefinitions: [] } };'
);
const appmode = { portalUpgrade: true, refreshConfiguredDefinitions: true, bootstrapAlways: false };
global._ = require('lodash');
global.sails = {
  config: {
    appPath: scratch,
    appmode,
    auth,
    recordtype: {},
    crontab: { enabled: false },
    brandingConfigurationDefaults: _.cloneDeep(
      core('config/brandingConfigurationDefaults.config').brandingConfigurationDefaults
    ),
    dashboardtype: { existing: { formatRules: {} }, missing: { formatRules: {} } },
    models: {
      fetchRecordsOnCreate: true,
      datastore: 'default',
      primaryKey: 'id',
      migrate: 'safe',
      attributes: { id: { type: 'string', columnName: '_id' } },
    },
  },
  services: {},
  log: require('@researchdatabox/sails-ng-common').nothingLogger,
};
global.ConfigService = new (core('services/ConfigService').Services.Config)();
const { checkAuth } = core('policies/checkAuth');
function policy(brand, path, role) {
  let status;
  const req = {
    path,
    session: { branding: brand.name },
    headers: { 'content-type': 'application/json' },
    isAuthenticated: () => !!role,
    user: role ? { roles: [role] } : undefined,
  };
  checkAuth(
    req,
    {
      status(code) {
        status = code;
        return this;
      },
      send() {},
      json() {},
    },
    () => (status = 200)
  );
  assert([200, 403].includes(status));
  return status;
}
global.RolesService = new (core('services/RolesService').Services.Roles)();

async function lift(db, url, preflightDir) {
  const engine = new Waterline();
  delete require.cache[require.resolve('sails-mongo')];
  const adapter = require('sails-mongo');
  const hook = {
    normalizedDSConfigs: { default: { ...adapter.defaults, adapter: 'sails-mongo' } },
    adapters: { 'sails-mongo': adapter },
    getDatastore: () => ({ config: { adapter: 'sails-mongo' }, manager: db }),
  };
  const names = [
    'PathRule',
    'Role',
    'DashboardType',
    'DashboardConfiguration',
    'Migration',
    'AppConfig',
    'RecordType',
    'WorkflowStep',
    'Form',
    'BrandingConfig',
    'User',
  ];
  for (const name of names) {
    const identity = name.toLowerCase();
    const def = ['BrandingConfig', 'User'].includes(name)
      ? { identity, attributes: { name: { type: 'string' } } }
      : _.cloneDeep(core('waterline-models/' + name)[name + 'WLDef']);
    if (name === 'User') def.attributes.roles = { collection: 'role', via: 'users' };
    engine.registerModel(Waterline.Collection.extend(normalize(def, identity, hook, sails)));
  }
  sails.models = await new Promise((resolve, reject) =>
    engine.initialize(
      {
        adapters: { mongo: adapter },
        datastores: { default: { adapter: 'mongo', url } },
        defaults: { migrate: 'safe', fetchRecordsOnCreate: true },
      },
      (err, ontology) => (err ? reject(err) : resolve(ontology.collections))
    )
  );
  try {
    for (const name of names) global[name] = sails.models[name.toLowerCase()];
    const brands = await BrandingConfig.find({});
    for (const brand of brands) brand.roles = await Role.find({ branding: brand.id });
    global.BrandingService = {
      getDefault: () => brands.find(b => b.name === 'default'),
      getAvailable: () => brands.map(b => b.name),
      getBrand: name => brands.find(b => b.name === name),
    };
    const rules = new (core('services/PathRulesService').Services.PathRules)();
    const dashboards = new (core('services/DashboardTypesService').Services.DashboardTypes)();
    const forms = new (core('services/FormsService').Services.Forms)();
    delete sails.config.brandingAware;
    global.PathRulesService = rules;
    global.AppConfigService = new (core('services/AppConfigService').Services.AppConfigs)();
    AppConfigService.initAllConfigFormSchemas = async () => {};
    AppConfigService.getAppConfigurationForBrand = AppConfigService.getAppConfigurationForBrand.bind(AppConfigService);
    BrandingService.bootstrap = () => of(BrandingService.getDefault());
    const inert = { bootstrap: async () => [], bootstrapData: async () => {}, init: async () => {} };
    sails.services = {
      brandingservice: BrandingService,
      rolesservice: RolesService,
      pathrulesservice: rules,
      dashboardtypesservice: dashboards,
      formsservice: forms,
      appconfigservice: AppConfigService,
      usersservice: { bootstrap: defRoles => of({ defRoles }) },
      workspacetypesservice: { bootstrap: () => of([]) },
      recordsservice: { ...inert, checkRedboxRunning: async () => true },
      emailservice: { validateExposedConfig() {} },
      ...Object.fromEntries(
        [
          'emailtemplate',
          'reports',
          'recordtypes',
          'workflowsteps',
          'namedquery',
          'vocabulary',
          'generationpersistence',
          'generationbootstrap',
          'i18nentries',
          'translation',
          'figsharevocabulary',
          'agendaqueue',
          'cache',
          'recordschema',
        ].map(name => [name + 'service', inert])
      ),
    };
    const migrations = db.databaseName === 'fresh' ? [] : [originalMigration, migration];
    if (db.databaseName === 'dashboardReview') {
      const service = new (core('services/DashboardConfigService').Services.DashboardConfig)();
      if (preflightDir) return await service.writeLegacyPreflight(preflightDir);
      sails.services.dashboardconfigservice = service;
      global.RecordTypesService = new (core("services/RecordTypesService").Services.RecordTypes)();
      global.WorkflowStepsService = new (core("services/WorkflowStepsService").Services.WorkflowSteps)();
      migrations.unshift(require('../../../../api/migrations/20260925T000000-dashboard-stage-configuration'));
    }
    const bootstrap = createGeneratedBootstrap(
      () => assertUpgradeSettings(appmode),
      coreBootstrap,
      [],
      migrations
    );
    await new Promise((resolve, reject) => bootstrap(err => (err ? reject(err) : resolve())));
    if (db.databaseName === 'fresh') {
      // Keep a separate real, populated cache before the legacy repair tests mutate this DB.
      const cache = new (core('services/PathRulesService').Services.PathRules)();
      await firstValueFrom(cache.loadRules());
      freshCache = { cache, brand: brands[0], branding: BrandingService };
    }
    if (db.databaseName === 'portal') {
      for (const brand of brands) {
        const stored = await PathRule.find({ branding: brand.id });
        const patterns = [...stored, ...auth.rules].flatMap(row => runtimePatterns(normalizeRulePath(row.path)));
        const routes = [...probes(patterns, brand.name)].filter(path =>
          protectedPatterns.some(pattern => pattern.match(normalizeRulePath(path)))
        );
        assert(routes.length > 100);
        const run = actorBrand =>
          routes.flatMap(route =>
            [undefined, ...actorBrand.roles].map(role =>
              policy(actorBrand, route.replace(/^\/[^/]+/, '/' + actorBrand.name), role)
            )
          );
        const actual = run(brand);
        const branding = BrandingService;
        try {
          global.BrandingService = freshCache.branding;
          global.PathRulesService = freshCache.cache;
          assert.deepEqual(actual, run(freshCache.brand));
        } finally {
          global.BrandingService = branding;
          global.PathRulesService = rules;
        }
      }
    }
    if (db.databaseName === 'fresh') {
      const brand = brands[0];
      const librarian = brand.roles.find(r => r.name === 'Librarians');
      const role = new ObjectId(librarian.id);
      const collection = db.collection('pathrule');
      await collection.deleteOne({ role, path: '/:branding/:portal/recordmeta(/*)' });
      await collection.updateOne({ role, path: '/:branding/:portal/record(/*)' }, { $set: { can_update: false } });
      assert.equal(policy(brand, '/default/rdmp/dashboard-view/default'), 403);
      assert.equal(policy(brand, '/default/rdmp/query/vocab/party.v1'), 403);
      assert.equal(policy(brand, '/default/rdmp/app/data-grids/scopes/rdmp'), 403);
      for (const mode of [{}, appmode]) {
        await firstValueFrom(rules.bootstrap(null, brand.roles));
        assert.equal(policy(brand, '/default/rdmp/recordmeta/rdmp', librarian), 403);
        await migration.up({ context: { models: sails.models, config: { appmode: mode } } });
      }
    }
    if (db.databaseName === 'fresh') {
      await firstValueFrom(rules.loadRules());
      assert.equal(
        policy(
          brands[0],
          '/default/rdmp/recordmeta/rdmp',
          brands[0].roles.find(r => r.name === 'Librarians')
        ),
        403
      );
    } else {
      const main = BrandingService.getDefault();
      const grants = rules.getRulesFromPath('/default/rdmp/workspaces/sample', main);
      assert.equal(
        rules.canWrite(
          grants,
          main.roles.filter(r => r.name === 'Admin'),
          main.name
        ),
        false
      );
    }
  } finally {
    await new Promise(resolve => engine.teardown(resolve));
  }
}

async function proof() {
  for (const bootstrapAlways of [true, 'false', undefined])
    assert.throws(() => assertUpgradeSettings({ ...appmode, bootstrapAlways }));
  assert.throws(() => assertUpgradeSettings({ ...appmode, refreshConfiguredDefinitions: false }));
  const id = docker('run', '-d', '--rm', '-p', '127.0.0.1::27017', 'mongo:9.0.4');
  let client;
  try {
    const url = 'mongodb://' + docker('port', id, '27017/tcp') + '/';
    client = await MongoClient.connect(url);
    const db = client.db('portal');
    const fresh = client.db('fresh');
    const brands = ['default', 'second'].map(name => ({ _id: new ObjectId(), name }));
    const roles = brands.flatMap(b =>
      [...auth.roles, { name: 'Custom' }, { name: 'Chief Investigator' }].map(r => ({ ...r, _id: new ObjectId(), branding: b._id }))
    );
    for (const database of [fresh, db]) {
      await database.collection('brandingconfig').insertMany(database === fresh ? brands.slice(0, 1) : brands);
      await database
        .collection('role')
        .insertMany(roles.filter(r => database === db || r.branding.equals(brands[0]._id)));
    }
    await lift(fresh, url + 'fresh');
    assert.equal(await fresh.collection('dashboardtype').countDocuments(), 2);
    const paths = db.collection('pathrule');
    const rows = roles.flatMap(r =>
      legacy
        .filter(rule => rule.role === r.name)
        .map(rule => ({
          ...rule,
          role: r._id,
          branding: r.branding,
          _id: new ObjectId(),
        }))
    );
    assert.equal(rows[0].path, '/:branding/:portal/workspaces(/*)');
    rows[0].can_update = false;
    rows[0].can_read = true;
    // A dashboard preflight can run before migrations, and brands can arrive
    // after both registered migrations have finished.
    for (const legacyBrand of [true, false]) {
      const later = client.db('later' + legacyBrand);
      const start = () => lift(later, url + later.databaseName);
      const addBrand = async (brand, withRules) => {
        await later.collection('brandingconfig').insertOne(brand);
        await later.collection('role').insertMany(roles.filter(role => role.branding.equals(brand._id)));
        if (withRules) await later.collection('pathrule').insertMany(rows.filter(row => row.branding.equals(brand._id)));
      };
      await addBrand(brands[0], true);
      process.env.REDBOX_SKIP_MIGRATIONS = 'true';
      try {
        await assert.rejects(start(), /access mismatches/);
        assert.equal(await later.collection('migration').countDocuments({ name: /:backfill:/ }), 0);
      } finally {
        delete process.env.REDBOX_SKIP_MIGRATIONS;
      }
      await start();
      await start();
      await addBrand(brands[1], legacyBrand);
      await later.collection('role').deleteOne({ branding: brands[1]._id, name: 'Custom' });
      const legacyGrant = { path: '/:branding/:portal/admin/reports', role: 'Custom', can_read: true };
      sails.config.auth = { ...auth, rules: [...auth.rules, legacyGrant] };
      if (!legacyBrand) process.env.REDBOX_SKIP_MIGRATIONS = 'true';
      for (let i = 0; i < 2; i++) {
        await start();
        for (const brand of brands) {
          const count = await later.collection('pathrule').countDocuments({
            branding: brand._id, path: '/:branding/:portal/query/vocab(/*)',
          });
          assert.equal(count, 3);
          assert.equal(policy(BrandingService.getBrand(brand.name), '/' + brand.name + '/rdmp/query/vocab/item'), 403);
        }
        for (const stage of ['seed', 'bootstrap', 'backfill']) {
          assert.equal(await later.collection('migration').countDocuments({ name: new RegExp(':' + stage + ':') }), 2);
        }
      }
      delete process.env.REDBOX_SKIP_MIGRATIONS;
      sails.config.auth = auth;
      if (!legacyBrand) {
        const filter = { branding: brands[1]._id, path: '/:branding/:portal/user/update' };
        assert.equal((await later.collection('pathrule').deleteOne(filter)).deletedCount, 1);
        for (let i = 0; i < 2; i++) {
          await assert.rejects(start(), /access mismatches/);
          assert.equal(await later.collection('pathrule').countDocuments(filter), 0);
        }
      }
    }
    // The default brand already has equivalent protection through a literal URL.
    const literal = {
      branding: brands[0]._id,
      role: roles.find(r => r.name === 'Admin' && r.branding.equals(brands[0]._id))._id,
      path: '/default/:portal/user/update',
      can_update: true,
    };
    await paths.insertOne(literal);
    await paths.insertMany(rows);
    const dashboards = db.collection('dashboardtype');
    const edited = brands.flatMap(b =>
      ['existing', 'custom'].map(name => ({
        name,
        _id: new ObjectId(),
        branding: b._id,
        description: 'edited',
        formatRules: { keep: true },
      }))
    );
    await dashboards.insertMany(edited);
    const form = db.collection('form');
    const old = { _id: new ObjectId(), name: 'draft' };
    await form.insertOne(old);
    await form.createIndex({ name: 1 }, { unique: true, name: 'legacy_name' });
    await form.createIndex({ customer: -1 }, { unique: true, name: 'customer_unique', sparse: true });
    await form.createIndex(
      { name: 1, branding: 1 },
      { name: 'refresh_managed_definition', unique: true, partialFilterExpression: { refreshManaged: true } }
    );
    const indexes = await form.indexes();
    await db
      .collection('agendaJobs')
      .insertOne({ name: 'obsolete', nextRunAt: new Date(), data: { value: 'private-value' } });
    await db.collection('agendaJobs').insertMany([
      { name: 'MoveCompletedJobsToHistory', nextRunAt: new Date() },
      { name: 'ExportService-Maintenance', data: {}, nextRunAt: new Date() },
      { name: 'ExportService-Maintenance', data: { unexpected: 'private-value' }, lockedAt: new Date() },
    ]);
    const script = path.join(scratch, 'inventory.js');
    fs.writeFileSync(script, inventoryScript());
    docker('cp', script, id + ':/inventory.js');
    function inventory(queue) {
      const output = docker(
        'exec',
        '-e',
        'REDBOX_SOURCE_VERSION=4.6.1',
        ...(queue ? ['-e',queue+'=portalJobs'] : []),
        id,
        'mongosh',
        'portal',
        '--quiet',
        '--norc',
        '--file',
        '/inventory.js'
      );
      assert(!output.includes('private-value'));
      const file = path.join(scratch, 'capture.json');
      fs.writeFileSync(file, output);
      return { ...liveEvidence(file, '4.6.1').portal, capture: JSON.parse(output) };
    }
    const storage = client.db('redbox-storage');
    await db.collection('recordtype').insertOne({ name: 'rdmp' });
    await db.collection('workflowstep').insertOne({ name: 'draft' });
    await storage.collection('record').insertOne({ metaMetadata: { type: 'rdmp' }, workflow: { stage: 'draft' } });
    for (const name of ['fs.files', 'fs.chunks']) await storage.createCollection(name);
    await storage.collection('deletedrecord').insertOne({deletedRecordMetadata:{metaMetadata:{type:'rdmp'},workflow:{stage:'draft'}}});
    const bucket = new (require('mongodb').GridFSBucket)(storage);
    const upload = bucket.openUploadStream('private-value');
    const done = require('node:events').once(upload,'finish');
    upload.end(Buffer.alloc(350000));
    await done;
    const active = storage.collection('record');
    await active.createIndex({redboxOid:1});
    await active.createIndex({redboxOid:-1});
    const duplicate = await active.insertOne({redboxOid:null});
    assert.equal(inventory().capture.duplicateOidGroups,1);
    await active.deleteOne({_id:duplicate.insertedId});
    const before = inventory();
    assert.equal(before.capture.duplicateOidGroups,0);
    assert(before.blockers.includes('REPLACE_STORAGE_OID_INDEX'));
    const { storage: config } = require('../../../sails-hook-redbox-storage-mongo/dist/config/storage');
    await assert.rejects(active.createIndexes(config.mongodb.indices),e=>e.code===86);
    await active.dropIndex('redboxOid_1');
    await active.createIndexes(config.mongodb.indices);
    assert(before.capture.brandRoles.some(r=>r.role==='Chief Investigator'));
    assert.equal(before.capture.buckets[0].chunks,2);
    const chunks = storage.collection('fs.chunks');
    const chunk = await chunks.findOne({n:1});
    await chunks.updateOne({_id:chunk._id},{$set:{data:Buffer.alloc(1)}});
    assert(inventory().capture.missing.includes('gridfs-layout'));
    await chunks.replaceOne({_id:chunk._id},chunk);
    fs.writeFileSync(path.join(scratch, 'capture.json'),JSON.stringify(before.capture));
    assert.equal(before.capture.dashboards.length, 4);
    fs.copyFileSync(path.join(scratch, 'capture.json'), path.join(scratch, 'before.json'));
    assert(before.capture.jobs.includes('MoveCompletedJobsToHistory'));
    assert(before.blockers.includes('DRAIN_PENDING_JOBS'));
    assert.equal(before.unbrandedForms, 1);
    assert.deepEqual(
      before.capture.unverifiedJobs.sort((a, b) => a.name.localeCompare(b.name)),
      [
        { name: 'ExportService-Maintenance', count: 1 },
        { name: 'obsolete', count: 1 },
      ]
    );
    assert.equal(before.formIndexCandidates, 1);
    const definitions = before.capture.collections
      .find(c => c.name === 'form')
      .indexes.flatMap(i => i.definition ?? []);
    assert.deepEqual(
      definitions,
      indexes.filter(i => i.name === 'legacy_name')
    );
    await assert.rejects(lift(db, url + 'portal'), e => {
      assert.match(e.message, /Confirmed Form.name conflict/);
      assert(!e.message.includes('draft'));
      assert.deepEqual(JSON.parse(e.message.match(/\{.*\}/)[0]), definitions[0]);
      return true;
    });
    assert.deepEqual(await form.indexes(), indexes);
    // Simulate operator approval on this disposable copy only.
    await form.dropIndex('legacy_name');
    for (let i = 0; i < 2; i++) {
      await lift(db, url + 'portal');
      assert.deepEqual(await paths.findOne({ _id: literal._id }), literal);
      assert.equal(await paths.countDocuments({ branding: brands[0]._id, path: '/:branding/:portal/user/update' }), 0);
      assert.equal(await paths.countDocuments({ branding: brands[1]._id, path: '/:branding/:portal/user/update' }), 1);
      for (const name of ['default', 'second']) {
        const brand = BrandingService.getBrand(name);
        const librarian = brand.roles.find(role => role.name === 'Librarians');
        assert.equal(policy(brand, '/' + name + '/rdmp/recordmeta/party', librarian), 200);
      }
      assert.deepEqual(await paths.findOne({ _id: rows[0]._id }), rows[0]);
      assert.equal(await dashboards.countDocuments(), 6);
      for (const row of edited) assert.deepEqual(await dashboards.findOne({ _id: row._id }), row);
      assert.deepEqual(await form.findOne({ _id: old._id }), old);
      assert.deepEqual(
        await form.indexes(),
        indexes.filter(i => i.name !== 'legacy_name')
      );
    }
    await db.collection('agendaJobs').deleteMany({});
    await require('../../../../api/migrations/20261106T130000-lookup-claims').up({
      context:{models:{cacheentry:{tableName:'cacheentry',getDatastore:()=>({manager:db})}}}
    });
    await db.collection('agendaJobs').createIndex({name:1,'data.deliveryKey':1},{
      name:'agenda_pending_delivery',unique:true,partialFilterExpression:{'data.deliveryKey':{$type:'string'},nextRunAt:{$type:'date'}}
    });
    await storage.collection('record').createIndex({redboxOid:1,'savedRevisionHookIntent.token':1},{
      partialFilterExpression:{'savedRevisionHookIntent.token':{$exists:true}}
    });
    await new (core('services/figshare-v2/admin-preview-store').MongoFigshareAdminPreviewStore)(storage).ensureIndexes();
    await new (core('services/figshare-v2/sync-store').FigshareSyncStore)(db).ensureIndexes();
    await core('services/figshare-v2/admin-queue-indexes').ensureFigshareQueueIndexes(storage,'record',db);
    const disabled = {disabled:true,nextRunAt:new Date(),repeatInterval:'5 minutes'};
    await db.collection('agendaJobs').insertMany([
      {...disabled,name:'MoveCompletedJobsToHistory'},
      {...disabled,name:'locked',lockedAt:new Date()},
      {name:'once',disabled:true,nextRunAt:new Date()}
    ]);
    const schedules = inventory().capture;
    assert.deepEqual(schedules.disabledSchedules,['MoveCompletedJobsToHistory']);
    assert.deepEqual(schedules.jobs.sort(),['locked','once']);
    await db.collection('agendaJobs').deleteMany({name:{$in:['locked','once']}});
    const post = inventory().capture;
    assert.deepEqual(post.missing,[]);
    fs.copyFileSync(path.join(scratch, 'capture.json'), path.join(scratch, '1.post.json'));
    const queue = db.collection('portalJobs');
    const keys = {name:1,'data.deliveryKey':1};
    const queueOptions = {name:'agenda_pending_delivery',unique:true};
    await queue.createIndex(keys,{...queueOptions,partialFilterExpression:{'data.deliveryKey':{$type:'string'},nextRunAt:{$type:'date'}}});
    await queue.insertOne({name:'pending',nextRunAt:new Date()});
    assert(inventory().capture.missing.includes('index-options-review'));
    for (const variable of ['sails_agendaQueue__options__collection','sails__agendaQueue_options_collection']) {
      const selected = inventory(variable).capture;
      assert.deepEqual(selected.missing,[]);
      assert.equal(selected.queueCollection,'portalJobs');
      assert.deepEqual(selected.jobs,['pending']);
    }
    await queue.dropIndex(queueOptions.name);
    await queue.createIndex(keys,{...queueOptions,partialFilterExpression:{nextRunAt:{$type:'date'}}});
    assert(inventory('REDBOX_QUEUE_COLLECTION').capture.missing.includes('index-options-review'));
    await queue.drop();
    const { deployment } = require('../../dist/hook-migration/deployment');
    // This fixture proves preservation and role parity, not customer samples or full-scale readiness.
    const issues = deployment(before.capture, post, {
      ...appmode, anonymous: true, researcher: true, administrator: true, allRolePaths: true,
      indexes: [{ name: 'legacy_name', decision: 'remove', approved: true, reproduced: true, rollbackTested: false }],
      samples: [], adminCustomisations: true, dashboardPreflight: false,
    });
    assert(issues.includes('STAGE_SAMPLES') && issues.includes('INDEX_DECISIONS'));
    assert(!issues.some(code => ['STAGE_COUNTS','INDEX_LOSS','ACCESS','MISSING_COLLECTION'].includes(code)));
    assert(before.capture.dashboards.every(row => post.dashboards.some(other => _.isEqual(row, other))));
    const withdrawn = {
      branding: brands[1]._id,
      role: roles.find(role => role.name === 'Librarians' && role.branding.equals(brands[1]._id))._id,
      path: '/:branding/:portal/recordmeta(/*)',
    };
    assert.equal((await paths.deleteOne(withdrawn)).deletedCount, 1);
    for (let i = 0; i < 2; i++) {
      await lift(db, url + 'portal');
      const brand = BrandingService.getBrand('second');
      const librarian = brand.roles.find(role => role.name === 'Librarians');
      assert.equal(policy(brand, '/second/rdmp/recordmeta/party', librarian), 403);
      assert.equal(await paths.countDocuments(withdrawn), 0);
    }
    // A finite replacement agrees on the collection and a simple identifier,
    // but checkAuth permits anonymous requests on uncovered descendants.
    for (const [base, replacement, example, count] of [
      ['query/vocab', '(/:queryId)', 'party.v1', 3],
      ['app/data-grids', '/:gridId', 'scopes/rdmp', 1],
    ]) {
      const prefix = '/:branding/:portal/' + base;
      const filter = { branding: brands[1]._id, path: prefix + '(/*)' };
      const changed = await paths.updateMany(filter, { $set: { path: prefix + replacement } });
      assert.equal(changed.modifiedCount, count);
      for (let i = 0; i < 2; i++) {
        await assert.rejects(lift(db, url + 'portal'), /access mismatches/);
        assert.equal(policy(BrandingService.getBrand('second'), '/second/rdmp/' + base + '/' + example), 200);
      }
      await paths.updateMany({ ...filter, path: prefix + replacement }, { $set: { path: filter.path } });
    }
    // Restore both v4 brands with different intentional restrictions.
    const restricted = client.db('restricted');
    await restricted.collection('brandingconfig').insertMany(brands);
    await restricted.collection('role').insertMany(roles);
    const librarianIds = roles.filter(role => role.name === 'Librarians').map(role => role._id);
    const records = rows.filter(
      row => row.path !== '/:branding/:portal/record(/*)' || !librarianIds.some(id => id.equals(row.role))
    );
    records.push({
      branding: brands[1]._id,
      role: librarianIds[1],
      path: '/:branding/:portal/record/view(/*)',
      can_read: true,
    });
    records.push({
      branding: brands[0]._id,
      role: roles.find(role => role.name === 'Custom')._id,
      path: '/:branding/:portal/admin/report/*',
      can_read: true,
    });
    await restricted.collection('pathrule').insertMany(records);
    for (let i = 0; i < 2; i++) {
      await lift(restricted, url + 'restricted');
      for (const name of ['default', 'second']) {
        const brand = BrandingService.getBrand(name);
        const librarian = brand.roles.find(role => role.name === 'Librarians');
        assert.equal(policy(brand, '/' + name + '/rdmp/record/edit/1', librarian), 403);
        assert.equal(policy(brand, '/' + name + '/rdmp/recordmeta/rdmp', librarian), 403);
        assert.equal(policy(brand, '/' + name + '/rdmp/record/view/1', librarian), name === 'second' ? 200 : 403);
      }
      const main = BrandingService.getDefault();
      const custom = main.roles.find(role => role.name === 'Custom');
      assert.equal(policy(main, '/default/rdmp/admin/report/example', custom), 200);
      assert.equal(policy(main, '/default/rdmp/admin/report', custom), 403);
    }
    // Brand one narrowed metadata to rdmp. Brand two withdrew Researcher access.
    const editedDb = client.db('metadata');
    await editedDb.collection('brandingconfig').insertMany(brands);
    await editedDb
      .collection('role')
      .insertMany(roles.filter(r => r.name !== 'Custom' || r.branding.equals(brands[0]._id)));
    const reports = { path: '/:branding/:portal/admin/reports', role: 'Custom', can_read: true };
    const scoped = rows.map(row =>
      row.branding.equals(brands[1]._id) && row.path.includes('recordmeta') ? { ...row, can_update: false } : row
    );
    scoped.push({
      branding: brands[0]._id,
      role: librarianIds[0],
      path: '/:branding/:portal/recordmeta/rdmp',
      can_read: true,
    });
    const clientPath = '/:branding/:portal/client(/*)';
    scoped.push({ branding: brands[0]._id, role: librarianIds[0], path: clientPath, can_update: true });
    scoped.push({ ...reports, branding: brands[0]._id, role: roles.find(r => r.name === 'Custom')._id });
    await editedDb.collection('pathrule').insertMany(scoped);
    sails.config.auth = {
      ...auth,
      rules: [...auth.rules, reports, { path: clientPath, role: 'Researcher', can_update: true }],
    };
    for (let i = 0; i < 2; i++) {
      const logger = sails.log;
      let warned = false;
      sails.log = Object.create(logger, {
        warn: {
          value(message) {
            if (String(message).includes('path roles require manual review')) warned = true;
          },
        },
      });
      try {
        await lift(editedDb, url + 'metadata');
        assert(warned, 'missing brand-specific legacy role should be reported');
      } finally {
        sails.log = logger;
      }
      for (const name of ['default', 'second']) {
        const brand = BrandingService.getBrand(name);
        const librarian = brand.roles.find(role => role.name === 'Librarians');
        for (const type of ['rdmp', 'party', 'dataRecord']) {
          assert.equal(
            policy(brand, '/' + name + '/rdmp/recordmeta/' + type, librarian),
            name === 'default' && type === 'rdmp' ? 200 : 403
          );
        }
        if (name === 'default') {
          const custom = brand.roles.find(role => role.name === 'Custom');
          assert(custom);
          assert.equal(policy(brand, '/default/rdmp/admin/reports', custom), 200);
          assert.equal(policy(brand, '/default/rdmp/client/example', librarian), 200);
          assert.equal(
            policy(
              brand,
              '/default/rdmp/client/example',
              brand.roles.find(r => r.name === 'Researcher')
            ),
            403
          );
        }
      }
    }
    const second = BrandingService.getBrand('second');
    assert(!second.roles.some(role => role.name === 'Custom'));
    for (const path of ['/:branding/:portal/app/branding/draft', '/:branding/:portal/app(/*)']) {
      sails.config.auth = { ...auth, rules: [...auth.rules, { ...reports, path }] };
      assert.throws(() => PathRulesService.verifyUpgradeAccess(second), /unique brand role for a newly protected/);
    }
    sails.config.auth = auth;
    assert.equal(inventory().duplicateFormNames, 1);
    await db
      .collection('appconfig')
      .insertOne({ branding: brands[1]._id, configKey: 'auth', configData: { defaultRole: 'Researcher' } });
    await assert.rejects(lift(db, url + 'portal'), /access mismatches/);
    assert.equal(policy(BrandingService.getBrand('second'), '/second/rdmp/dashboard-view/default'), 200);
    await db.collection('appconfig').deleteOne({ configKey: 'auth' });
    await paths.updateOne({ path: '/:branding/:portal/app/branding(/*)' }, { $set: { can_update: false } });
    await assert.rejects(lift(db, url + 'portal'), /access mismatches/);
    await paths.updateOne({ path: '/:branding/:portal/app/branding(/*)', can_update: false }, { $set: { can_update: true } });
    const backfilled = { branding: brands[1]._id, path: '/:branding/:portal/user/update' };
    assert.equal((await paths.deleteOne(backfilled)).deletedCount, 1);
    for (let i = 0; i < 2; i++) {
      await assert.rejects(lift(db, url + 'portal'), /access mismatches/);
      assert.equal(await paths.countDocuments(backfilled), 0);
    }
    const { key, ...options } = definitions[0];
    await assert.rejects(form.createIndex(key, options), { code: 11000 });
    await form.deleteMany({ refreshManaged: true });
    await form.createIndex(key, options);
    assert.deepEqual(
      (await form.indexes()).find(i => i.name === options.name),
      { key, ...options }
    );
    // Stored dashboard inputs from v4.6.1 config/dashboardtype, recordtype and workflow.
    const stock = require('../resources/hook-migration/v4.6.1-dashboard.json');
    const review = client.db('dashboardReview');
    const branding = brands[0]._id;
    await review.collection('brandingconfig').insertOne(brands[0]);
    await review.collection('role').insertMany(roles.filter(role => role.branding.equals(branding)));
    await review.collection('pathrule').insertMany(rows.filter(row => row.branding.equals(branding)));
    await review.collection('dashboardtype').insertMany(stock.profiles.map(profile => ({ ...profile, branding })));
    await review.collection('form').insertOne({ name: 'draft', fields: [] });
    for (const { name, steps } of stock.records) {
      const { insertedId } = await review.collection('recordtype').insertOne({ name, branding });
      await review.collection('workflowstep').insertMany(steps.map(step => ({ ...step, recordType: insertedId })));
    }
    const capture = async () => {
      const state = {};
      for (const { name } of await review.listCollections().toArray()) {
        const collection = review.collection(name);
        state[name] = [await collection.indexes(), await collection.find({}, { raw: true }).toArray()];
      }
      return state;
    };
    const beforeReview = await capture();
    const directory = path.join(scratch, 'dashboard-review');
    const start = dir => lift(review, url + review.databaseName, dir);
    await start(directory);
    assert.deepEqual(await capture(), beforeReview);
    const [report] = JSON.parse(fs.readFileSync(path.join(directory, 'report.json')));
    const file = path.join(directory, 'resolutions.json');
    const decisions = JSON.parse(fs.readFileSync(file));
    assert.deepEqual(decisions.acceptedFindingIdsByBrand.default, []);
    assert.equal(decisions.captureFingerprints.default, report.conversion.inputFingerprint);
    const ids = report.conversion.findings.filter(f => f.severity === 'resolution').map(f => f.id);
    assert.equal(ids.length, 2);
    const { dashboardReview } = require('../../dist/hook-migration/review-inputs');
    const { dashboardProof } = require('../../dist/hook-migration/dashboard-proof');
    assert.equal(dashboardReview({ out: scratch }), null);
    decisions.acceptedFindingIdsByBrand.default = ids;
    fs.writeFileSync(file, JSON.stringify(decisions));
    process.env.REDBOX_DASHBOARD_MIGRATION_RESOLUTIONS = file;
    try {
      await start();
      await start();
    } finally {
      delete process.env.REDBOX_DASHBOARD_MIGRATION_RESOLUTIONS;
    }
    const expected = dashboardReview({ out: scratch }).expected.get('default');
    const document = await review.collection('dashboardconfiguration').findOne({});
    const proof = (settings, migration) => dashboardProof('default', String(document.branding), settings, migration);
    assert.equal(proof(document.configData, document.provenance.migration), expected);
    assert.notEqual(proof(document.configData, {}), expected);
    assert.notEqual(proof({ ...document.configData, workflows: {} }, document.provenance.migration), expected);
    const snapshot = await review.collection('appconfig').findOne({ configKey: 'dashboardConfigLegacySnapshot' });
    assert.deepEqual(snapshot.configData.dashboardTypeRows.map(row => row.name), stock.profiles.map(row => row.name));
    assert.equal(await review.collection('dashboardtype').countDocuments(), stock.profiles.length + 2);
    console.log('P1 portal compatibility passed');
  } finally {
    await client?.close();
    docker('stop', '-t', '2', id);
  }
}
proof().catch(e => {
  console.error(e);
  process.exitCode = 1;
});
