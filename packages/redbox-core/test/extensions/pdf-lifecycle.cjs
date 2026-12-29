const assert = require('node:assert/strict');
const { test } = require('node:test');
const { ApplicationRuntime } = require('../../dist/application');
const { resolveExtensions, composeExtensionApplication, bindExtensionFactory } = require('../../dist/extensions');
const { historicalPdf } = require('../qualification/record-hook-names.cjs');
const pdfSpellings = [
  { create: 'pdf.create', saved: 'pdf.queueSavedVersion' },
  historicalPdf,
];
const pdfCases = pdfSpellings.flatMap(({ saved }) => [
  { name: saved, options: {}, prefix: 'pdf' },
  { name: saved, options: { pdfOptions: { pdfPrefix: 'pdf' } }, prefix: 'pdf' },
  { name: saved, options: { pdfOptions: { pdfPrefix: 'archive' } }, prefix: 'archive' },
]);
const pdfExtension = require('../../../sails-hook-redbox-pdfgen/dist/extension');

function deferred() {
  return Promise.withResolvers();
}
async function until(check) {
  const end = Date.now() + 3000;
  while (!check()) {
    assert(Date.now() < end, 'PDF fixture did not settle');
    await new Promise(r => setTimeout(r, 5));
  }
}
function fixture(overrides = {}) {
  const events = [];
  let closeFails = false;
  const page = {
    emulateMediaType: async media => assert.equal(media, 'print'),
    $eval: async (selector, read) => {
      assert.equal(selector, '.rb-form-shell__main');
      return read({ getAttribute: name => {
        assert.equal(name, 'data-rb-record-revision');
        events.push('revision');
        return '7';
      } });
    },
    setRequestInterception: async () => {},
    on() {},
    mainFrame: () => ({}),
    url: () => 'http://localhost/default/rdmp/record/view/oid',
    goto: async url => ({ status: () => 200, url: () => url, request: () => ({ redirectChain: () => [] }) }),
    waitForNetworkIdle: async () => {},
    waitForSelector: async () => {},
    pdf: async () => Buffer.from('actual generation path with a fixture browser'),
    close: async () => {
      events.push('page-close');
    },
  };
  const browser = {
    newPage: async () => page,
    close: async () => {
      events.push('browser-close');
      if (closeFails) throw new Error('browser retained');
    },
  };
  const dependencies = {
    config: { appUrl: 'http://localhost' },
    runAcceptedWork: operation => operation(),
    log: { warn() {}, error() {}, debug() {}, verbose() {} },
    brandById: () => ({ id: 'brand', name: 'default' }),
    optionsForBrand: () => ({ token: 'fixture-token', maxRetries: 0, ...overrides.options }),
    stagingDisk: () => ({ put: async () => {}, delete: async () => {} }),
    datastreams: {
      listDatastreams: async (_, fileId) => [{ fileId }],
      addDatastream: async () => {
        events.push('write');
        if (overrides.write) await overrides.write();
      },
    },
    ...overrides.dependencies,
  };
  class TestPDF extends pdfExtension.Services.PDF {
    async launchBrowser() {
      events.push('launch');
      if (overrides.launch) return overrides.launch();
      return browser;
    }
  }
  const declaration = pdfExtension.registerRedboxExtension();
  const resolved = resolveExtensions(
    [
      { name: 'pdf', root: '.', declaration },
      {
        name: 'core',
        root: '.',
        declaration: {
          apiVersion: 1,
          modules: [
            {
              name: 'storage',
              create: () => ({
                initialize: async () => {},
                close: async () => {
                  events.push('storage-close');
                },
              }),
            },
          ],
        },
      },
      {
        name: 'test',
        root: '.',
        declaration: {
          apiVersion: 1,
          modules: [{ name: 'pdf', requires: ['storage'], replaces: true, create: input => new TestPDF(input) }],
        },
      },
    ],
    ['test', 'pdf']
  );
  let pdf;
  const composition = composeExtensionApplication(
    { config: {}, log: console },
    resolved,
    {
      handler: item => () => item.declaration.create(dependencies),
      policies: () => () => { throw new Error('Unexpected HTTP request in lifecycle test'); },
      module: item => () => {
        const instance = bindExtensionFactory(
          item.declaration,
          item.declaration.name === 'pdf' ? dependencies : undefined
        )();
        if (item.declaration.name === 'pdf') pdf = instance;
        return instance;
      },
    },
    overrides.initialization
  );
  return {
    app: composition.application,
    events,
    get pdf() {
      return pdf;
    },
    failClose(value) {
      closeFails = value;
    },
  };
}
function graph() {
  assert.equal(global.sails, undefined);
  assert.equal(
    Object.keys(require.cache).some(file =>
      /\/node_modules\/sails\/|\/redbox-core\/dist\/(?:index|CoreBase|CoreService)\.js$|\/compat\//.test(file)
    ),
    false
  );
}

