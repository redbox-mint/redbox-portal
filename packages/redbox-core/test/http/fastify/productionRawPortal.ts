import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pilotSolrPort, seedPilotIdentities } from '../mongoFixture';
import { MongoClient } from 'mongodb';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import {
  createPortalFastifyApplication,
  createPortalFastifyHost,
  createPortalHost,
  type PortalApplicationOptions,
} from '../../../src/application/portal';
import { addDataStreamsRoute, getMetaRoute, updateMetaRoute } from '../../../src/api-routes/groups/records';
import { prepareSelectedPersistenceIndexes } from '../../../src/persistence/maintenance';
import { selectedAgendaMongoOptions } from '../../../src/queues/indexes';
import { initializeOwnedBrandingPersistence, getBrandingRepository } from '../../../src/persistence/branding/runtime';
import { getIdentityRepositories } from '../../../src/persistence/identity/runtime';
import { initializeOwnedReferencePersistence, getReferenceRepositories } from '../../../src/persistence/reference/runtime';
import { HttpIdentity } from '../../../src/http/express/identity';
import { BrandingModel } from '../../../src/model/storage/BrandingModel';
import type { AuthBrandConfig } from '../../../src/authentication/Accounts';
import type { ApiRouteSource } from '../../../src/http/fastify/routes';

export interface RawPortalOptions {
  readonly port?: number;
  readonly companion?: Partial<import('../../../src/config/companionDefaults').CompanionConfig>;
  readonly policyConfiguration?: import('../../../src/config/policies.config').PoliciesConfig;
  readonly declarations?: readonly ApiRouteSource[];
  readonly progress?: boolean;
  beforeActivate?(host: Awaited<ReturnType<typeof createPortalFastifyHost>>['host']): Promise<void>;
  prepare(portal: Awaited<ReturnType<typeof createPortalFastifyApplication>>): Promise<void>;
}
let counter = 0;
/** Real production bootstrap and lifecycle. Tests seed a disposable database;
 * no application, domain service, provider list or portal is assembled here. */
