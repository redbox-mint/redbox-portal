import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pilotSolrPort, seedPilotIdentities } from '../mongoFixture';
import { MongoClient } from 'mongodb';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { createPortalFastifyApplication, createPortalFastifyHost } from '../../../src/application/portal';
import { getMetaRoute, updateMetaRoute, addDataStreamsRoute } from '../../../src/api-routes/groups/records';
import { prepareSelectedPersistenceIndexes } from '../../../src/persistence/maintenance';
import { selectedAgendaMongoOptions } from '../../../src/queues/indexes';
import { initializeOwnedBrandingPersistence, getBrandingRepository } from '../../../src/persistence/branding/runtime';
import { getIdentityRepositories } from '../../../src/persistence/identity/runtime';
import { initializeOwnedReferencePersistence, getReferenceRepositories } from '../../../src/persistence/reference/runtime';
import { HttpIdentity } from '../../../src/http/express/identity';
import { BrandingModel } from '../../../src/model/storage/BrandingModel';
import type { AuthBrandConfig } from '../../../src/authentication/Accounts';
import type { PoliciesConfig } from '../../../src/config/policies.config';
import type { RecordControllerInput, DatastreamControllerInput, BoundControllerFactory } from '../../../src/http';
import type { ApplicationModule } from '../../../src/application';

type Config = Awaited<ReturnType<typeof createPortalFastifyApplication>>['config'];
export interface ProductionPilotOptions {
  /** FM-022 only. The server-wide failpoint requires exclusive serial use. */
  readonly identityDisconnect?: true;
  readonly policyConfiguration?: PoliciesConfig;
  readonly server?: Partial<Config['server']>;
  readonly session?: Partial<Config['redboxSession']>;
  readonly auth?: Partial<Config['auth']>;
  readonly portals?: readonly string[];
  readonly providerConfiguration?: AuthBrandConfig;
  readonly companion?: Omit<Partial<Config['companion']>, 'server'> & {
    readonly server?: Partial<Config['companion']['server']>;
  };
  readonly raw?: {
    prepare(portal: Awaited<ReturnType<typeof createPortalFastifyApplication>>): Promise<void>;
    beforeActivate(host: Awaited<ReturnType<typeof createPortalFastifyHost>>['host']): Promise<void>;
  };
}
export interface PilotExtension {
  bindPilot(
    record: RecordControllerInput & { institution: { name(): string } },
    input: { catalogue: { publish(actor: string): Promise<string> } }
  ): readonly BoundControllerFactory[];
  createPilotModule(): ApplicationModule;
  bindOrder(): readonly BoundControllerFactory[];
  bindRaw(input: DatastreamControllerInput & { institution: { name(): string } }): readonly BoundControllerFactory[];
  pilotModuleInitialized(): boolean;
}
let counter = 0;
/** Real production bootstrap and lifecycle. Tests seed a disposable database;
 * no application, domain service, provider list or portal is assembled here. */