test('PDF declarations are offline; normal generation requires explicit activation', async () => {
  const declaration = pdfExtension.registerRedboxExtension();
  assert(declaration.jobs['PDFService-CreatePDF']);
  assert.equal(declaration.configModels[0].name, 'pdfgen');
  const instance = fixture();
  try {
    await instance.app.initialize();
    assert.throws(() => instance.pdf.createPDF('oid', { metaMetadata: { brandId: 'brand' } }, {}, {}), /active/);
    assert.equal(instance.events.length, 0);
    await instance.app.activate();
    instance.pdf.createPDF('oid', { metaMetadata: { brandId: 'brand' } }, {}, {});
    await until(() => instance.events.includes('browser-close'));
    assert(instance.events.includes('write'));
  } finally {
    await instance.app.stop();
  }
  graph();
});
test('accepted PDF byte-store writes settle before runtime cleanup after a deadline and retry', async () => {
  const write = deferred(),
    entered = deferred();
  const instance = fixture({
    write: () => {
      entered.resolve();
      return write.promise;
    },
  });
  await instance.app.initialize();
  await instance.app.activate();
  instance.pdf.createPDF('oid', { metaMetadata: { brandId: 'brand' } }, {}, {});
  await entered.promise;
  await assert.rejects(instance.app.stop({ deadlineMs: 10 }), /deadline/);
  assert.equal(instance.app.status().cleanupPending, true);
  assert.equal(instance.events.includes('storage-close'), false);
  assert.throws(() => instance.pdf.createPDF('new', {}, {}, {}), /admission/);
  write.resolve();
  await instance.app.stop();
  assert(instance.events.includes('browser-close'));
  assert(instance.events.includes('storage-close'));
  graph();
});
test('scheduled retry fibers are interrupted and cannot generate after stop', async () => {
  const instance = fixture({
    options: { maxRetries: 2, retryDelayMs: 10000 },
    launch: async () => {
      throw new Error('launch unavailable');
    },
  });
  try {
    await instance.app.initialize();
    await instance.app.activate();
    instance.pdf.createPDF('oid', { metaMetadata: { brandId: 'brand' } }, {}, {});
    await until(() => instance.pdf.retryTasks.size === 1);
    await instance.app.stop();
    assert.equal(instance.pdf.retryTasks.size, 0);
    assert.equal(instance.events.filter(event => event === 'launch').length, 1);
  } finally {
    await instance.app.stop();
  }
  graph();
});
test('failed browser cleanup stays owned and application stop retries it observably', async () => {
  const instance = fixture();
  instance.failClose(true);
  await instance.app.initialize();
  await instance.app.activate();
  instance.pdf.createPDF('oid', { metaMetadata: { brandId: 'brand' } }, {}, {});
  await until(() => instance.pdf.generationTasks.size === 0);
  await assert.rejects(instance.app.stop(), /resource|drain|cleanup/i);
  assert.equal(instance.app.status().cleanupPending, true);
  instance.failClose(false);
  await instance.app.stop();
  assert(instance.events.filter(event => event === 'browser-close').length >= 3);
  graph();
});

test('required bootstrap failure leaves PDF generation and retries inactive', async () => {
  const instance = fixture({
    initialization: {
      coreBootstrap: [
        {
          name: 'required-import',
          run: async () => {
            throw new Error('Required initialization failed');
          },
        },
      ],
    },
  });
  await assert.rejects(instance.app.initialize(), /Required initialization failed/);
  assert.throws(() => instance.pdf.createPDF('oid', {}, {}, {}), /active/);
  assert.deepEqual(instance.events, ['storage-close']);
  assert.equal(instance.app.status().cleanupPending, false);
  graph();
});