export async function productionRawPortal(nativeHost: boolean, appPath: string, options: RawPortalOptions) {
  const solrPort = pilotSolrPort();
  const directory = await mkdtemp(path.join(tmpdir(), 'fm020-production-'));
  const database = `sr_p4_http_raw_${process.pid}_${counter++}`;
  const uri = new URL(process.env.HTTP_PILOT_TEST_MONGO_URL!);
  assert(uri.protocol === 'mongodb:' && uri.hostname === '127.0.0.1' && Number(uri.port) >= 1000 && Number(uri.port) <= 65535 &&
    uri.pathname === '/sr_p4_http' && !uri.search && !uri.username && !uri.password && !uri.hash,
    'Expected the isolated HTTP Mongo provider');
  uri.pathname = '/' + database;
  const native = await new MongoClient(uri.href).connect();
  const version = (await native.db().admin().command({ buildInfo: 1 })).version;
  assert.match(version, /^(9\.(?:[1-9]\d*\.\d+|0\.(?:[4-9]|[1-9]\d+))|[1-9]\d\.)/);
  const rootContext = '/portal';
  const providerConfiguration: AuthBrandConfig = { active: ['local'] };
  const session = {
    name: 'redbox.v6.sid',
    adapter: 'mongo',
    collection: 'pilotSessions',
    secret: 'fm020-native-root-secret-000000000000000001',
    cookie: { secure: false, httpOnly: true, sameSite: 'lax' },
    mongoUrl: uri.href,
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
          port: options.port ?? 0,
          trustProxy: false,
          stopDeadlineMs: 30000,
          publicUrl: 'https://portal.example.invalid',
        },
        datastores: { mongodb: { url: uri.href, maxPoolSize: 4 }, redboxStorage: { url: uri.href, maxPoolSize: 4 } },
        redboxSession: session,
        companion: { enabled: false, ...options.companion },
        storage: {
          disks: {
            staging: { driver: 'fs', config: { root: path.join(directory, 'staging') } },
            'figshare-staging': { driver: 'fs', config: { root: path.join(directory, 'figshare') } },
            primary: { driver: 'gridfs', config: { url: uri.href, bucketName: 'recordBytes' } },
          },
        },
        auth: {
          roles: [{ name: 'Admin' }, { name: 'Researcher' }, { name: 'Guest' }],
          rules: [
            { path: '/:branding/:portal/api(/*)', role: 'Admin', can_update: true },
            { path: '/:branding/:portal/asynch(/*)', role: 'Admin', can_update: true },
            { path: '/imports(/*)', role: 'Admin', can_update: true },
          ],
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
  let portal:
    | Awaited<ReturnType<typeof createPortalFastifyApplication>>
    | Awaited<ReturnType<typeof createPortalHost>>
    | undefined;
  let nativePlan: Awaited<ReturnType<typeof createPortalFastifyHost>> | undefined;
  try {
    const bindings: NonNullable<PortalApplicationOptions['bindings']> = {
      handler: registration => () => registration.declaration.create(undefined as never),
    };
    const common = {
      bindings,
      appPath,
      files: { application: file },
      env: {},
      argv: [],
      log: nothingLogger,
      localesDirectory: path.join(directory, 'locales'),
    };
    portal = nativeHost
      ? await createPortalFastifyApplication({
          ...common,
          http: {
            declarations: options.declarations ?? [getMetaRoute, updateMetaRoute, addDataStreamsRoute],
            progress: options.progress ?? true,
            policyConfiguration: options.policyConfiguration ?? {
              '*': ['nocache', 'brandingandportal', 'iswebserviceauthenticated', 'brandactor', 'checkauth'],
            },
            bindings: context => require(path.join(appPath, 'node_modules/fm020-storage')).bindings(context),
          },
        })
      : await createPortalHost({
          ...common,
          policyConfiguration: options.policyConfiguration ?? {
            '*': ['nocache', 'brandingandportal', 'iswebserviceauthenticated', 'brandactor', 'checkauth'],
          },
        });
    const { owner, data } = portal;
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
      concurrentModification: { mode: 'observe' },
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
    if ('installation' in portal) {
      const selected = portal;
      nativePlan = await createPortalFastifyHost(selected, {
        prepare: () => options.prepare(selected),
        authentication: () => ({
          identity: resolveIdentity(),
          accounts: data.accounts.get(),
          config: providerConfiguration,
          brand: () => Object.assign(new BrandingModel(), brand),
        }),
        login: {
          credentialFields: [
            providerConfiguration.local?.usernameField ?? 'username',
            providerConfiguration.local?.passwordField ?? 'password',
          ],
          validContext: (b, p) => b === 'default' && p === 'rdmp',
          brandId: name => (name === 'other' ? otherBrand.id : brand.id),
          postLoginPath: () => rootContext + '/' + 'default' + '/' + 'rdmp' + '/home',
          audit: async () => {},
          loginFailure: async () => {},
        },
        policies: {
          branding,
          pathRules: data.reference.pathRules,
          defaultUnauthenticatedRole: () => undefined,
          emitRequestFailure: async () => {},
        },
      });
    }
    const host = nativePlan?.host ?? ('host' in portal ? portal.host : undefined)!;
    if ('installation' in portal) assert.strictEqual(nativePlan!.resolved, portal.installation);
    await host.initialize();
    if (nativePlan) await options.beforeActivate?.(nativePlan.host);
    await host.activate();
    await data.storage().create(
      Object.assign(new BrandingModel(), brand),
      {
        redboxOid: 'fm020-record',
        revision: 1,
        metadata: { title: 'Original', retained: true },
        metaMetadata: { brandId: brand.id, type: 'dataRecord', form: 'dataRecord' },
        authorization: { edit: ['pilot-admin'], view: ['pilot-admin'], editRoles: [], viewRoles: [] },
      },
      'dataRecord'
    );
    const address = host.address()!;
    return {
      portal,
      nativePlan,
      host,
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
      close: async () => {
        await host.stop();
        await native.db().dropDatabase();
        await native.close();
        await rm(directory, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await nativePlan?.host.stop();
    if (portal && 'host' in portal) await portal.host.stop();
    await portal?.application.stop();
    await native.db().dropDatabase();
    await native.close();
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}
