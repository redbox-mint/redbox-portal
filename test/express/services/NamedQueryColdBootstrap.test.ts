const authenticated = new Set<supertest.Agent>();
async function closeSessions() {
  const errors: unknown[] = [];
  for (const agent of [...authenticated].reverse()) {
    try {
      const token = await agent.get('/csrfToken?branding=default&portal=rdmp').expect(200);
      if (!token.body._csrf) throw new Error('Missing logout CSRF token');
      await agent.post('/default/rdmp/user/logout').set('X-CSRF-Token', token.body._csrf).send({}).expect(302);
      authenticated.delete(agent);
    } catch (error) { errors.push(error); }
  }
  if (errors.length) throw new AggregateError(errors, 'Authenticated session cleanup failed');
}

if (require.main === module) require('../../helpers/compiledCore.cjs').requireCompiledCore();
const { current: activePortal, service: selectedDomain } = require('../../helpers/portalFixture.cjs');
const compiled = (name: string) => require(require('node:path').join(
  require('node:path').dirname(require.resolve('@researchdatabox/redbox-core/package.json')), 'dist', name + '.js'
));
import { escapeRegExp } from 'lodash';
const { prismaDatabase, getIdentityRepositories, getReferenceRepositories, getBrandingRepository } = compiled('persistence/runtime');
const { prismaModelFilter } = compiled('persistence/prisma/modelFilter');
const aliases: Record<string, string> = { RBReport: 'report' };
const collection = (name: string) => aliases[name] ?? name.toLowerCase();
async function model(name: string): Promise<any> {
  const storage = [
    'IntegrationAudit',
    'BrandingConfigHistory',
    'RecordAudit',
    'Record',
    'DeletedRecord',
    'RecordSchemaArtifact',
    'RecordSchemaReference',
  ].includes(name);
  const client = storage ? await prismaDatabase(activePortal().owner, 'redboxStorage') : await prismaDatabase(activePortal().owner, 'mongodb');
  return client.orm[collection(name)];
}
function predicate(input: any = {}): any {
  if (typeof input === 'string') return { _id: input };
  return Object.fromEntries(
    Object.entries(input.where ?? input).map(([key, value]: [string, any]) => {
      if (['or', 'and'].includes(key)) return ['$' + key, value.map(predicate)];
      if (Array.isArray(value)) value = { $in: value };
      else if (value && typeof value.startsWith === 'string') value = { $regex: '^' + escapeRegExp(value.startsWith) };
      else if (value && typeof value === 'object' && typeof value.contains === 'string')
        value = { $regex: escapeRegExp(value.contains) };
      else if (value && typeof value === 'object' && !(value instanceof Date))
        value = Object.fromEntries(
          Object.entries(value).map(([op, v]) => [
            { in: '$in', nin: '$nin', '!=': '$ne', '>': '$gt', '>=': '$gte', '<': '$lt', '<=': '$lte' }[op] ?? op,
            v,
          ])
        );
      return [key === 'id' ? '_id' : key, value];
    })
  );
}
function snapshot(row: any): any {
  if (!row) return null;
  const { _id, ...values } = row;
  return { ...values, id: _id };
}
function order(value: any): any {
  if (!value) return undefined;
  const parts =
    typeof value === 'string'
      ? value.split(',').map((v: string) => {
          const [field, direction = 'ASC'] = v.trim().split(/\s+/);
          return { [field]: direction };
        })
      : Array.isArray(value)
        ? value
        : [value];
  return Object.assign(
    {},
    ...parts.map((part: any) =>
      Object.fromEntries(
        Object.entries(part).map(([k, v]) => [k === 'id' ? '_id' : k, v === 'DESC' || v === -1 ? -1 : 1])
      )
    )
  );
}
async function fixtureRows(name: string, where: any = {}, options: any = {}): Promise<any[]> {
  if (options.populate && ['User', 'Role', 'PathRule'].includes(name))
    return getIdentityRepositories(activePortal().owner).list(collection(name) as any, where, { populate: [options.populate] });
  let query = (await model(name)).where(prismaModelFilter(predicate(where)));
  if (options.sort ?? where.sort) query = query.orderBy(order(options.sort ?? where.sort));
  if (options.skip) query = query.offset(options.skip);
  if (options.limit) query = query.limit(options.limit);
  return (await query.all().toArray()).map(snapshot);
}
async function fixtureRow(name: string, where: any, options: any = {}): Promise<any> {
  return (await fixtureRows(name, where, options))[0] ?? null;
}
async function fixtureCount(name: string, where: any = {}): Promise<number> {
  return (await fixtureRows(name, where)).length;
}
async function fixtureCreate(name: string, values: any): Promise<any> {
  if (name === 'NamedQuery') return getReferenceRepositories(activePortal().owner).namedQueries.createDefinition(values);
  if (name === 'RBReport') return getReferenceRepositories(activePortal().owner).reports.createDefinition(values);
  if (name === 'Role' || name === 'PathRule')
    return getIdentityRepositories(activePortal().owner).create(name === 'Role' ? 'role' : 'pathrule', values);
  if (name === 'User') return getIdentityRepositories(activePortal().owner).create('user', values);
  if (name === 'BrandingConfig') return getBrandingRepository(activePortal().owner).createBrand(values);
  const { id, ...data } = values;
  return snapshot(
    await (
      await model(name)
    ).create({
      ...data,
      ...(id ? { _id: id } : {}),
      createdAt: data.createdAt ?? new Date().toISOString(),
      updatedAt: data.updatedAt ?? new Date().toISOString(),
    })
  );
}

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { MongoClient } from 'mongodb';
import supertest from 'supertest';
const { cleanupPersistence } = compiled('persistence/runtime');
const { createPortalHost } = compiled('application/portal/host');
const { prepareSelectedPersistenceIndexes } = compiled('persistence/maintenance');
const { selectedAgendaMongoOptions } = compiled('queues/indexes');
const { persistenceStatus } = compiled('persistence/runtime');
import { lifecycleDefinitions, lifecycleOid, lifecycleTitle } from '../../integration/helpers/named-query-lifecycle.fixtures';