test('saved version registers before wake and uses the durable claim after queue outage', async () => {
  const record = { revision: 7, metaMetadata: { brandId: 'brand' } };
  const events = [];
  let key, renderOptions, artifact;
  const instance = fixture({ dependencies: {
    records: { getMeta: async () => record },
    wake: async () => { events.push('wake'); throw new Error('queue offline'); },
    renditions: {
      register: async (saved, options) => {
        events.push('register');
        key = saved;
        renderOptions = options;
        return true;
      },
      claim: async worker => {
        assert.equal(worker, 'pdf');
        return {
          key, renderOptions, attempts: 0, retiredArtifactIds: [],
          startAttempt: async () => true,
          reserveArtifact: async id => { artifact = id; return true; },
          renew: async () => true,
          update: async (state, id) => { assert.equal(id, artifact); events.push(state); return true; },
        };
      },
    },
  } });
  try {
    await instance.app.initialize();
    await instance.app.activate();
    await instance.pdf.queueSavedVersionPdf('oid', record, {}, {}, 6);
    assert.deepEqual(events, []);
    const { builtinRecordHookName, convertBuiltinRecordHooks } = require('../../dist/recordTypes/RecordHookNames');
    const { RecordHookCoordinator } = require('../../dist/services/record-hooks/coordinator');
    const { createActionExecutionOperation } = require('../../dist/action-execution/executor');
    const expression = historicalPdf.saved;
    assert.equal(builtinRecordHookName(historicalPdf.create), 'pdf.create');
    assert.throws(() => convertBuiltinRecordHooks({ onUpdate: { post: [{ function: 'pdf.queueSavedVersion()' }] } }), /unsupported record hook/);
    assert.equal(builtinRecordHookName(expression), 'pdf.queueSavedVersion');
    assert.throws(() => convertBuiltinRecordHooks({ onUpdate: { post: [{ function: expression }] } }), /includeSavedRevision/);
    const hooks = convertBuiltinRecordHooks({
      onUpdate: { post: [{ function: expression, options: { includeSavedRevision: true } }] },
    });
    assert.equal(hooks.onUpdate.post[0].function, 'pdf.queueSavedVersion');
    const coordinator = new RecordHookCoordinator({
      operation: createActionExecutionOperation('onUpdate', undefined, 'oid'),
      resolveHook: hook => {
        assert.equal(hook.function, 'pdf.queueSavedVersion');
        return instance.pdf.queueSavedVersionPdf.bind(instance.pdf);
      },
    });
    await coordinator.recoverSavedRevisionPost('oid', record, { hooks }, 'onUpdate', {}, 7);
    assert.deepEqual(key, { oid: 'oid', brandId: 'brand', revision: 7, rendition: 'pdf:pdf' });
    await instance.pdf.processSavedVersionPdf();
    assert.deepEqual(events, ['register', 'wake', 'ready']);
    assert.match(artifact, /^pdf-oid-[0-9]{13}-[a-f0-9-]{36}[.]pdf$/);
    assert.deepEqual(instance.events.filter(x => ['revision', 'write'].includes(x)), ['revision', 'revision', 'write']);
  } finally {
    await instance.app.stop();
  }
  await assert.rejects(instance.pdf.processSavedVersionPdf(), /active/);
  graph();
});

