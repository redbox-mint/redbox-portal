'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { registerRedboxExtension } = require('./hook/extension.cjs');
const { fixtures } = require('./hook/seed');
const formName = 'rdmp-reporting-demo';
const provider = 'redbox-hook-reporting-demo';
const run = ports => registerRedboxExtension().bootstrap[0].run(ports);

function store() {
  const rows = new Map(), docs = new Map(), events = [];
  const ports = {
    signal: new AbortController().signal,
    async checkSchema() {},
    async prepare() { return { brand: 'main', other: 'foreign' }; },
    async read(key) { return rows.get(key); },
    async create(row) {
      assert(!rows.has(row.redboxOid));
      rows.set(row.redboxOid, { ...row, id: 'physical' });
    },
    async index({ attrs: { data } }) {
      assert.equal(data.id, data.redboxOid);
      assert.equal(rows.get(data.id).id, 'physical');
      const acl = data.authorization;
      docs.set(data.id, {
        id: data.id, redbox_acl2_version: '1', redbox_acl2_brand: data.metaMetadata.brandId,
        redbox_acl2_view: acl.view, redbox_acl2_edit: acl.edit,
        redbox_acl2_view_roles: acl.viewRoles, redbox_acl2_edit_roles: acl.editRoles,
      });
    },
    async indexed() { return { numFound: docs.size, docs: [...docs.values()] }; },
    ready(event) { events.push(event); },
  };
  return { rows, docs, events, ports };
}

test('public installation resolves offline and contributes one independent form', async t => {
  const fs = require('node:fs/promises');
  const path = require('node:path');
  const { loadInstalledExtensionProviders } = require('@researchdatabox/redbox-core/dist/extensions/resolution.js');
  const root = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'demo-provider-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, 'node_modules'));
  const manifest = path.join(root, 'package.json');
  await fs.writeFile(manifest, JSON.stringify({ dependencies: {} }));
  assert.equal((await loadInstalledExtensionProviders(root)).providers.length, 0);
  await fs.writeFile(manifest, JSON.stringify({ dependencies: { [provider]: '1.0.0' }, hookLoadPriority: [provider] }));
  await assert.rejects(loadInstalledExtensionProviders(root));
  await fs.symlink(path.join(__dirname, 'hook'), path.join(root, 'node_modules', provider), 'dir');
  const { providers } = await loadInstalledExtensionProviders(root);
  assert.deepEqual(providers.map(p => p.name), [provider]);
  const declaration = providers[0].declaration;
  assert.deepEqual(Object.keys(declaration.forms), [formName]);
  assert.notEqual(declaration.forms[formName], registerRedboxExtension().forms[formName]);
  assert.equal(declaration.bootstrap[0].name, 'reporting-demo.seed');
  assert.equal(declaration.config, undefined);
});

test('selection rejects absent owner, wrong work, duplicate form, unisolated storage and disabled reporting', () => {
  const { selectReportingDemo } = require('@researchdatabox/redbox-core/dist/application/portal/reportingDemo.js');
  const declaration = registerRedboxExtension();
  const selected = { name: provider, root: '/opt/redbox-portal/node_modules/' + provider, declaration };
  const graph = {
    providers: [selected], modules: [{ provider: '@researchdatabox/sails-hook-redbox-storage-mongo', declaration: { name: 'storage' } }],
    bootstrap: [{ provider, declaration: declaration.bootstrap[0] }],
  };
  const mongo = 'mongodb://mongodb:27017/reporting-demo-';
  const config = {
    environment: 'mcpdemo', reporting: { enabled: true }, auth: { defaultBrand: 'default' },
    recordtype: { rdmp: { reporting: { enabled: true, forms: [formName], searchCore: 'default',
      allowedRoles: ['Researcher', 'Librarians', 'Admin'] } } },
    redboxSession: { name: 'redbox.reporting-demo.sid', mongoUrl: mongo + 'sessions' },
    agendaQueue: { options: { backend: 'mongodb', db: mongo + 'agenda' } },
    datastores: { mongodb: { url: mongo + 'portal' }, redboxStorage: { url: mongo + 'storage' } },
    solr: { cores: { default: { options: { host: 'solr', port: 8983, core: 'redbox' } } } },
  };
  const options = { environment: 'mcpdemo', files: { application: '/opt/redbox-portal/support/development/mcp-reporting/application.cjs' } };
  const select = (g = graph, c = config, o = options) => selectReportingDemo(g, c, o, declaration.forms);
  const empty = { providers: [], bootstrap: [] };
  assert.equal(select(empty, {}, {}), undefined);
  assert.equal(select(), graph.bootstrap[0]);
  for (const g of [empty, { ...graph, modules: [] }, { ...graph, bootstrap: [] },
    { ...graph, providers: [selected, { ...selected, name: 'foreign' }] },
    { ...graph, bootstrap: [{ ...graph.bootstrap[0], provider: 'foreign' }] }]) assert.throws(() => select(g));
  assert.throws(() => select(graph, config, { ...options, environment: 'production' }));
  assert.throws(() => select(graph, { ...config, reporting: { enabled: false } }));
  assert.throws(() => select(graph, { ...config, datastores: { ...config.datastores, redboxStorage: { url: mongo + 'portal' } } }));
});

