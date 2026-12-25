'use strict';
// Serialized integration fixtures bind the actual selected production domains.
// No framework or service globals are installed.
require('./helpers/compiledCore.cjs').requireCompiledCore();
const path = require('node:path');
const { session, scopedRoutes } = require('./helpers/portalFixture.cjs');
const { createCache, Contrast, attachments } = require('./helpers/expressPorts.cjs');
const assert = require('node:assert/strict');
const { createPortalHost, persistenceStatus } = require('@researchdatabox/redbox-core/portal');
const chai = require('chai');
Object.assign(global, {
  chai,
  expect: chai.expect,
  should: chai.should(),
  _: require('lodash'),
  DateTime: require('luxon').DateTime,
});
let fixtureConfig;
let log;
// Mocha loads the selected CommonJS suites before the root before hook.
let generationDirectory;
function clearGeneration() {
  if (!generationDirectory) return;
  require('node:fs').rmSync(generationDirectory, { recursive: true, force: true });
  generationDirectory = undefined;
}

function generationLocal(env, local) {
  if (!require.cache[path.join(__dirname, 'express/services/GenerationService.test.ts')]) return local;
  if (local !== undefined) throw new Error('Generation requires the Mocha local configuration slot');
  const fs = require('node:fs');
  const directory = generationDirectory = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'redbox-generation-'));
  const write = (file, data) => fs.writeFileSync(path.join(directory, file), data, { flag: 'wx', mode: 0o600 });
  const source = path.resolve('bootstrap-data/generation');
  for (const file of [
    '10-demo-fake-connection.json', '20-demo-fake-deployment.json', '30-fictional-rdmp-guidance.json',
    '40-research-activity-rdmp-profile.json', '50-research-activity-rdmp-binding.json', 'fictional-rdmp-guidance.md',
  ]) write(file, fs.readFileSync(path.join(source, file)));
  // Preserve both graph entries without loading a network adapter or its credentials.
  const fake = JSON.parse(fs.readFileSync(path.join(directory, '10-demo-fake-connection.json'), 'utf8'));
  const model = JSON.parse(fs.readFileSync(path.join(directory, '20-demo-fake-deployment.json'), 'utf8'));
  assert.equal(fake.adapterId, 'fake');
  assert.equal(fake.authStrategy, 'none');
  assert.ok(!fake.secretRef);
  const key = 'demo-second-fake-generation';
  write('11-second.json', JSON.stringify({ ...fake, key, name: 'Second synthetic connection' }));
  write('21-second.json', JSON.stringify({ ...model, key: 'demo-second-fake-rdmp-v1', connectionKey: key,
    name: 'Second synthetic deployment', modelId: 'redbox-fixture-rdmp-2' }));
  const generation = {
    enabled: true, adapters: ['fake'], outbound: { allowedHosts: [] },
    bootstrap: { enabled: true, directory },
    artifacts: { encryptionKeyRef: 'env:RBPORTAL_GENERATION_INTEGRATION_KEY', diagnosticRetentionDays: 0 },
  };
  // Only the host's private environment copy reaches the model, launch and worker factories.
  delete env.REDBOX_GENERATION_INTEGRATION_KEY;
  env.REDBOX_GENERATION_ENABLED = 'true';
  env.REDBOX_GENERATION_ARTIFACTS_ENCRYPTION_KEY_REF = generation.artifacts.encryptionKeyRef;
  env.RBPORTAL_GENERATION_INTEGRATION_KEY = Buffer.alloc(32, 19).toString('base64');
  write('local.cjs', 'module.exports = ' + JSON.stringify({ generation }) + ';');
  return path.join(directory, 'local.cjs');
}