test('status uses the selected handler, checks access twice and withholds stale results', async () => {
  const declaration = pdfExtension.registerRedboxExtension();
  assert.equal(declaration.jobs['PDFService-ProcessSavedRenditions'].fnName, 'pdfservice.processSavedVersionPdf');
  const route = declaration.routes.find(r => r.path === '/:branding/:portal/record/pdfStatus/:oid');
  assert.deepEqual(route.access, ['nocache', 'brandingandportal', 'iswebserviceauthenticated', 'checkauth']);
  const handler = declaration.handlers.find(h => h.name === route.handler);
  const fileId = 'pdf-oid-1700000000000.pdf';
  for (const denied of [false, true]) {
    let checks = 0;
    const run = handler.create({
      context: () => ({ brand: { id: 'brand', name: 'default' }, user: { username: 'reader' }, roles: [] }),
      apiVersion: () => '2.0',
      records: {
        getMeta: async () => ({ revision: 7, metaMetadata: { brandId: 'brand' } }),
        hasViewAccess: () => ++checks === 1 || !denied,
      },
      renditions: { get: async key => ({ ...key, status: 'ready', fileId }) },
      datastreams: { listDatastreams: async (oid, id, context) => {
        assert.deepEqual([oid, id, context.username], ['oid', fileId, 'reader']);
        return [{ fileId }];
      } },
    });
    let body, status = 200;
    await run({ params: { oid: 'oid', branding: 'default' }, query: { revision: '7', prefix: 'pdf' } }, {
      setHeader: (k, v) => assert.deepEqual([k, v], ['Cache-Control', 'no-store']),
      status(code) { status = code; return this; }, end() {}, json(value) { body = value; },
    });
    assert.equal(checks, 2);
    assert.equal(status, denied ? 403 : 200);
    if (denied) assert.equal(body, undefined);
    else assert.equal(body.data.pdf.file.fileId, fileId);
  }
});

test('portal binds exactly one live PDF provider and awaits the actual worker', async () => {
  const { bindPdfWorker } = require('../../dist/application/portal/application');
  const definitions = pdfExtension.registerRedboxExtension().jobs;
  const jobs = {};
  let provider;
  assert.throws(() => bindPdfWorker(jobs, {}, () => provider), /Missing/);
  bindPdfWorker(jobs, definitions, () => provider);
  assert.throws(() => bindPdfWorker(jobs, definitions, () => provider), /Duplicate/);
  const dispatch = jobs[definitions['PDFService-ProcessSavedRenditions'].fnName];
  await assert.rejects(dispatch({}), /unavailable/);
  const gate = deferred();
  let calls = 0;
  provider = { processSavedVersionPdf() {
    calls++;
    return gate.promise;
  } };
  const pending = dispatch({});
  let settled = false;
  const observed = pending.then(
    () => { settled = true; },
    error => { settled = true; return error; }
  );
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 1);
  assert.equal(settled, false, 'dispatch must wait for its worker');
  const failure = new Error('owned dispatch failure');
  gate.reject(failure);
  await assert.rejects(pending, /owned dispatch failure/);
  assert.equal(await observed, failure);
  assert.equal(calls, 1);
  graph();
});

test('PDF status negotiates query errors and never discloses files on authorization failures', async () => {
  const declaration = pdfExtension.registerRedboxExtension();
  const create = declaration.handlers.find(item => item.name === 'pdfStatus').create;
  const { apiVersion } = require('../../dist/http/express/responses');
  const detail = 'Invalid record, PDF revision or prefix.';
  for (const version of ['1.0', '2.0']) {
    for (const [scenario, expected] of [
      ['revision', 400], ['unsafe', 400], ['prefix', 400], ['missing-prefix', 400],
      ['anonymous', 401], ['wrong-brand', 404], ['missing', 404], ['foreign', 404],
      ['denied', 403], ['revoked', 403], ['moved', 404], ['deleted', 404],
    ]) {
      let reads = 0, files = 0, body, ended = false, code = 200;
      const headers = {};
      const run = create({
        apiVersion,
        context: () => scenario === 'anonymous' ? undefined : {
          brand: { id: 'b', name: scenario === 'wrong-brand' ? 'other' : 'default' },
          user: { username: 'reader' }, roles: [],
        },
        records: {
          getMeta: async () => {
            reads++;
            if (scenario === 'missing' || (scenario === 'deleted' && reads > 1)) return undefined;
            const foreign = scenario === 'foreign' || (scenario === 'moved' && reads > 1);
            return { revision: 7, metaMetadata: { brandId: foreign ? 'other' : 'b' } };
          },
          hasViewAccess: () => scenario !== 'denied' && !(scenario === 'revoked' && reads > 1),
        },
        renditions: { get: async key => ({ ...key, status: 'ready', fileId: 'pdf-private-1700000000000.pdf' }) },
        datastreams: { listDatastreams: async () => { files++; return [{}]; } },
      });
      const query = { revision: '7', prefix: 'pdf' };
      if (scenario === 'revision') query.revision = '-1';
      if (scenario === 'unsafe') query.revision = '9007199254740992';
      if (scenario === 'prefix') query.prefix = '../private';
      if (scenario === 'missing-prefix') delete query.prefix;
      await run({ params: { oid: 'private', branding: 'default' }, query, headers: { 'x-redbox-api-version': version } }, {
        setHeader(k, v) { headers[k] = v; },
        status(n) { code = n; return this; },
        end() { ended = true; },
        json(data) { body = data; },
      });
      assert.equal(code, expected, scenario);
      assert.equal(headers['Cache-Control'], 'no-store');
      assert.equal(files, ['revoked', 'moved', 'deleted'].includes(scenario) ? 1 : 0);
      if (expected === 400) {
        assert.equal(reads, 0);
        assert.deepEqual(body, version === '2.0' ? { errors: [{ detail }], meta: {} } : { message: detail, details: '' });
      } else {
        assert.equal(ended, true);
        assert.equal(body, undefined);
      }
    }
  }
});

