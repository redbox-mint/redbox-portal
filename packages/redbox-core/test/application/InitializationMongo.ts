import assert from 'node:assert/strict';
import {
  bindExtensionFactory,
  bindExtensionWork,
  composeExtensionApplication,
  resolveExtensions,
} from '../../src/extensions';
import { MongoClient, ObjectId } from 'mongodb';
import { ApplicationRuntime, runApplicationMigrations } from '../../src/application';
import { initializeOwnedMigrationPersistence } from '../../src/persistence/migration/runtime';
import { initializeOwnedPersistence, persistenceStatus } from '../../src/persistence/runtime';
import { ensureMigrationPersistenceIndex } from '../../src/persistence/migration/preflight';
import { getMigrationLedgerRepository } from '../../src/persistence/migration/runtime';
import { ensureReferencePersistenceIndexes } from '../../src/persistence/reference/preflight';
import { initializeOwnedReferencePersistence, getReferenceRepositories } from '../../src/persistence/reference/runtime';

const quiet = { warn() {} };
const signalNames: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGUSR2'];
const signalListeners = signalNames.map(name => process.listeners(name));
describe('ordered startup with the real migration ledger', function () {
  this.timeout(30000);
  let native: MongoClient;
  let base: URL;
  const databases: string[] = [];
  const apps: ApplicationRuntime[] = [];
  before(async () => {
    assert.equal(Reflect.get(globalThis, 'sails'), undefined, 'Use the standalone Mongo command, without test/setup');
    assert(process.env.LIFECYCLE_TEST_MONGO_URL, 'LIFECYCLE_TEST_MONGO_URL is required; no skip');
    base = new URL(process.env.LIFECYCLE_TEST_MONGO_URL);
    assert.equal(base.pathname, '/sr_p3_lifecycle');
    native = await new MongoClient(base.href).connect();
    assert(Number.parseInt((await native.db().command({ buildInfo: 1 })).version, 10) >= 8);
  });
  afterEach(async () => {
    for (const app of apps.splice(0)) await app.stop();
  });
  after(async () => {
    if (native) {
      for (const name of databases) await native.db(name).dropDatabase();
      await native.close();
    }
  });
  async function owner() {
    const name = 'sr_p3_lifecycle_' + process.pid + '_' + databases.length;
    databases.push(name);
    const url = new URL(base);
    url.pathname = '/' + name;
    const owner = { config: { datastores: { mongodb: { url: url.href } } }, log: quiet };
    initializeOwnedPersistence(owner);
    await ensureMigrationPersistenceIndex(owner);
    await ensureReferencePersistenceIndexes(owner);
    return owner;
  }
  function assertReleased(selectedOwner: Awaited<ReturnType<typeof owner>>) {
    const status = persistenceStatus(selectedOwner);
    assert.equal(status.pools, 0);
    assert.equal(status.prismaClients, 0);
    assert.deepEqual(status.resources, []);
  }
  function extensionGraph(selectedOwner: Awaited<ReturnType<typeof owner>>, failMigration: boolean, events: string[]) {
    const brand = new ObjectId().toHexString();
    const write = async (name: string) => {
      await getReferenceRepositories(selectedOwner).recordTypes.createDefinition({
        branding: brand,
        name,
        packageType: 'dataset',
      });
      events.push(name);
    };
    const resolved = resolveExtensions(
      [
        {
          name: 'core',
          root: '.',
          declaration: {
            apiVersion: 1,
            modules: [
              {
                name: 'reference',
                create: () => ({
                  initialize: () => initializeOwnedReferencePersistence(selectedOwner),
                  close: async () => {},
                }),
              },
            ],
            bootstrap: [{ name: 'recordtypes', requires: ['reference'], run: async () => write('core') }],
          },
        },
        {
          name: 'high',
          root: '.',
          declaration: {
            apiVersion: 1,
            migrations: [
              {
                name: '002-second',
                requires: ['reference'],
                run: async () => {
                  await write('partial');
                  if (failMigration) throw Error('migration body failed');
                },
              },
            ],
            bootstrap: [{ name: 'high-bootstrap', requires: ['reference'], run: async () => write('high') }],
          },
        },
        {
          name: 'low',
          root: '.',
          declaration: {
            apiVersion: 1,
            migrations: [{ name: '001-first', requires: ['reference'], run: async () => write('first') }],
            bootstrap: [{ name: 'low-bootstrap', requires: ['reference'], run: async () => write('low') }],
          },
        },
      ],
      ['high']
    );
    const { application } = composeExtensionApplication(
      selectedOwner,
      resolved,
      {
        module: registration => bindExtensionFactory(registration.declaration, undefined),
        work: registration => bindExtensionWork(registration.declaration, undefined),
      },
      {
        appVersion: 'p3-test',
        postBootstrap: [{ name: 'dashboard-schema', requires: ['reference'], run: async () => write('post') }],
      }
    );
    apps.push(application);
    return { application, brand };
  }
  it('composed extensions persist migrations lexically before core/ordered hooks/post-bootstrap and skips completed bodies on a fresh owner', async () => {
    const selectedOwner = await owner();
    const events: string[] = [];
    const { application } = extensionGraph(selectedOwner, false, events);
    const init = application.initialize();
    assert.equal(application.initialize(), init);
    await init;
    assert.deepEqual(events, ['first', 'partial', 'core', 'low', 'high', 'post']);
    assert.deepEqual(await getMigrationLedgerRepository(selectedOwner).executedNames(), ['001-first', '002-second']);
    assert.equal(application.status().ready, false);
    await application.stop();
    assertReleased(selectedOwner);
    const database = native.db(new URL(selectedOwner.config.datastores.mongodb.url).pathname.slice(1));
    assert.deepEqual(
      await database
        .collection('migration')
        .find({}, { projection: { _id: 0, name: 1, source: 1, appVersion: 1 } })
        .sort({ name: 1 })
        .toArray(),
      [
        { name: '001-first', source: 'low', appVersion: 'p3-test' },
        { name: '002-second', source: 'high', appVersion: 'p3-test' },
      ]
    );
    const fresh = { config: selectedOwner.config, log: quiet };
    const restarted: string[] = [];
    const next = extensionGraph(fresh, false, restarted);
    await next.application.initialize();
    assert.deepEqual(restarted, ['core', 'low', 'high', 'post']);
    await next.application.stop();
    assertReleased(fresh);
  });
  it('composed extensions keep partial body writes without recording failure as success, closes clients and blocks all bootstrap/activation', async () => {
    const selectedOwner = await owner();
    const events: string[] = [];
    const { application, brand } = extensionGraph(selectedOwner, true, events);
    await assert.rejects(application.initialize(), /002-second/);
    assert.deepEqual(events, ['first', 'partial']);
    assert.equal(application.status().failure?.stage, 'migrations');
    assert.equal(application.status().ready, false);
    await assert.rejects(application.activate());
    assertReleased(selectedOwner);
    const database = native.db(new URL(selectedOwner.config.datastores.mongodb.url).pathname.slice(1));
    assert.equal(await database.collection('recordtype').countDocuments({ branding: new ObjectId(brand) }), 2);
    assert.deepEqual(
      (await database.collection('migration').find().toArray()).map(row => row.name),
      ['001-first']
    );
    const fresh = { config: selectedOwner.config, log: quiet };
    const retried: string[] = [];
    const retry = extensionGraph(fresh, false, retried);
    await retry.application.initialize();
    assert.deepEqual(retried, ['partial', 'core', 'low', 'high', 'post']);
    await retry.application.stop();
    assertReleased(fresh);
  });
  function graph(selectedOwner: Awaited<ReturnType<typeof owner>>, failMigration: boolean, events: string[]) {
    const brand = new ObjectId().toHexString();
    const write = async (name: string) => {
      await getReferenceRepositories(selectedOwner).recordTypes.createDefinition({
        branding: brand,
        name,
        packageType: 'dataset',
      });
      events.push(name);
    };
    const step = (name: string) => ({name, requires: ['reference'], run: () => write(name)});
    const application = new ApplicationRuntime(selectedOwner, [{
      name: 'reference',
      create: () => ({
        initialize: () => initializeOwnedReferencePersistence(selectedOwner),
        close: async () => {},
      }),
    }], {
      migrations: async () => {
        await initializeOwnedMigrationPersistence(selectedOwner);
        await runApplicationMigrations([
          { name: '002-second', up: async () => {
            await write('partial');
            if (failMigration) throw Error('migration body failed');
          }},
          { name: '001-first', up: () => write('first') },
        ], { ledger: getMigrationLedgerRepository(selectedOwner), context: {}, appVersion: 'p3-test', log: console });
      },
      coreBootstrap: [step('core')],
      extensionBootstrap: [step('low'), step('high')],
      postBootstrap: [step('post')],
    });
    apps.push(application);
    return { application, brand };
  }
  it('persists migrations lexically before core/ordered hooks/post-bootstrap and skips completed bodies on a fresh owner', async () => {
    const selectedOwner = await owner();
    const events: string[] = [];
    const { application } = graph(selectedOwner, false, events);
    const init = application.initialize();
    assert.equal(application.initialize(), init);
    await init;
    assert.deepEqual(events, ['first', 'partial', 'core', 'low', 'high', 'post']);
    assert.deepEqual(await getMigrationLedgerRepository(selectedOwner).executedNames(), ['001-first', '002-second']);
    assert.equal(application.status().ready, false);
    await application.stop();
    assert.equal(persistenceStatus(selectedOwner).pools, 0);
    const fresh = { config: selectedOwner.config, log: quiet };
    const restarted: string[] = [];
    const next = graph(fresh, false, restarted);
    await next.application.initialize();
    assert.deepEqual(restarted, ['core', 'low', 'high', 'post']);
  });
  it('keeps partial body writes without recording failure as success, closes clients and blocks all bootstrap/activation', async () => {
    const selectedOwner = await owner();
    const events: string[] = [];
    const { application, brand } = graph(selectedOwner, true, events);
    await assert.rejects(application.initialize(), /002-second/);
    assert.deepEqual(events, ['first', 'partial']);
    assert.equal(application.status().failure?.stage, 'migrations');
    assert.equal(application.status().ready, false);
    await assert.rejects(application.activate());
    assert.equal(persistenceStatus(selectedOwner).pools, 0);
    const database = native.db(new URL(selectedOwner.config.datastores.mongodb.url).pathname.slice(1));
    assert.equal(await database.collection('recordtype').countDocuments({ branding: new ObjectId(brand) }), 2);
    assert.deepEqual(
      (await database.collection('migration').find().toArray()).map(row => row.name),
      ['001-first']
    );
  });
  it('rejects invalid migration sets without writing body data or ledger rows', async () => {
    const selectedOwner = await owner();
    const app = new ApplicationRuntime(selectedOwner);
    apps.push(app);
    await app.initialize();
    await initializeOwnedMigrationPersistence(selectedOwner);
    const ledger = getMigrationLedgerRepository(selectedOwner);
    const database = native.db(new URL(selectedOwner.config.datastores.mongodb.url).pathname.slice(1));
    const writes = database.collection('migration_body_probe');
    for (const names of [['alpha', 'beta', 'beta'], ['alpha', '']]) {
      const migrations = names.map((name, index) => ({
        name,
        source: 'file-' + index,
        up: async () => {
          await writes.insertOne({ name, index });
        },
      }));
      await assert.rejects(
        runApplicationMigrations(migrations, { ledger, context: {}, log: console }),
        /Duplicate migration name|nonempty string name/
      );
      assert.equal(await writes.countDocuments(), 0);
      assert.equal(await database.collection('migration').countDocuments(), 0);
    }
  });

  it('keeps the orchestration graph free of Sails, compatibility modules or process handlers', async () => {
    assert.equal(Reflect.get(globalThis, 'sails'), undefined);
    assert.deepEqual(
      signalNames.map(name => process.listeners(name)),
      signalListeners
    );
    assert(!Object.keys(require.cache).some(file => /\/node_modules\/sails\/|\/compat\//.test(file)));
  });
});