export async function productionPilotFixture(
  appPath: string,
  extension: PilotExtension,
  options: ProductionPilotOptions = {}
) {
  if (options.session?.dbName !== undefined)
    assert.equal(options.session.dbName, 'fm019_round2_session_config', 'Expected the disposable FM-019 session DB');
  const solrPort = pilotSolrPort();
  const dedicated = options.identityDisconnect === true;
  const endpoint = 'mongodb://127.0.0.1:27031/fm014_sessions';
  if (dedicated) {
    assert(process.env.FM014_TEST_MONGO_URL === endpoint, 'FM-022 requires the dedicated local test-command server');
    assert(process.env.MOCHA_WORKER_ID === undefined && process.env.FM014_SESSION_FULL !== '1',
      'Run FM-022 serially and separately from the full FM-014 matrix');
    assert(options.session === undefined, 'FM-022 owns its isolated session configuration');
  }
  const database = dedicated ? 'fm022_identity_' + randomUUID() : `sr_p4_http_native_${process.pid}_${counter++}`;
  const uri = new URL(dedicated ? endpoint : process.env.HTTP_PILOT_TEST_MONGO_URL!);
  assert.equal(uri.pathname, dedicated ? '/fm014_sessions' : '/sr_p4_http');
  // Replace the provider sentinel before constructing any client or application config.
  uri.pathname = '/' + database;
  const native = new MongoClient(uri.href, dedicated ? { directConnection: true } : {});
  const directory = await mkdtemp(path.join(tmpdir(), 'fm019-production-'));
  let portal: Awaited<ReturnType<typeof createPortalFastifyApplication>> | undefined;
  let nativePlan: Awaited<ReturnType<typeof createPortalFastifyHost>> | undefined;
  let prepared = false;
  async function close(startupFailure = false) {
    try {
      if (nativePlan) await nativePlan.host.stop();
      if (startupFailure) await portal?.application.stop();
      if (prepared) await native.db(database).dropDatabase();
      if (!startupFailure && options.session?.dbName) await native.db(options.session.dbName).dropDatabase();
    } finally {
      try {
        await native.close();
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    }
  }
  try {
    await native.connect();
    if (dedicated) {
      assert.equal(native.db().databaseName, database);
      const admin = native.db().admin();
      const hello = await admin.command({ hello: 1 });
      assert(!hello.setName && hello.msg !== 'isdbgrid', 'Expected the standalone FM-022 Mongo provider');
      const { commands } = await admin.command({ listCommands: 1 });
      assert(commands.configureFailPoint && commands.waitForFailPoint, 'FM-022 requires test commands');
    }
    const version = (await native.db().admin().command({ buildInfo: 1 })).version;
    assert.match(version, /^(9\.(?:[1-9]\d*\.\d+|0\.(?:[4-9]|[1-9]\d+))|[1-9]\d\.)/);
    prepared = true;
    const rootContext = options.server?.rootContext ?? '/portal';
    const providerConfiguration = options.providerConfiguration ?? { active: ['local'] };
    const session = {
      name: 'redbox.v6.sid',
      adapter: 'mongo',
      collection: 'pilotSessions',
      secret: 'fm019-native-root-secret-000000000000000001',
      cookie: { secure: false, httpOnly: true, sameSite: 'lax' },
      ...options.session,
      ...(dedicated ? { mongoOptions: { appName: 'fm022-identity-session' } } : {}),
      mongoUrl: options.session?.mongoUrl || uri.href,
    };
    const file = path.join(directory, 'config.cjs');
    await mkdir(path.join(directory, 'locales'));
    await writeFile(
      file,
      'module.exports=' +
        JSON.stringify({
          server: {
            rootContext,
            hostname: '127.0.0.1',
            port: 0,
            trustProxy: false,
            stopDeadlineMs: 30000,
            publicUrl: 'https://portal.example.invalid',
            ...options.server,
          },
          datastores: { mongodb: { url: uri.href, maxPoolSize: 4 }, redboxStorage: { url: uri.href, maxPoolSize: 4 } },
          redboxSession: session,
          ...(options.companion ? { companion: options.companion } : {}),
          storage: {
            disks: {
              staging: { driver: 'fs', config: { root: path.join(directory, 'staging') } },
              'figshare-staging': { driver: 'fs', config: { root: path.join(directory, 'figshare') } },
              primary: { driver: 'gridfs', config: { url: uri.href, bucketName: 'recordBytes' } },
            },
          },
          auth: {
            roles: [{ name: 'Admin' }, { name: 'Researcher' }, { name: 'Guest' }],
            rules: [{ path: '/:branding/:portal/api(/*)', role: 'Admin', can_update: true }],
            ...options.auth,
          },
          brandingConfigurationDefaults: {
            auth: {
              ...providerConfiguration,
              local: {
                ...providerConfiguration.local,
                default: {
                  adminUser:
                    providerConfiguration.local?.usernameField === 'email' ? 'synthetic@example.invalid' : 'pilot-admin',
                  adminPw: 'pilot-password',
                  email: 'synthetic@example.invalid',
                  token: 'pilot-api-token',
                },
              },
            },
          },
          solr: {
            cores: {
              default: { options: { host: '127.0.0.1', port: solrPort, core: 'redbox' } },
            },
            clientSleepTimeMillis: 0,
          },
          agendaQueue: { options: { processEvery: '0.05 seconds' } },
          bootstrap: { bootstrapDataPath: path.join(directory, 'bootstrap') },
          vocab: { bootstrapRvaImports: false, bootstrapFigshareImports: false },
          recordtype: { dataRecord: { packageType: 'dataRecord', searchable: true } },
          recordSchema: { enabled: true },
        })
    );
    portal = await createPortalFastifyApplication({
      appPath,
      files: { application: file },
      env: {},
      argv: [],
      log: nothingLogger,
      localesDirectory: path.join(directory, 'locales'),
      bindings: {
        module: registration => {
          assert.equal(registration.declaration.name, 'PilotModule');
          return () => extension.createPilotModule();
        },
      },
      http: {
        declarations: [getMetaRoute, updateMetaRoute, ...(options.raw ? [addDataStreamsRoute] : [])],
        progress: !!options.raw,
        pages: undefined,
        actions: undefined,
        policyConfiguration: options.policyConfiguration,
        portals: options.portals,
        bindings: context => [
          ...extension.bindOrder(),
          ...extension
            .bindPilot(
              {
                get records() {
                  return context.data.records.get();
                },
                get storage() {
                  return context.data.storage();
                },
                get recordTypes() {
                  return context.data.reference.types.get();
                },
                get workflows() {
                  return context.data.reference.workflows.get();
                },
                get schemas() {
                  return context.data.reference.schema.get();
                },
                log: nothingLogger,
                rootContext,
                institution: { name: () => 'Installed institution' },
              },
              {
                catalogue: {
                  publish: async actor => {
                    await native.db().collection('institutionPublication').insertOne({ actor, title: 'Published' });
                    return actor;
                  },
                },
              }
            )
            .filter(binding => !options.raw || binding.factory.name !== 'webservice/RecordController'),
          ...(options.raw
            ? extension.bindRaw({
                get records() {
                  return context.data.records.get();
                },
                get storage() {
                  return context.data.storage();
                },
                get recordTypes() {
                  return context.data.reference.types.get();
                },
                get workflows() {
                  return context.data.reference.workflows.get();
                },
                get schemas() {
                  return context.data.reference.schema.get();
                },
                get datastream() {
                  return context.data.datastream.get();
                },
                get multipart() {
                  return portal!.installation.raw!.multipart;
                },
                log: nothingLogger,
                rootContext,
                institution: { name: () => 'Installed institution' },
              })
            : []),
        ],
      },
    });
    const { owner, data } = portal;
    if (dedicated) {
      const { datastores, redboxSession } = portal.config;
      assert(datastores.mongodb.url === uri.href && datastores.redboxStorage.url === uri.href,
        'FM-022 application and storage must share the disposable database');
      assert(redboxSession.mongoUrl === uri.href && redboxSession.dbName === undefined &&
        redboxSession.collection === 'pilotSessions' && redboxSession.mongoOptions?.appName === 'fm022-identity-session',
        'FM-022 session datastore drift');
    }
    await prepareSelectedPersistenceIndexes(owner, 'ensure', {
      storage: portal.preflight,
      agenda: selectedAgendaMongoOptions(portal.config.agendaQueue),
      session: portal.config.redboxSession,
    });
    await initializeOwnedBrandingPersistence(owner);
    await initializeOwnedReferencePersistence(owner);
    const branding = getBrandingRepository(owner),
      refs = getReferenceRepositories(owner);
    const brand = await branding.createBrand({ name: 'default', id: '000000000000000000000011' });
    const otherBrand = await branding.createBrand({ name: 'other', id: '000000000000000000000012' });
    const { role, reader, user } = await seedPilotIdentities(owner, brand);
    await refs.recordTypes.createDefinition({
      name: 'dataRecord',
      branding: brand.id,
      packageType: 'dataRecord',
      searchable: true,
      concurrentModification: { mode: 'strict' },
    });
    const type = await refs.recordTypes.findByName(brand.id, 'dataRecord');
    await refs.workflows.createDefinition({
      name: 'draft',
      recordType: type!.id,
      starting: true,
      hidden: false,
      config: { form: 'dataRecord', authorization: { editRoles: ['Admin'], transitionRoles: ['Admin'] } },
    });
    await refs.forms.createDefinition({
      name: 'dataRecord',
      branding: brand.id,
      configuration: {
        name: 'dataRecord',
        type: 'dataRecord',
        componentDefinitions: [
          {
            name: 'title',
            component: { class: 'SimpleInputComponent', config: { type: 'text' } },
            model: { class: 'SimpleInputModel', config: { defaultValue: 'Default title' } },
          },
        ],
        enabledValidationGroups: ['base'],
        validationGroups: { base: { description: 'base', initialMembership: 'all' } },
        validationOperations: { draft: { label: 'Save draft', enabledValidationGroups: ['base'], roles: ['Admin'] } },
      },
    });
    // The portal binds the access writer during application initialization.
    let identity: HttpIdentity | undefined;
    const resolveIdentity = () => (identity ??= new HttpIdentity(getIdentityRepositories(owner)));
    nativePlan = await createPortalFastifyHost(portal, {
      prepare: options.raw ? () => options.raw!.prepare(portal!) : undefined,
      authentication: () => ({
        identity: resolveIdentity(),
        accounts: data.accounts.get(),
        config: providerConfiguration,
        brand: () => data.reference.branding.get().getBrand('default'),
      }),
      login: {
        credentialFields: [
          providerConfiguration.local?.usernameField ?? 'username',
          providerConfiguration.local?.passwordField ?? 'password',
        ],
        validContext: (b, p) =>
          b === (options.auth?.defaultBrand ?? 'default') && p === (options.auth?.defaultPortal ?? 'rdmp'),
        brandId: name => (name === 'other' ? otherBrand.id : brand.id),
        postLoginPath: () =>
          rootContext +
          '/' +
          (options.auth?.defaultBrand ?? 'default') +
          '/' +
          (options.auth?.defaultPortal ?? 'rdmp') +
          '/home',
        audit: async (action, actor) => {
          await data.users.get().addUserAuditEvent({ ...actor }, action, { brandId: brand.id });
        },
        loginFailure: async () => {},
      },
      policies: {
        branding,
        pathRules: data.reference.pathRules,
        defaultUnauthenticatedRole: () => undefined,
        emitRequestFailure: async () => {},
      },
    });
    assert.strictEqual(nativePlan.resolved, portal.installation);
    await nativePlan.host.initialize();
    await options.raw?.beforeActivate(nativePlan.host);
    await nativePlan.host.activate();
    await data.storage().create(
      Object.assign(new BrandingModel(), brand),
      {
        redboxOid: 'fm019-record',
        revision: 1,
        metadata: { title: 'Original', retained: true },
        metaMetadata: { brandId: brand.id, type: 'dataRecord', form: 'dataRecord' },
        authorization: { edit: ['pilot-admin'], view: ['pilot-admin'], editRoles: [], viewRoles: [] },
      },
      'dataRecord'
    );
    const address = nativePlan.host.address()!;
    return {
      portal,
      nativePlan,
      host: nativePlan.host,
      application: portal.application,
      owner,
      native,
      brand,
      otherBrand,
      role,
      reader,
      user,
      branding,
      identities: getIdentityRepositories(owner),
      identity: resolveIdentity(),
      recordTypes: refs.recordTypes,
      writer: data.records.get(),
      storage: data.storage(),
      users: data.users.get(),
      search: data.search.get(),
      disks: data.disks.get(),
      datastream: data.datastream.get(),
      accounts: data.accounts.get(),
      domains: {
        forms: data.reference.forms.get(),
        validation: data.reference.validation.get(),
        workflows: data.reference.workflows.get(),
        schemas: data.reference.schema.get(),
        config: portal.config.recordSchema,
      },
      directory,
      url: 'http://127.0.0.1:' + address.port + rootContext,
      close: () => close(),
    };
  } catch (error) {
    try {
      await close(true);
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Production pilot startup and cleanup failed');
    }
    throw error;
  }
}