test('the optional PDF owner must own both the protected status route and the dispatcher', () => {
  const { selectedPdfOwner } = require('../../dist/application/portal/application');
  const empty = { modules: [], handlers: [], routes: [], providers: [] };
  assert.equal(selectedPdfOwner(empty), undefined);
  const declaration = pdfExtension.registerRedboxExtension();
  const provider = { name: 'pdf', declaration };
  const selected = { providers: [provider] };
  for (const field of ['modules', 'handlers', 'routes'])
    selected[field] = declaration[field].map(item => ({ provider: provider.name, declaration: item }));
  assert.equal(selectedPdfOwner(selected), selected.modules[0]);
  for (const field of ['modules', 'handlers', 'routes'])
    assert.throws(() => selectedPdfOwner({ ...selected, [field]: [{ ...selected[field][0], provider: 'foreign' }] }), /one selected/);
  assert.throws(() => selectedPdfOwner({ ...selected, providers: [provider, { ...provider, name: 'foreign' }] }), /one selected/);
  assert.throws(() => selectedPdfOwner({ ...selected, modules: [] }), /one selected/);
  const route = selected.routes[0];
  assert.throws(() => selectedPdfOwner({ ...selected, routes: [{ ...route, declaration: { ...route.declaration, access: 'public' } }] }), /one selected/);
});

test('installed PDF subpaths retain extensionless and explicit JavaScript resolution', () => {
  const { createRequire } = require('node:module');
  const path = require('node:path');
  const fromPdf = createRequire(path.resolve(__dirname, '../../../sails-hook-redbox-pdfgen/package.json'));
  const name = '@researchdatabox/sails-hook-redbox-pdfgen';
  for (const file of ['index', 'extension', 'api/services/PDFService', 'config/pdfgen', 'config/agendaQueue'])
    assert.equal(fromPdf.resolve(name + '/dist/' + file), fromPdf.resolve(name + '/dist/' + file + '.js'));
  assert.equal(fromPdf.resolve(name + '/dist/api/services'), fromPdf.resolve(name + '/dist/api/services/index.js'));
  assert.equal(fromPdf.resolve(name), fromPdf.resolve(name + '/dist/index.js'));
  assert.equal(fromPdf.resolve(name + '/extension'), fromPdf.resolve(name + '/dist/extension.js'));
});