async function create(recordOperations) {
  log = Object.fromEntries(
    ['info', 'warn', 'error', 'fatal', 'debug', 'trace', 'verbose', 'silly', 'crit', 'log', 'blank', 'silent'].map(
      name => [
        name,
        (...args) => {
          if (['warn', 'error', 'fatal'].includes(name)) console.error(name, ...args);
        },
      ]
    )
  );
  const { REDBOX_APPLICATION_CONFIG, REDBOX_ENVIRONMENT_CONFIG, REDBOX_LOCAL_CONFIG, ...env } = process.env;
  const local = generationLocal(env, REDBOX_LOCAL_CONFIG);
  const portal = await createPortalHost({
    bindings: { recordOperations },
    appPath: process.cwd(),
    environment: 'integrationtest',
    portals: ['rdmp', 'alternate'],
    includeDevDependencies: true,
    env,
    files: {
      application: REDBOX_APPLICATION_CONFIG,
      environment: REDBOX_ENVIRONMENT_CONFIG,
      local,
    },
    log,
    requestLogging: () => fixtureConfig?.log?.requestChronicle,
    localesDirectory: path.resolve('language-defaults'),
  });
  if (generationDirectory) {
    // Check the resolved snapshot before acquiring resources or starting workers.
    const config = portal.config.generation;
    assert.equal(config.enabled, true);
    assert.deepEqual(config.adapters, ['fake']);
    assert.deepEqual(config.outbound.allowedHosts, []);
    assert.equal(config.bootstrap.enabled, true);
    assert.equal(config.bootstrap.directory, generationDirectory);
    assert.equal(config.artifacts.diagnosticRetentionDays, 0);
    assert.equal(config.artifacts.encryptionKeyRef, 'env:RBPORTAL_GENERATION_INTEGRATION_KEY');
  }
  return portal;
}