test('restart repairs partial index without duplicating records or touching another owner', async () => {
  const first = store(), second = store();
  const index = first.ports.index;
  first.ports.index = async job => {
    if (first.rows.size === 4) throw new Error('index failure');
    return index(job);
  };
  await assert.rejects(run(first.ports), /index failure/);
  assert.equal(first.events.length, 0);
  first.ports.index = index;
  await run(first.ports);
  await run(first.ports);
  assert.deepEqual(first.events.map(e => e.created), [356, 0]);
  assert.equal(first.docs.size, 360);
  assert.equal(first.events[1].expected.visible, 324);
  assert.equal(second.rows.size, 0);
  assert.equal(second.events.length, 0);
});

test('incomplete schema, aborted work, incorrect tenant, partial index and changed ACL never announce readiness', async () => {
  for (const fault of [
    p => { p.checkSchema = async () => { throw new Error('schema'); }; },
    p => { p.signal = AbortSignal.abort(); },
    p => { p.prepare = async () => ({ brand: 'a', other: 'a' }); },
    p => { p.indexed = async () => ({ numFound: 360, docs: [] }); },
    p => { p.create = async () => { throw new Error('save'); }; },
    (p, rows) => { const record = fixtures()[0]; record.metaMetadata.brandId = 'main';
      record.authorization.view = ['unexpected']; rows.set(record.redboxOid, record); },
    (p, rows, docs) => { p.indexed = async () => {
      const all = [...docs.values()]; all[324].redbox_acl2_view = ['reporting-researcher'];
      return { numFound: 360, docs: all };
    }; },
  ]) {
    const { ports, rows, docs, events } = store();
    fault(ports, rows, docs);
    await assert.rejects(run(ports));
    assert.equal(events.length, 0);
  }
});

test('demo root and discovery share the same native provider and isolated Compose inputs', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  assert.equal(require('./hook').registerRedboxExtension, registerRedboxExtension);
  assert.deepEqual(Object.keys(require('./hook/seed')).sort(), ['expectedResults', 'fixtures', 'indexFixture']);
  const compose = fs.readFileSync(path.join(__dirname, 'docker-compose.yml'), 'utf8');
  assert.match(compose, /entrypoint: \[node, --enable-source-maps, app\.express\.cjs\]/);
  assert.match(compose, /REDBOX_SESSION_SECRET: \$\{RBPORTAL_DEMO_SESSION_SECRET:\?[^{}]+\}/);
  assert.match(compose, /solr: \{ condition: service_healthy \}/);
  assert.match(compose, /localhost:8983\/solr\/redbox\/schema/);
});

test('schema, ownership, all persisted documents and indexed permissions precede readiness', async () => {
  const { ports, rows, docs, events } = store();
  const prepare = ports.prepare;
  const indexed = ports.indexed;
  let checked = false;
  ports.checkSchema = async () => {
    assert.equal(rows.size, 0);
    checked = true;
  };
  ports.prepare = async () => {
    assert.equal(checked, true);
    return prepare();
  };
  ports.indexed = async () => {
    assert.equal(rows.size, 360);
    assert.equal(docs.size, 360);
    assert.equal(events.length, 0);
    return indexed();
  };
  await run(ports);
  assert.deepEqual(events, [{
    event: 'reporting_demo_ready', created: 360, expected: require('./hook/seed').expectedResults(),
  }]);
  assert.equal([...rows.values()].filter(row => row.metaMetadata.brandId === 'foreign').length, 12);
});

test('a duplicate search key or cancellation during final verification prevents readiness', async () => {
  for (const abort of [false, true]) {
    const { ports, events } = store();
    const controller = new AbortController();
    ports.signal = controller.signal;
    const indexed = ports.indexed;
    ports.indexed = async () => {
      const result = await indexed();
      if (abort) controller.abort();
      else result.docs[1] = result.docs[0];
      return result;
    };
    await assert.rejects(run(ports));
    assert.deepEqual(events, []);
  }
});