/** Two fresh application processes, not a re-import into the suite's warm Express instance. */
if (require.main !== module) describe('named query cold bootstrap and process restart', function () {
  this.timeout(240_000);
  const database = `named_query_lifecycle_${randomUUID().replace(/-/g, '')}`;
  const storageDatabase = `${database}_storage`;
  const recordOid = `${lifecycleOid}-${database.slice('named_query_lifecycle_'.length)}`;
  let client: MongoClient;
  let ownsDatabases = false;
  let root: string;
  let mongoUrl: string;
  let storageUrl: string;
  let coldFinished = false;

  before(async () => {
    const url = new URL(activePortal().config.datastores.mongodb.url);
    url.pathname = `/${database}`;
    mongoUrl = url.toString();
    url.pathname = `/${storageDatabase}`;
    storageUrl = url.toString();
    client = await MongoClient.connect(mongoUrl);
    assert.deepEqual(await client.db().listCollections().toArray(), [], 'cold database must be empty');
    assert.deepEqual(await client.db(storageDatabase).listCollections().toArray(), [], 'cold storage must be empty');
    ownsDatabases = true;
    root = await fs.mkdtemp(path.join(tmpdir(), 'named-query-lifecycle-'));
    await fs.mkdir(path.join(root, 'namedqueries'));
    for (const [name, definition] of Object.entries(lifecycleDefinitions(recordOid))) {
      await fs.writeFile(path.join(root, 'namedqueries', `${name}.json`), JSON.stringify(definition));
    }

  });

  after(async () => {
    // Parent teardown also runs after a worker assertion, failed lift or timeout.
    // Attempt every cleanup even if another resource fails to release.
    const results = await Promise.allSettled([
      (async () => {
        if (!client) return;
        try {
          if (!ownsDatabases) return;
          const drops = await Promise.allSettled([
            client.db().dropDatabase(),
            client.db(storageDatabase).dropDatabase(),
          ]);
          const errors = drops.filter(result => result.status === 'rejected').map(result => result.reason);
          if (errors.length) throw new AggregateError(errors, 'Lifecycle database cleanup failed');
        } finally {
          await client.close();
        }
      })(),
      (async () => {
        if (root) await fs.rm(root, { recursive: true, force: true });
      })(),
    ]);
    const errors = results.filter(result => result.status === 'rejected').map(result => result.reason);
    if (errors.length) throw new AggregateError(errors, 'Named-query lifecycle cleanup failed');
    console.log('NAMED_QUERY_LIFECYCLE_CLEANUP_PASS');
  });

  async function run(phase: 'cold' | 'restart') {
    const log = path.join(root, phase + '.log');
    await fs.mkdir(path.dirname(log), { recursive: true });
    try {
      const result = await promisify(execFile)(
        process.execPath,
        [
          // Node 24/26 support this flag. Use ts-node consistently with the
          // committed runner instead of Node's native TypeScript stripping.
          '--no-experimental-strip-types',
          '--require',
          'ts-node/register/transpile-only',
          '--require', './test/helpers/compiledCore.cjs', __filename,
          phase,
          root,
        ],
        {
          env: {
            ...process.env,
            NAMED_QUERY_LIFECYCLE_MONGO_URL: mongoUrl,
            NAMED_QUERY_LIFECYCLE_STORAGE_URL: storageUrl,
            NAMED_QUERY_LIFECYCLE_OID: recordOid,
            NAMED_QUERY_LIFECYCLE_SOLR_HOST: activePortal().config.solr.cores.default.options.host,
            NAMED_QUERY_LIFECYCLE_SOLR_PORT: String(activePortal().config.solr.cores.default.options.port),
          },
          timeout: 210_000,
          killSignal: 'SIGKILL',
          maxBuffer: 32 * 1024 * 1024,
        }
      );
      await fs.writeFile(log, result.stdout + result.stderr);
      console.log(result.stdout);
      if (result.stderr) console.error(result.stderr);
      assert.match(result.stdout, new RegExp(`NAMED_QUERY_LIFECYCLE_${phase.toUpperCase()}_PASS`));
    } catch (error) {
      if (error instanceof Error && 'stdout' in error && 'stderr' in error) {
        await fs.writeFile(log, String(error.stdout) + String(error.stderr));
      }
      // Keep child startup/assertion diagnostics in the mounted runner output even
      // though successful teardown removes its isolated database and fixture tree.
      console.error(await fs.readFile(log, 'utf8').catch(() => 'Child did not produce a log.'));
      throw error;
    }
  }

  it('imports form-dependent GraphQL and legacy files on an empty first lift while execution is disabled', async () => {
    await run('cold');
    coldFinished = true;
  });

  it('retains persisted edits, identities and executable saved/direct results in a new process', async () => {
    assert.ok(coldFinished, 'cold phase must pass before restart can be verified');
    await run('restart');
  });
});
async function main() {
  const oidPrefix = require("../../integration/helpers/named-query-lifecycle.fixtures").lifecycleOid;
  const [phase, root] = process.argv.slice(2);
  assert.ok(phase === 'cold' || phase === 'restart');
  const mongoUrl = process.env.NAMED_QUERY_LIFECYCLE_MONGO_URL;
  const storageUrl = process.env.NAMED_QUERY_LIFECYCLE_STORAGE_URL;
  const lifecycleOid = process.env.NAMED_QUERY_LIFECYCLE_OID;
  assert.ok(mongoUrl && new URL(mongoUrl).pathname.startsWith('/named_query_lifecycle_'));
  assert.equal(new URL(storageUrl).pathname, `${new URL(mongoUrl).pathname}_storage`);
  assert.equal(
    lifecycleOid,
    `${oidPrefix}-${new URL(mongoUrl).pathname.slice('/named_query_lifecycle_'.length)}`
  );
  console.log(
    'NAMED_QUERY_LIFECYCLE_RUNTIME',
    JSON.stringify({ node: process.version, execArgv: process.execArgv, uid: process.getuid?.(), root, lifecycleOid })
  );
  require('../../helpers/compiledCore.cjs').requireCompiledCore();
  const { REDBOX_APPLICATION_CONFIG, REDBOX_ENVIRONMENT_CONFIG, ...env } = process.env;
  delete env.REDBOX_LOCAL_CONFIG;
  const local = path.join(root, phase + '.cjs');
  const options = {
    vocab: { bootstrapFigshareImports: false },
    redboxSession: { cookie: { secure: 'auto' } },
    bootstrap: { bootstrapDataPath: root }, appmode: { bootstrapAlways: false },
    recordGraphql: { ...compiled('config/recordGraphql.config').recordGraphql,
      enabled: false, cursorSecret: 'isolated-named-query-lifecycle-secret' },
    solr: { cores: { default: { options: {
      host: env.NAMED_QUERY_LIFECYCLE_SOLR_HOST, port: Number(env.NAMED_QUERY_LIFECYCLE_SOLR_PORT),
    } } } },
  };
  await fs.writeFile(local, 'module.exports = ' + JSON.stringify(options), { mode: 0o600, flag: 'wx' });
  const log = Object.fromEntries(['info','warn','error','fatal','debug','trace','verbose','silly','crit','log','blank','silent']
    .map(key => [key, (...values) => console.error(key, ...values)]));
  const portal = await createPortalHost({
    appPath: process.cwd(), environment: 'integrationtest', includeDevDependencies: true,
    localesDirectory: path.resolve('language-defaults'), log, argv: [],
    files: { application: REDBOX_APPLICATION_CONFIG, environment: REDBOX_ENVIRONMENT_CONFIG, local },
    env: { ...env, REDBOX_MONGODB_URL: mongoUrl, REDBOX_STORAGE_MONGODB_URL: storageUrl,
      REDBOX_SESSION_MONGODB_URL: mongoUrl, REDBOX_AGENDA_MONGODB_URL: mongoUrl,
      REDBOX_BOOTSTRAP_DATA_PATH: root, REDBOX_PORT: '0', REDBOX_HOSTNAME: '127.0.0.1',
      REDBOX_SESSION_SECRET: 'isolated-session-' + lifecycleOid, REDBOX_ADMIN_PASSWORD: 'rbadmin' },
  });
  const { config } = portal;
  const { resolveDatastore, resolveSessionDatastore } = compiled('persistence/mongodb/configuration');
  assert.equal(resolveDatastore(config.datastores.mongodb).database, new URL(mongoUrl).pathname.slice(1));
  assert.equal(resolveDatastore(config.datastores.redboxStorage).database, new URL(storageUrl).pathname.slice(1));
  assert.equal(resolveSessionDatastore(config.redboxSession).database, new URL(mongoUrl).pathname.slice(1));
  assert.equal(config.agendaQueue.options.db, mongoUrl);
  assert.equal(config.bootstrap.bootstrapDataPath, root);
  if (phase === 'cold') {
    const fixture = { config, log };
    try {
      const report = await prepareSelectedPersistenceIndexes(fixture, 'ensure', {
        storage: portal.preflight, session: config.redboxSession, agenda: selectedAgendaMongoOptions(config.agendaQueue),
      });
      assert.equal(report.ready, true, 'cold lifecycle fixture indexes must be ready');
    } finally { await cleanupPersistence(fixture); }
  }
  const lifecycle = require('../../helpers/portalFixture.cjs').session({
    create: async () => portal, persistenceStatus,
    bind: async (host, target) => {
      const ref = host.data.reference;
      Object.assign(target, { owner: host.owner, server: Reflect.get(host.host, 'server'),
        config: { ...config }, services: { BrandingService: ref.branding.get(), NamedQueryService: ref.queries.get() } });
      const ports = ref.graphql.dependencies;
      const grid = ports.getGridEnvironment;
      ports.getGridEnvironment = async (...args) => ({
        ...await grid.apply(ports, args), cursorSecret: target.config.recordGraphql.cursorSecret,
      });
      ref.graphql.dependencies.getConfig = () => target.config.recordGraphql;
    },
  });
  await lifecycle.start();
  let failed = false;
  try {
    const brand = selectedDomain('BrandingService').getDefault();
    const definitions = lifecycleDefinitions(lifecycleOid);
    const storedRows = () =>
      fixtureRows('NamedQuery', { branding: brand.id, name: ['coldGraphql', 'coldLegacy', 'aInvalid'] }) as Promise<
        Array<{ name: string; description?: string }>
      >;
    const rows = await storedRows();
    assert.deepEqual(rows.map(row => row.name).sort(), ['coldGraphql', 'coldLegacy']);
    await fs.access(path.join(root, 'namedqueries/aInvalid.json'));
    assert.equal(activePortal().config.recordGraphql.enabled, false);
    const imported = await selectedDomain('NamedQueryService').getNamedQueryConfig(brand, 'coldGraphql');
    assert.deepEqual(imported.graphql, definitions.coldGraphql.graphql);
    const legacy = await selectedDomain('NamedQueryService').getNamedQueryConfig(brand, 'coldLegacy');
    assert.equal(legacy.source, undefined);
    assert.deepEqual(legacy.mongoQuery, definitions.coldLegacy.mongoQuery);
    const session = supertest.agent(activePortal().server);
    const base = '/default/rdmp';
    const loginCsrf = (await session.get('/csrfToken?branding=default&portal=rdmp').expect(200)).body._csrf;
    assert.equal(typeof loginCsrf, 'string');
    await session
      .post('/user/login_local')
      .set('X-Source', 'jsclient')
      .set('X-CSRF-Token', loginCsrf)
      .send({ username: 'admin', password: 'rbadmin', branding: 'default', portal: 'rdmp' })
      .expect(200);
    authenticated.add(session);
    const csrf = (await session.get('/csrfToken?branding=default&portal=rdmp').expect(200)).body._csrf;
    const headers = { 'X-CSRF-Token': csrf, 'X-ReDBox-Api-Version': '2.0' };
    const saved = () =>
      session
        .get(`${base}/api/report/namedQuery`)
        .set(headers)
        .query({ queryName: 'coldGraphql', search: lifecycleOid });
    // Import must neither need enabled execution nor grant it to a caller.
    await saved().expect(503);
    await assert.rejects(selectedDomain('NamedQueryService').performNamedQueryFromConfig(imported, {}, brand, 0, 25), {
      code: 'GRAPHQL_CONTEXT_REQUIRED',
    });
    activePortal().config.recordGraphql = { ...activePortal().config.recordGraphql, enabled: true };

    const stateFile = path.join(root, 'persisted.json');
    if (phase === 'cold') {
      assert.equal(await fixtureCount('Record'), 0, 'cold import must finish before any record fixture exists');
      await fixtureCreate('Record', {
        redboxOid: lifecycleOid,
        metadata: { title: lifecycleTitle },
        metaMetadata: {
          brandId: brand.id,
          type: 'dataPublication',
          form: 'dataPublication-1.0-draft',
          searchCore: 'default',
        },
        workflow: { stage: 'draft' },
        authorization: { view: ['admin'], edit: [], viewRoles: [], editRoles: [] },
      });
      for (const [name, definition] of Object.entries({ coldGraphql: imported, coldLegacy: legacy })) {
        await session
          .put(`${base}/api/named-query/${name}`)
          .set(headers)
          .send({ ...definition, description: 'Saved edit survives process restart' })
          .expect(200);
      }
      await fs.writeFile(stateFile, JSON.stringify({ pid: process.pid, rows: await storedRows() }));
    } else {
      const state = JSON.parse(await fs.readFile(stateFile, 'utf8'));
      assert.notEqual(process.pid, state.pid, 'restart must use a new application process');
      assert.deepEqual(
        [...rows].sort((a, b) => a.name.localeCompare(b.name)),
        state.rows.sort((a, b) => a.name.localeCompare(b.name)),
        'startup import must preserve persisted IDs, edits and source fields'
      );
      assert.equal((await fixtureRow('Record', { redboxOid: lifecycleOid })).metadata.title, lifecycleTitle);
    }
    const result = (await saved().expect(200)).body.data;
    assert.equal(result.source, 'graphql');
    assert.deepEqual(result.records, [{ oid: lifecycleOid, title: lifecycleTitle }]);
    assert.equal(result.summary.numFound, null);
    assert.deepEqual(result.pagination, { mode: 'firstPage', hasNextPage: false });
    const direct = (
      await session
        .post(`${base}/api/named-query/editor/preview`)
        .set(headers)
        .send({ definition: imported, parameters: { search: lifecycleOid } })
        .expect(200)
    ).body.data;
    assert.deepEqual(direct.records, result.records);
    const db = (
      await session.get(`${base}/api/report/namedQuery`).set(headers).query({ queryName: 'coldLegacy' }).expect(200)
    ).body.data;
    assert.equal(db.summary.numFound, 1);
    assert.equal(db.records[0].oid, lifecycleOid);
    assert.equal(db.source, undefined);
    // No read/import should rewrite the saved edits.
    for (const row of await storedRows()) {
      assert.equal(row.description, 'Saved edit survives process restart');
    }
    console.log(`NAMED_QUERY_LIFECYCLE_${phase.toUpperCase()}_PASS`);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    try {
      const failures: unknown[] = [];
      try { await closeSessions(); } catch (error) { failures.push(error); }
      try { await lifecycle.close(); } catch (error) { failures.push(error); }
      if (failures.length) throw new AggregateError(failures, 'Cold portal shutdown failed');
    } catch (error) {
      if (!failed) throw error;
      console.error('Lifecycle shutdown also failed; preserving the original failure:', error);
    }
  }
}

if (require.main === module) main().then(
  () => process.exit(0),
  error => {
    console.error(error);
    process.exit(1);
  }
);