async function bindPortal(portal, fixture, own) {
  own(() => { fixtureConfig = undefined; });
  const data = portal.data,
    ref = data.reference,
    providers = portal.providers;
  const names = {
    BrandingService: ref.branding.get(),
    BrandingTypefaceService: ref.typeface.get(),
    BrandingThemeCssService: ref.theme,
    AppConfigService: ref.appConfigs.get(),
    RecordTypesService: ref.types.get(),
    WorkflowStepsService: ref.workflows.get(),
    FormsService: ref.forms.get(),
    RecordValidationService: ref.validation.get(),
    RecordSchemaService: ref.schema.get(),
    DomSanitizerService: ref.sanitizer.get(),
    VocabularyService: ref.vocabulary.get(),
    RolesService: ref.roles.get(),
    DashboardConfigService: ref.dashboardConfig.get(),
    DashboardTypesService: ref.dashboards.get(),
    WorkspaceTypesService: ref.workspaceTypes.get(),
    TranslationService: ref.translation.get(),
    I18nEntriesService: ref.entries.get(),
    NamedQueryService: ref.queries.get(),
    RecordGraphqlService: ref.graphql,
    ExportService: portal.backgroundExports,
    ReportsService: ref.reports.get(),
    PathRulesService: ref.pathRules,
    StorageManagerService: data.disks.get(),
    AgendaQueueService: data.queue.get(),
    UsersService: data.users.get(),
    StandardDatastreamService: data.datastream.get(),
    SolrSearchService: data.search.get(),
    RecordsService: data.records.get(),
    WorkspaceService: data.workspaces.get(),
    WorkspaceAsyncService: data.workspaceWorkers.get(),
    RDMPService: data.triggers.get(),
    TriggerService: data.workflowTriggers.get(),
    RvaImportService: data.rva.get(),
    AsynchsService: data.progress.get(),
    HarvestRunService: data.harvest.get(),
    FormVocabularyService: data.lookups.get(),
    MongoStorageService: data.storage(),
    EmailService: providers.email.get(),
    NotificationService: providers.notifications.get(),
    IntegrationAuditService: providers.audits.get(),
    SecurityEventService: providers.security.get(),
    SiemForwardingService: providers.siem.get(),
    DoiService: providers.doi.get(),
    DOIService: providers.doi.get(),
    FigshareVocabularyService: providers.figshareVocabulary.get(),
    FigshareService: providers.figshare.get(),
  };
  // Existing integration cases exercise mutable fixture configuration and legacy
  // helper APIs. Rebind only their test inputs; production configuration stays frozen.
  fixtureConfig = require('lodash').cloneDeep(portal.config);
  const configClones = new WeakMap();
  const pairConfig = (original, fixture) => {
    if (!original || typeof original !== 'object' || !fixture || typeof fixture !== 'object') return;
    if (configClones.has(original)) return;
    configClones.set(original, fixture);
    for (const key of Object.keys(original)) pairConfig(original[key], fixture[key]);
  };
  pairConfig(portal.config, fixtureConfig);
  Object.assign(fixtureConfig, {
    port: portal.host.address().port,
    appPath: process.cwd(),
    rootContext: portal.config.server.rootContext.replace(/^\//, ''),
    appUrl: portal.config.server.publicUrl,
    security: { csrf: true },
    http: { rootContext: portal.config.server.rootContext.replace(/^\//, '') },
  });
  for (const value of new Set(Object.values(names))) {
    for (const field of ['input', 'dependencies']) {
      const ports = value && Reflect.get(value, field);
      if (ports && typeof ports === 'object' && 'config' in ports)
        ports.config = require('lodash').cloneDeepWith(ports.config, value =>
          value && typeof value === 'object' ? configClones.get(value) : undefined
        );
    }
  }
  const coreRoot = path.join(path.dirname(require.resolve('@researchdatabox/redbox-core/package.json')), 'dist');
  const compiled = name => require(path.join(coreRoot, name + '.js'));
  fixtureConfig.validators = require(path.join(coreRoot, 'config/validators.config.js')).validators;
  const application = fixtureConfig;
  application.lognamespace = { ...application.lognamespace };
  application.log = compiled('utilities/applicationLogging').applicationLogging(() => application.lognamespace);
  fixtureConfig.brandingAware = name => names.AppConfigService.getAppConfigurationForBrand(name);
  fixtureConfig.recordContractContributorState = {
    registrations: names.RecordSchemaService.dependencies.getContributorRegistry().registrations(),
  };
  // Existing tests replace these collaborators and primitive bootstrap settings.
  // Accessors keep that explicit test injection on the production domain instances.
  Object.defineProperty(names.DashboardTypesService.input, 'dashboardConfig', {
    get: () => fixture.services.DashboardConfigService,
  });
  for (const [key, read] of Object.entries({
    bootstrapDataPath: () => fixtureConfig.bootstrap.bootstrapDataPath,
    bootstrapFigshareImports: () => fixtureConfig.vocab.bootstrapFigshareImports,
  }))
    Object.defineProperty(names.FigshareVocabularyService.input, key, { get: read });
  const { createFigshareConfiguration } = require(path.join(coreRoot, 'integrations/figshare/config.js'));
  const figshareConfiguration = createFigshareConfiguration({
    configuration: name => names.AppConfigService.getAppConfigurationForBrand(name),
    brandById: id => names.BrandingService.getBrandById(id),
    brandByName: name => names.BrandingService.getBrand(name),
    get development() {
      return fixtureConfig.figshareDev ?? { enabled: false, mode: 'live' };
    },
    environment: 'integrationtest',
    log,
  });
  names.FigshareVocabularyService.input.configuration = figshareConfiguration.resolveFigshareVocabularyConfig;
  names.RecordSchemaService.dependencies.getConfig = () => fixtureConfig.recordSchema;
  portal.owner.config = fixtureConfig;
  const { getCacheEntryRepository } = require(path.join(coreRoot, 'persistence/cache/runtime.js'));
  const { getStorageRepositories } = require(path.join(coreRoot, 'persistence/storage/owned.js'));
  const cacheEntries = () => getCacheEntryRepository(portal.owner);
  const cacheReader = (entries = cacheEntries) => {
    const reader = createCache({ entries, config: fixtureConfig, log });
    own(() => reader.close());
    return reader;
  };
  const cache = cacheReader();
  names.CacheService = cache;
  names.BrandingLogoService = ref.logos.get();
  names.ContrastService = new Contrast();
  const { Services: Templates } = require(path.join(coreRoot, 'pages/Templates.js'));
  names.TemplateService = new Templates.Template(log);
  names.AttachmentMetadataService = attachments(getStorageRepositories(portal.owner).attachments);
  const email = compiled('application/portal/emailTemplates');
  names.EmailTemplateService = email.portalEmailTemplates(portal.owner, fixtureConfig.emailnotification);
  names.EmailTemplateAdminService = {
    ...email.portalEmailEditor(portal.owner, fixtureConfig.emailnotification, () => names.AppConfigService),
    ...email.portalEmailPreview(portal.owner, fixtureConfig, data, providers),
  };
  const { SavedGrids } = compiled('queries/SavedGrids');
  const { savedGridRepository } = compiled('queries/savedGrid');
  names.SavedGridService = new SavedGrids({
    repository: () => savedGridRepository(portal.owner),
    graph: () => names.RecordGraphqlService,
    get types() { return names.RecordTypesService; },
    get workflows() { return names.WorkflowStepsService; },
    get forms() { return names.FormsService; },
  });
  Object.defineProperty(names, 'recordgraphqlservice', {
    enumerable: true,
    get: () => names.RecordGraphqlService,
    set: value => { names.RecordGraphqlService = value; },
  });
  for (const [name, value] of Object.entries(names)) {
    if (value == null) throw new Error('Missing selected Express binding: ' + name);
  }
  const { FormProjection } = require(path.join(coreRoot, 'forms/FormProjection.js'));
  Object.assign(fixture, {
    services: names, owner: portal.owner, config: fixtureConfig, log,
    cacheEntries, cacheReader, accounts: data.accounts.get(), configModels: portal.models,
    editor: ref.editor.get(), fieldDescriptions: ref.fieldDescriptions,
    raid: providers.raid.get(), oni: providers.oni.get(), orcid: providers.orcid.get(),
    emailSchema: email.portalEmailSchema(portal.owner, fixtureConfig.emailnotification, data, providers),
    generation: {
      models: portal.generationModels, profiles: portal.generationProfiles, launch: portal.generationLaunch,
    },
    projection: new FormProjection(log, fixtureConfig.record), server: Reflect.get(portal.host, 'server'),
  });
  assert.ok(fixture.server, 'Express server is required');
  await cache.bootstrap();
  fixture.routes = scopedRoutes(own);
  const address = portal.host.address();
  assert.equal((await fetch(`http://127.0.0.1:${address.port}/readyz`)).status, 200);
  console.log('Existing integration suites bound to selected Express host:', JSON.stringify(address));
}

// Host construction copies the operation table. Keep only the active case in
// this session closure and reject stale declarations before invoking any handler.
function recordsSession() {
  const names = ['commit', 'partial', 'saved', 'transitioned'];
  let active;
  const recordOperations = Object.fromEntries(names.map(key => [
    'fixture.records.' + key,
    (oid, record, options, ...rest) => {
      if (!active || options?.caseId !== active.caseId)
        throw new Error('Inactive record hook case');
      return active.handlers[key](oid, record, options, ...rest);
    },
  ]));
  function registerRecordHooks(handlers) {
    if (active) throw new Error('Record hook case already registered');
    if (Object.keys(handlers).length !== names.length ||
        names.some(key => !Object.hasOwn(handlers, key) || typeof handlers[key] !== 'function'))
      throw new Error('Expected four record hook handlers');
    const caseId = require('node:crypto').randomUUID();
    const registration = { caseId, handlers: { ...handlers } };
    active = registration;
    return {
      caseId,
      release() {
        if (active !== registration) throw new Error('Wrong record hook owner');
        active = undefined;
      },
    };
  }
  return session({
    create: () => create(recordOperations),
    async bind(portal, fixture, own) {
      own(() => {
        if (active) {
          active = undefined;
          throw new Error('Unreleased record hook case');
        }
      });
      await bindPortal(portal, fixture, own);
      fixture.registerRecordHooks = registerRecordHooks;
    },
    persistenceStatus,
  });
}

const integration = recordsSession();
before(async function () {
  this.timeout(300000);
  try {
    await integration.start();
  } catch (failure) {
    try { clearGeneration(); } catch (cleanup) {
      throw new AggregateError([failure, cleanup], 'Generation fixture rollback failed');
    }
    throw failure;
  }
});
after(async function () {
  this.timeout(120000);
  try {
    await integration.close();
  } finally {
    clearGeneration();
  }
});