test('saved PDFs reject standalone, queued, nested, delete and non-post placements', () => {
  const { convertBuiltinRecordHook, convertBuiltinRecordHooks } = require('../../dist/recordTypes/RecordHookNames');
  const { convertQueuedRecordHookData } = require('../../dist/queues/migrateRecordHooks');
  for (const { name, options: paper } of pdfCases) {
    const saved = { function: name, options: { includeSavedRevision: true, ...paper } };
    const convert = hook => convertBuiltinRecordHooks({ onUpdate: { post: [hook] } });
    const placement = /direct create, update or transition post/;
    assert.throws(() => convertBuiltinRecordHook(saved), placement);
    assert.throws(() => convertQueuedRecordHookData({ triggerConfiguration: saved }), placement);
    assert.throws(() => convertBuiltinRecordHooks({ onDelete: { post: [saved] } }), placement);
    for (const mode of ['onCreate', 'onUpdate', 'onTransitionWorkflow']) {
      for (const phase of ['pre', 'postSync'])
        assert.throws(() => convertBuiltinRecordHooks({ [mode]: { [phase]: [saved] } }), placement);
      for (const options of [{}, { includeSavedRevision: false }, { includeSavedRevision: 'true' }])
        assert.throws(() => convertBuiltinRecordHooks({ [mode]: { post: [{ function: name, options: { ...options, ...paper } }] } }), /includeSavedRevision/);
    }
    for (const nested of [{ hooks: [saved] }, { onNotifySuccess: [saved] }, { triggerConfiguration: saved }]) {
      const parent = { function: 'record.runTemplates', options: { includeSavedRevision: true, ...nested } };
      assert.throws(() => convert(parent), placement);
      assert.throws(() => convert({ function: 'pdf.create', options: { hooks: [parent] } }), placement);
      assert.throws(() => convert({ ...saved, options: { ...saved.options, ...nested } }), placement);
    }
  }
});

test('ordinary PDF callbacks still convert recursively while template data remains opaque', () => {
  const { convertBuiltinRecordHook } = require('../../dist/recordTypes/RecordHookNames');
  for (const spelling of pdfSpellings) {
    const create = Object.freeze({ function: spelling.create });
    const template = Object.freeze({ function: spelling.saved, hooks: [create] });
    const result = convertBuiltinRecordHook({
      function: 'record.queueTriggerCall',
      options: { hooks: [create], onNotifySuccess: [create], triggerConfiguration: create, template },
    });
    for (const callback of [result.options.hooks[0], result.options.onNotifySuccess[0], result.options.triggerConfiguration]) {
      assert.equal(callback.function, 'pdf.create');
      assert.notEqual(callback, create);
    }
    assert.equal(result.options.template, template);
    assert.equal(template.function, spelling.saved);
    assert.equal(create.function, spelling.create);
  }
});

test('direct create, update and saved transition posts receive the committed revision for either spelling', async () => {
  const { convertBuiltinRecordTypeHooks } = require('../../dist/recordTypes/RecordHookNames');
  const { RecordHookCoordinator } = require('../../dist/services/record-hooks/coordinator');
  const { createActionExecutionOperation } = require('../../dist/action-execution/executor');
  const registered = [];
  const instance = fixture({ dependencies: {
    renditions: { register: async key => { registered.push(key); return true; } },
    wake: async () => {},
  } });
  try {
    await instance.app.initialize();
    await instance.app.activate();
    const record = { revision: 43, metaMetadata: { brandId: 'brand' } };
    await assert.rejects(instance.pdf.queueSavedVersionPdf('oid', record, {}, {}), /committed revision/);
    assert.equal(registered.length, 0);
    for (const mode of ['onCreate', 'onUpdate', 'onTransitionWorkflow']) {
      for (const { name, options: paper, prefix } of pdfCases) {
        const { sample } = convertBuiltinRecordTypeHooks({
          sample: { hooks: { [mode]: { post: [{ function: name, options: { includeSavedRevision: true, ...paper } }] } } },
        });
        const oid = 'saved-' + registered.length;
        const coordinator = new RecordHookCoordinator({
          operation: createActionExecutionOperation(mode, undefined, oid),
          resolveHook: (hook, actualMode, phase) => {
            assert.equal(actualMode, mode);
            assert.equal(phase, 'post');
            assert.equal(hook.function, 'pdf.queueSavedVersion');
            return instance.pdf.queueSavedVersionPdf.bind(instance.pdf);
          },
        });
        const before = registered.length;
        await coordinator.recoverSavedRevisionPost(oid, record, sample, mode, {}, 43);
        assert.equal(registered.length, before + 1);
        assert.deepEqual(registered[before], { oid, brandId: 'brand', rendition: 'pdf:' + prefix, revision: 43 });
      }
    }
    assert.equal(registered.length, 18);
  } finally {
    await instance.app.stop();
  }
  graph();
});
