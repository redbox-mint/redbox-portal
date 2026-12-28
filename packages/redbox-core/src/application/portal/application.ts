import { own } from '../../configuration/resolution';
import { mcpProvider, parseMcpEnabled, selectMcp } from './mcpOwner';
import { apiVersion } from '../../http/express/responses';
import * as renditions from '../../record-rendition-job';
import { initializeOwnedRenditionJobPersistence } from '../../persistence/rendition-job/runtime';
import { requestContext } from '../../http/express/policies';
import { BrandingModel } from '../../model/storage/BrandingModel';
import { initializeOwnedGenerationProvenancePersistence } from '../../persistence/generation-provenance/runtime';
import { portalGenerationLaunch } from './generationLaunch';
import { portalGenerationBootstrap } from './generationBootstrap';
import { portalGenerationProfiles } from './generationProfiles';
import { portalGenerationModels } from './generationModels';
import { portalGenerationWorker } from './generationWorker';
import { initializeOwnedGenerationProfilePersistence } from '../../persistence/generation-profile/runtime';
import { initializeOwnedGenerationModelPersistence } from '../../persistence/generation-model/runtime';
import { initializeOwnedKnowledgePersistence } from '../../persistence/knowledge/runtime';
import { portalGenerationExpiry } from './generationExpiry';
import { initializeOwnedGenerationRunPersistence } from '../../persistence/generation-run/runtime';
import { portalExports } from './exports';
import { initializeOwnedExportJobPersistence } from '../../persistence/export-job/runtime';
import { portalMaintenanceJobs } from './maintenanceJobs';
import { initializeOwnedSavedGridPersistence } from '../../persistence/saved-grid/runtime';
import { initializeOwnedEmailPersistence } from '../../persistence/email/runtime';
import { initializeOwnedBrandingPersistence } from '../../persistence/branding/runtime';
import { initializeOwnedVocabularyPersistence } from '../../persistence/vocabulary/runtime';
import { initializeOwnedIdentityPersistence } from '../../persistence/identity/runtime';
import { initializeOwnedFigsharePersistence } from '../../persistence/figshare/runtime';
import { initializeOwnedSiemPersistence } from '../../persistence/siem/runtime';
import { initializeOwnedHarvestPersistence } from '../../persistence/harvest/runtime';
import { initializeOwnedProgressPersistence } from '../../persistence/progress/runtime';
import { initializeOwnedConfigurationPersistence } from '../../persistence/configuration/runtime';
import { initializeOwnedReferencePersistence } from '../../persistence/reference/runtime';
import { initializeOwnedMigrationPersistence } from '../../persistence/migration/runtime';
import { integrationModule } from '../../extensions/integrationModule';
import path from 'node:path';
import { retainHttpRequestFollowup } from '../../middleware/requestLifetime';
import { httpAction } from '../../http/express/middleware';
import { portalOwnedHttpRoutes } from '../../http/express/ownedRoutes';
import type { Observable } from 'rxjs';
import type { ILogger } from '@researchdatabox/sails-ng-common';
import { ApplicationRuntime, type ApplicationModule, type ApplicationWork } from '../Application';
import { runApplicationMigrations } from '../migrations';
import { loadPortalConfiguration } from '../../configuration/portal';
import { ConfigModelRegistry, type ConfigModelInfo } from '../../configuration/ConfigModelRegistry';
import type { PersistenceOwner } from '../../persistence/owner';
import * as persistence from '../../persistence/runtime';
import { initializeOwnedCachePersistence } from '../../persistence/cache/runtime';
import { initializeOwnedStoragePersistence } from '../../persistence/storage/owned';
import { prepareSelectedPersistenceIndexes, type StorageIndexPreparation } from '../../persistence/maintenance';
import {
  loadInstalledExtensionProviders,
  resolveExtensions,
  type ResolvedExtensions,
  type ExtensionFactory,
  type ExtensionWork,
  type ResolvedRegistration,
  type ExtensionBindings,
} from '../../extensions';
import type { RequestHandler, Router } from 'express';
import type { Server } from 'node:http';
import type { AgendaJobHandler } from '../../queues/AgendaQueue';
import { ScheduledWork } from '../../queues/ScheduledWork';
import { selectedAgendaMongoOptions } from '../../queues/indexes';
import {
  convertQueuedRecordHookData,
  migrateQueuedRecordHooks,
  QUEUED_PAYLOAD_OPERATIONS_MIGRATION_NAME,
} from '../../queues/migrateRecordHooks';
import type { RecordModel } from '../../model/storage/RecordModel';
import { portalDataPlan } from './data';
import { selectReportingDemo, runReportingDemo } from './reportingDemo';
import { portalProviderPlan } from './providers';
import { portalRecordOperations } from './recordOperations';
import { FormConfigExports as coreForms } from '../../form-config';

import { loadInstalledExtensionProvidersV2 } from '../../extensions/v2';
import { resolvePortalInstallation, type PortalFastifySelection, type ResolvedPortalInstallation } from './installation';
import type { ProductionExtensionLoadingOptions } from './compositionInputs';

export interface PortalApplicationContext {
  readonly models: ConfigModelRegistry;
  readonly owner: PersistenceOwner;
  readonly config: Readonly<import('../../configuration/portal').PortalConfiguration>;
  readonly data: ReturnType<typeof portalDataPlan>;
  readonly providers: ReturnType<typeof portalProviderPlan>;
  readonly log: ILogger;
}
type InstalledContributions = {
  readonly providers: readonly {
    readonly name: string;
    readonly declaration: Pick<
      import('../../extensions').RedboxExtension,
      'forms' | 'configModels' | 'contributors' | 'config' | 'workflows' | 'jobs'
    >;
  }[];
  readonly entrypoints: ReadonlyMap<string, Record<string, unknown>>;
};

/** The optional PDF extension receives concrete selected ports, never an application locator. */
export interface PortalPdfInput {
  readonly config: { readonly appUrl: string; readonly loginPath: string };
  readonly log: ILogger;
  readonly datastreams: Pick<ReturnType<ReturnType<typeof portalDataPlan>['datastream']['get']>, 'addDatastream' | 'listDatastreams' | 'removeDatastream'>;
  readonly records: Pick<ReturnType<ReturnType<typeof portalDataPlan>['records']['get']>, 'getMeta' | 'getAttachments' | 'hasViewAccess'>;
  readonly renditions: ReturnType<typeof ownedRenditions>;
  readonly executablePath?: string;
  wake(): Promise<void>;
  readonly apiVersion: typeof apiVersion;
  context(req: Parameters<RequestHandler>[0]): ReturnType<typeof pdfContext>;
  readonly audit: Pick<
    ReturnType<ReturnType<typeof portalProviderPlan>['audits']['get']>,
    'startAudit' | 'completeAudit' | 'failAudit'
  >;
  runAcceptedWork<T>(operation: () => Promise<T>): Promise<T>;
  brandById(id: string): import('../../model/storage/BrandingModel').BrandingModel | undefined;
  optionsForBrand(name: string): Readonly<Record<string, unknown>>;
  stagingDisk(): ReturnType<ReturnType<ReturnType<typeof portalDataPlan>['disks']['get']>['stagingDisk']>;
}
function ownedRenditions(owner: PersistenceOwner) {
  type Key = renditions.RecordRenditionJobKey;
  return {
    register: (key: Key, options: Record<string, unknown>) => renditions.registerRecordRenditionJob(key, options, owner),
    get: (key: Key) => renditions.getRecordRenditionJob(key, owner),
    previous: (key: Key) => renditions.listPreviousRecordRenditions(key, owner),
    claim: (worker: string) => renditions.claimRecordRenditionJob(worker, owner),
  };
}
function pdfContext(req: Parameters<RequestHandler>[0]) {
  const { actor, brand } = requestContext(req);
  if (!actor) return undefined;
  const roles = actor.roles.map(role => ({ id: role.id, name: role.name, branding: { id: role.brandId } }));
  return { brand: Object.assign(new BrandingModel(), brand), user: { ...actor, roles }, roles };
}
export function selectedPdfOwner(resolved: Pick<ResolvedExtensions, 'modules' | 'handlers' | 'routes' | 'providers'>) {
  const owner = resolved.modules.find(item => item.declaration.name === 'pdf');
  const handler = resolved.handlers.find(item => item.declaration.name === 'pdfStatus');
  const route = resolved.routes.find(item => item.declaration.name === 'pdfStatus');
  const contributors = resolved.providers.filter(item =>
    Object.hasOwn(item.declaration.jobs ?? {}, 'PDFService-ProcessSavedRenditions') ||
    Object.hasOwn(item.declaration.jobs ?? {}, 'PDFService-CreatePDF'));
  if (!owner && !handler && !route && !contributors.length) return undefined;
  if (!owner || handler?.provider !== owner.provider || route?.provider !== owner.provider ||
      route.declaration.handler !== 'pdfStatus' || route.declaration.method !== 'get' ||
      route.declaration.path !== '/:branding/:portal/record/pdfStatus/:oid' ||
      route.declaration.access === 'public' ||
      route.declaration.access.join(',') !== 'nocache,brandingandportal,iswebserviceauthenticated,checkauth' ||
      contributors.length !== 1 || contributors[0]?.name !== owner.provider ||
      !Object.hasOwn(contributors[0].declaration.jobs ?? {}, 'PDFService-ProcessSavedRenditions') ||
      !Object.hasOwn(contributors[0].declaration.jobs ?? {}, 'PDFService-CreatePDF'))
    throw new Error('PDF status and saved dispatcher require one selected PDF owner.');
  return owner;
}

export function bindPdfWorker(
  jobs: Record<string, AgendaJobHandler>,
  definitions: Readonly<Record<string, { fnName: string }>>,
  selected: () => Pick<PortalPdfModule, 'processSavedVersionPdf'> | undefined
): void {
  const operation = 'pdfservice.processSavedVersionPdf';
  if (Object.hasOwn(jobs, operation)) throw new Error('Duplicate PDF worker binding.');
  if (definitions['PDFService-ProcessSavedRenditions']?.fnName !== operation)
    throw new Error('Missing saved PDF dispatcher.');
  jobs[operation] = async () => {
    const provider = selected();
    if (!provider) throw new Error('The selected PDF extension is unavailable.');
    await provider.processSavedVersionPdf();
  };
}

export interface PortalPdfModule extends ApplicationModule {
  processSavedVersionPdf(): Promise<void>;
  queueSavedVersionPdf(oid: string, record: RecordModel, options: Record<string, unknown>, user: unknown, revision?: number): Promise<unknown>;
  createPDF(oid: string, record: RecordModel, options: Record<string, unknown>, user: unknown): Observable<unknown>;
}

export interface PortalApplicationOptions {
  readonly appPath: string;
  readonly log: ILogger;
  readonly environment?: string;
  readonly files?: { readonly application?: string; readonly environment?: string; readonly local?: string };
  readonly env?: Readonly<NodeJS.ProcessEnv>;
  readonly argv?: readonly string[];
  readonly includeDevDependencies?: boolean;
  readonly localesDirectory?: string;
  /** Trusted deployment bindings for extension-specific contracts. Binding must stay offline. */
  readonly bindings?: {
    module?(registration: ResolvedRegistration<ExtensionFactory>, owner: PersistenceOwner): () => ApplicationModule;
    work?(registration: ResolvedRegistration<ExtensionWork>, owner: PersistenceOwner): () => Promise<void>;
    readonly recordOperations?: Readonly<Record<string, unknown>>;
    readonly accountOperations?: Readonly<Record<string, (...args: unknown[]) => unknown>>;
    readonly workspaceOperations?: Readonly<Record<string, (args: unknown) => Observable<unknown>>>;
    readonly emailOperations?: Readonly<Record<string, (...args: unknown[]) => unknown>>;
    readonly jobs?: Readonly<Record<string, AgendaJobHandler>>;
    readonly schedules?: Readonly<Record<string, () => Promise<void>>>;
    readonly contributors?: Readonly<Record<string, import('../../record-contract').RecordContractContributor>>;
    readonly handler?: ExtensionBindings['handler'];
    readonly integration?: ExtensionBindings['integration'];
    readonly vocabularyLookups?: Readonly<
      Record<string, ReturnType<Parameters<typeof portalDataPlan>[3]['resolveVocabularyLookup']>>
    >;
  };
  /** Additional owned host modules and startup checks are composed before acquisition. */
  readonly hostModules?: readonly { readonly name: string; create(): ApplicationModule }[];
  readonly postBootstrap?: readonly ApplicationWork[];
}

/** Offline discovery/configuration/selection followed by one explicit production lifecycle. */
export async function createPortalApplication(options: PortalApplicationOptions) {
  const installed = await loadInstalledExtensionProviders(options.appPath, {
    includeDevDependencies: options.includeDevDependencies,
  });
  return buildPortalApplication<ResolvedExtensions>(options, installed, ({ plans, config }) => {
    const ownedRoutes = portalOwnedHttpRoutes(config);
    const selection = resolveExtensions(
      [
        {
          name: 'core',
          root: options.appPath,
          declaration: { apiVersion: 1, modules: plans.map(plan => plan.declaration) },
        },
        ...installed.providers.map(provider => ({
          ...provider,
          declaration: {
            ...provider.declaration,
            ...(provider.declaration.modules ? {
              modules: provider.declaration.modules.map(module => module.name === 'pdf'
                ? { ...module, requires: [...new Set([...(module.requires ?? []), 'records', 'integrationAudits', 'appConfigs'])] }
                : module),
            } : {}),
          },
        })),
      ],
      installed.hookLoadPriority,
      ownedRoutes
    );
    return { selection, ownedRoutes };
  });
}

function isNativeInstallation(
  selection: ResolvedExtensions | ResolvedPortalInstallation
): selection is ResolvedPortalInstallation {
  return 'routePlan' in selection;
}

/** Reuse the non-HTTP selection for lifecycle and ownership checks. API2
 * controllers never become Express handlers. Preserve registration identities
 * and reject partial legacy MCP/PDF owners through the existing selectors. */
function lifecycleContributions(selection: ResolvedExtensions | ResolvedPortalInstallation): ResolvedExtensions {
  if (!isNativeInstallation(selection)) return selection;
  return {
    providers: selection.providers.map(({ declaration, ...provider }) => {
      const { controllers: _controllers, hooks: _hooks, fallbacks: _fallbacks, routes: _routes, ...data } = declaration;
      return { ...provider, declaration: { ...data, apiVersion: 1 as const } };
    }),
    modules: selection.modules,
    migrations: selection.migrations,
    bootstrap: selection.bootstrap,
    views: selection.views,
    assets: selection.assets,
    handlers: [],
    routes: [],
    middleware: [],
    integrations: [],
  };
}

/** API2 production bootstrap. Discovery, data and HTTP resolution run offline once;
 * the same application lifecycle owns every selected non-HTTP contribution. */
export async function createPortalFastifyApplication(
  options: PortalApplicationOptions & { readonly http: PortalFastifySelection }
) {
  if (!Array.isArray(options.http?.declarations) || !options.http.declarations.length)
    throw new TypeError('Native portal assembly requires an explicit nonempty conversion scope.');
  const installed = await loadInstalledExtensionProvidersV2(options.appPath, {
    includeDevDependencies: options.includeDevDependencies ?? false,
    core: undefined, // Core modules/controllers are selected with the hydrated configuration below.
  } satisfies ProductionExtensionLoadingOptions);
  const enabled = parseMcpEnabled(own(options.env ?? process.env, 'RBPORTAL_MCP_ENABLED', 'environment inputs'));
  const lifetime = new AbortController();
  const abort = () => lifetime.abort();
  try {
    const portal = await buildPortalApplication<ResolvedPortalInstallation>(options, installed, async context => ({
      selection: await resolvePortalInstallation(installed, context, options.http, options.appPath, enabled, lifetime.signal),
      ownedRoutes: [],
    }));
    // Register before initialization so persistence preflight failure and stop-before-start
    // both revoke the same application-local signal as normal quiescence.
    if (portal.resolved.mcp)
      persistence.registerPersistenceResource(portal.owner, 'http-mcp', { quiesce: abort, close: async () => abort() });
    return { ...portal, installation: portal.resolved };
  } catch (error) {
    abort();
    throw error;
  }
}

type PortalSelection<R> = {
  readonly selection: R;
  /** Only API1 mounts need Express HEAD deferral. */
  readonly ownedRoutes: ReturnType<typeof portalOwnedHttpRoutes>;
};

async function buildPortalApplication<R extends ResolvedExtensions | ResolvedPortalInstallation>(
  options: PortalApplicationOptions,
  installed: InstalledContributions,
  select: (
    context: PortalApplicationContext & { readonly plans: readonly { readonly declaration: ExtensionFactory }[] }
  ) => PortalSelection<R> | Promise<PortalSelection<R>>
) {
  const config = await loadPortalConfiguration({
    extensions: installed,
    environment: options.environment,
    files: options.files,
    env: options.env ?? process.env,
    argv: options.argv,
  });
  const owner = { config, log: options.log } satisfies PersistenceOwner;
  const models = new ConfigModelRegistry();
  const forms: Record<string, unknown> = { ...coreForms };
  for (const provider of installed.providers) {
    Object.assign(forms, provider.declaration.forms);
    for (const item of provider.declaration.configModels ?? []) {
      const definition = item.definition;
      if (typeof definition.modelName !== 'string' || typeof definition.class !== 'function')
        throw new Error('Invalid extension configuration model declaration: ' + provider.name);
      // Structural validation at the erased extension boundary; model validation remains with its registry.
      models.register(item.name, definition as unknown as ConfigModelInfo);
    }
  }
  const pending = new Set<Promise<unknown>>();
  const retainFollowup = <T>(work: Promise<T>): Promise<T> => {
    pending.add(work);
    void work.then(
      () => pending.delete(work),
      () => pending.delete(work)
    );
    return work;
  };
  const lookup = <T>(registry: Readonly<Record<string, T>> | undefined, name: string, kind: string): T => {
    if (!registry || !Object.hasOwn(registry, name)) throw new Error('Unregistered ' + kind + ': ' + name);
    return registry[name]!;
  };
  const data = portalDataPlan(owner, config, options.log, {
    models,
    contributors: installed.providers.flatMap(provider =>
      (provider.declaration.contributors ?? []).map(item => ({
        contributor: lookup(options.bindings?.contributors, item.name, 'record contract contributor'),
        source: 'hook' as const,
        packageName: provider.name,
      }))
    ),
    forms,
    localesDirectory: options.localesDirectory ?? path.resolve(options.appPath, 'language-defaults'),
    resolveHook: name => resolveHook(name),
    resolveAccountHook: name => lookup(options.bindings?.accountOperations, name, 'account operation'),
    resolveWorkspaceOperation: name => lookup(options.bindings?.workspaceOperations, name, 'workspace operation'),
    resolveVocabularyLookup: (service, method) =>
      options.bindings?.vocabularyLookups?.[service + '.' + method] ??
      (service.toLowerCase() === 'doiservice' && method === 'lookupDataciteDois'
        ? request => providers.doi.get().lookupDataciteDois(request)
        : undefined),
    job: name => jobs[name],
    securityEvent: entry => providers.security.get().emitFromRecordAudit(entry),
    userAudit: (...args) => providers.security.get().emitFromUserAudit(...args),
    retainFollowup,
  });
  const providers = portalProviderPlan(owner, config, options.log, data, {
    env: options.env ?? process.env,
    retainFollowup,
    resolveEmailHook: name => {
      const callback = options.bindings?.emailOperations?.[name] ?? resolveHook(name);
      if (typeof callback !== 'function') throw new Error('Invalid email operation: ' + name);
      return (...args) => callback(...args);
    },
  });
  const operations = portalRecordOperations({
    triggers: () => data.triggers.get(),
    workflows: () => data.workflowTriggers.get(),
    records: () => data.records.get(),
    email: () => providers.email.get(),
    doi: () => providers.doi.get(),
    raid: () => providers.raid.get(),
    oni: () => providers.oni.get(),
    figshare: () => providers.figshare.get().service,
  });
  let pdf: PortalPdfModule | undefined;
  const recordOperations: Record<string, unknown> = {
    ...operations.operations,
    'pdf.queueSavedVersion': (...args: Parameters<PortalPdfModule['queueSavedVersionPdf']>) => {
      if (!pdf) throw new Error('The selected PDF extension is unavailable.');
      return pdf.queueSavedVersionPdf(...args);
    },
    'pdf.create': (...args: Parameters<PortalPdfModule['createPDF']>) => {
      if (!pdf) throw new Error('The selected PDF extension is unavailable.');
      return pdf.createPDF(...args);
    },
    ...options.bindings?.recordOperations,
  };
  function resolveHook(name: string): unknown {
    return lookup(recordOperations, name, 'record operation');
  }
  const expiry = portalGenerationExpiry(owner);
  const generationModels = portalGenerationModels(owner, data, options.env ?? process.env);
  const backgroundExports = portalExports(owner, config, data);
  const jobs: Record<string, AgendaJobHandler> = {
    ...backgroundExports.jobs,
    ...expiry.jobs,
    ...portalGenerationWorker(owner, data, options.env ?? process.env),
    ...portalMaintenanceJobs({
      harvest: () => data.harvest.get(),
      records: () => data.records.get(),
      vocabulary: () => providers.figshareVocabulary.get(),
      logos: () => data.reference.logos.get(),
    }),
    'solrsearchservice.solrAddOrUpdate': async job => {
      await data.search
        .get()
        .solrAddOrUpdate(job as Parameters<ReturnType<typeof data.search.get>['solrAddOrUpdate']>[0]);
    },
    'solrsearchservice.solrDelete': async job => {
      await data.search.get().solrDelete(job as Parameters<ReturnType<typeof data.search.get>['solrDelete']>[0]);
    },
    'recordsservice.storeRecordAudit': job => data.records.get().storeRecordAudit({ attrs: job.attrs }),
    'recordsservice.reconcilePostCommitSave': job => data.records.get().reconcilePostCommitSave(job),
    'integrationauditservice.storeIntegrationAudit': job =>
      providers.audits.get().storeIntegrationAudit({ attrs: job.attrs }),
    'integrationnotificationservice.dispatch': job => providers.notifications.get().dispatch({ attrs: job.attrs }),
    'securityeventservice.storeSecurityEvent': job => providers.security.get().storeSecurityEvent(job),
    'siemforwardingservice.forwardSecurityEvents': job => providers.siem.get().forwardSecurityEvents(job),
    'siemforwardingservice.retryFailedDeliveries': job => providers.siem.get().retryFailedDeliveries(job),
    'raidservice.mintRetryJob': async job => {
      await providers.raid
        .get()
        .mintRetryJob(job as Parameters<ReturnType<typeof providers.raid.get>['mintRetryJob']>[0]);
    },
    'agendaqueueservice.moveCompletedJobsToHistory': job => data.queue.get().moveCompletedJobsToHistory(job),
    'figshareservice.syncRecordJob': async job => {
      await providers.figshare
        .get()
        .service.syncRecordJob(
          job as Parameters<ReturnType<typeof providers.figshare.get>['service']['syncRecordJob']>[0]
        );
    },
    'figshareservice.dispatchSyncJob': async () => {
      await providers.figshare.get().service.dispatchSyncJob();
    },
    'figshareservice.publishAfterUploadFilesJob': async job => {
      await providers.figshare
        .get()
        .service.publishAfterUploadFilesJob(
          job as Parameters<ReturnType<typeof providers.figshare.get>['service']['publishAfterUploadFilesJob']>[0]
        );
    },
    'figshareservice.deleteFilesFromRedbox': async job => {
      await providers.figshare
        .get()
        .service.deleteFilesFromRedbox(
          job as Parameters<ReturnType<typeof providers.figshare.get>['service']['deleteFilesFromRedbox']>[0]
        );
    },
    'brandingtypefaceservice.reconcileAssets': async () => {
      await data.reference.typeface.get().reconcileAssets();
    },
    'rdmpservice.queuedTriggerSubscriptionHandler': async job => {
      // External queues cannot be enumerated at startup. Convert each delivered
      // payload before dispatch; a failed delivery retains ordinary retry/ack semantics.
      const converted = convertQueuedRecordHookData(job.attrs.data, resolveHook);
      await data.triggers.get().queuedTriggerSubscriptionHandler({ attrs: { ...job.attrs, data: converted } });
    },
    ...options.bindings?.jobs,
  };
  const plans = [...data.modules, ...providers.modules];
  const { selection, ownedRoutes } = await select({ owner, config, data, providers, models, log: options.log, plans });
  const resolved = lifecycleContributions(selection);
  const rawOwner = isNativeInstallation(selection) ? selection : undefined;
  const mcp = rawOwner ? undefined : selectMcp(resolved, installed.entrypoints, own(options.env ?? process.env, 'RBPORTAL_MCP_ENABLED', 'environment inputs'));
  const pdfOwner = selectedPdfOwner(resolved);
  if (pdfOwner) {
    if (Object.hasOwn(options.bindings?.recordOperations ?? {}, 'pdf.queueSavedVersion'))
      throw new Error('Duplicate saved PDF hook binding.');
    bindPdfWorker(jobs, config.agendaQueue.jobs, () => pdf);
  } else {
    delete recordOperations['pdf.queueSavedVersion'];
    if (Object.hasOwn(config.agendaQueue.jobs, 'PDFService-ProcessSavedRenditions') ||
        Object.hasOwn(jobs, 'pdfservice.processSavedVersionPdf'))
      throw new Error('Saved PDF dispatch requires a selected PDF owner.');
  }
  for (const job of Object.values(config.agendaQueue.jobs))
    if (!Object.hasOwn(jobs, job.fnName)) throw new Error('Unregistered Agenda operation: ' + job.fnName);
  const storage = resolved.modules.find(item => item.declaration.name === 'storage');
  if (!storage) throw new Error('Select an installed storage extension.');
  const storageExports = installed.entrypoints.get(storage.provider);
  if (
    !storageExports ||
    typeof storageExports.inspectPrismaStagedStorage !== 'function' ||
    typeof storageExports.ensurePrismaStagedStorageIndexes !== 'function'
  )
    throw new Error('Selected storage must export its explicit index preflight.');
  const preflight = storageExports as unknown as StorageIndexPreparation;
  const byName = new Map(plans.map(plan => [plan.declaration.name, plan]));
  const pdfInput = (): PortalPdfInput => ({
    config: { appUrl: config.server.publicUrl, loginPath: config.auth.loginPath },
    log: options.log,
    runAcceptedWork: operation => persistence.runAcceptedPersistenceWork(owner, operation),
    apiVersion,
    context: pdfContext,
    executablePath: (options.env ?? process.env).PUPPETEER_EXECUTABLE_PATH,
    renditions: ownedRenditions(owner),
    wake: async () => { await data.queue.get().now('PDFService-ProcessSavedRenditions', undefined); },
    records: {
      getMeta: (...args) => data.records.get().getMeta(...args),
      getAttachments: (...args) => data.records.get().getAttachments(...args),
      hasViewAccess: (...args) => data.records.get().hasViewAccess(...args),
    },
    datastreams: {
      addDatastream: (...args) => data.datastream.get().addDatastream(...args),
      listDatastreams: (...args) => data.datastream.get().listDatastreams(...args),
      removeDatastream: (...args) => data.datastream.get().removeDatastream(...args),
    },
    audit: {
      startAudit: (...args) => providers.audits.get().startAudit(...args),
      completeAudit: (...args) => providers.audits.get().completeAudit(...args),
      failAudit: (...args) => providers.audits.get().failAudit(...args),
    },
    brandById: id => data.reference.branding.get().getBrandById(id),
    optionsForBrand: name => {
      const value: unknown = Reflect.get(
        data.reference.appConfigs.get().getAppConfigurationForBrand(name),
        'pdfgen'
      );
      return value && typeof value === 'object' ? { ...config.pdfgen, ...value } : { ...config.pdfgen };
    },
    stagingDisk: () => data.disks.get().stagingDisk(),
  });
  const factories = resolved.modules.map((registration): import('../Application').ApplicationModuleFactory => {
    const plan = byName.get(registration.declaration.name);
    let create: () => ApplicationModule;
    if (plan) create = plan.bind(registration);
    else if (registration.declaration.name === 'portal-raw-http' && rawOwner) {
      const raw = rawOwner.raw;
      if (!raw || registration.declaration !== rawOwner.rawDeclaration)
        throw new Error('The qualified raw HTTP owner cannot be replaced.');
      create = () => raw;
    } else if (registration.declaration.name === 'portal-pages' && rawOwner) {
      const pages = rawOwner.pages;
      if (!pages || registration.declaration !== rawOwner.pageDeclaration)
        throw new Error('The qualified page owner cannot be replaced.');
      create = () => pages;
    } else if (registration.declaration.name === 'storage') create = data.bindStorage(registration);
    else if (registration.declaration.name === 'pdf')
      create = () => {
        const construct = registration.declaration.create as (input: PortalPdfInput) => PortalPdfModule;
        const module = construct(pdfInput());
        if (typeof module?.createPDF !== 'function' || typeof module.queueSavedVersionPdf !== 'function' || typeof module.processSavedVersionPdf !== 'function') throw new Error('Selected PDF module has no PDF contract.');
        pdf = module;
        return {
          initialize: () => module.initialize(),
          activate: () => module.activate?.() ?? Promise.resolve(),
          quiesce: () => module.quiesce?.(),
          drain: options => module.drain?.(options) ?? Promise.resolve(),
          close: async () => {
            await module.close();
            pdf = undefined;
          },
        };
      };
    else if (options.bindings?.module) create = options.bindings.module(registration, owner);
    else throw new Error('Bind the concrete extension module contract: ' + registration.declaration.name);
    const nativeHttp = registration.declaration === rawOwner?.pageDeclaration ||
      registration.declaration === rawOwner?.rawDeclaration;
    return {
      name: registration.declaration.name,
      ...(nativeHttp ? { requires: registration.declaration.requires } : {}),
      create,
    };
  });
  const bindWork = (registration: ResolvedRegistration<ExtensionWork>): (() => Promise<void>) => {
    if (registration.provider === storage.provider) {
      const run = registration.declaration.run as (input: { owner: PersistenceOwner }) => Promise<void>;
      return () => run({ owner });
    }
    if (options.bindings?.work) return options.bindings.work(registration, owner);
    throw new Error('Bind the concrete extension work contract: ' + registration.declaration.name);
  };
  const migrations = [
    ...data.reference.migrations,
    {
      name: QUEUED_PAYLOAD_OPERATIONS_MIGRATION_NAME,
      source: 'core',
      up: async () => {
        const changed = await migrateQueuedRecordHooks(owner, config.agendaQueue, resolveHook);
        options.log.info(`Queued record hook operations: converted ${changed} jobs.`);
      },
    },
    ...resolved.migrations.map(item => ({ name: item.declaration.name, source: item.provider, up: bindWork(item) })),
  ];
  const demo = selectReportingDemo(resolved, config, options, forms);
  const extensionBootstrap = resolved.bootstrap.filter(item => item !== demo).map(item => ({
    name: item.declaration.name,
    requires: item.declaration.requires,
    run: bindWork(item),
  }));
  const handlers = resolved.handlers.filter(item => item.provider !== mcpProvider).map(item => {
    if (item.declaration.name === 'pdfStatus' && item.provider === pdfOwner?.provider) {
      const create = item.declaration.create as (input: PortalPdfInput) => RequestHandler;
      return { name: item.declaration.name, create: () => create(pdfInput()) };
    }
    if (!options.bindings?.handler) throw new Error('Bind extension HTTP handler: ' + item.declaration.name);
    return { name: item.declaration.name, create: options.bindings.handler(item) };
  });
  const integrations = new Map<string, import('../../extensions').ExtensionHostIntegration>();
  for (const item of resolved.integrations) {
    if (!options.bindings?.integration) throw new Error('Bind extension host integration: ' + item.declaration.name);
    const create = options.bindings.integration(item);
    factories.push(integrationModule(item.declaration.name, create, integrations));
  }
  const scheduleOperations = {
    'workspaces.loop': () => data.workspaceWorkers.get().loop(),
    ...options.bindings?.schedules,
  };
  const scheduled = new ScheduledWork(
    config.schedules.map(item => ({
      name: item.name,
      interval: item.interval,
      run: lookup(scheduleOperations, item.operation, 'scheduled operation'),
    })),
    options.log,
    owner
  );
  factories.push({ name: 'schedules', create: () => scheduled });
  factories.push({
    name: 'followups',
    create: () => ({
      initialize: async () => {},
      drain: async () => {
        while (pending.size) await Promise.allSettled(pending);
      },
      close: async () => {},
    }),
  });
  factories.push(...(options.hostModules ?? []));
  // Claims and persisted schedules start only after every selected provider and
  // host module has activated. Queue initialization still defines handlers early.
  factories.push({
    name: 'consumers',
    create: () => ({ initialize: async () => {}, activate: () => data.queue.get().activate(), close: async () => {} }),
  });
  const application = new ApplicationRuntime(owner, factories, {
    stopDeadlineMs: config.server.stopDeadlineMs,
    preparePersistence: async () => {
      const report = await prepareSelectedPersistenceIndexes(owner, 'inspect', {
        storage: preflight,
        agenda: selectedAgendaMongoOptions(config.agendaQueue),
        session: config.redboxSession,
      });
      if (!report.ready)
        throw new Error('Persistence indexes are not ready. Run explicit persistence:indexes maintenance.');
      for (const initialize of [
        initializeOwnedCachePersistence,
        initializeOwnedMigrationPersistence,
        initializeOwnedReferencePersistence,
        initializeOwnedConfigurationPersistence,
        initializeOwnedProgressPersistence,
        initializeOwnedHarvestPersistence,
        initializeOwnedSiemPersistence,
        initializeOwnedFigsharePersistence,
        (selectedOwner: PersistenceOwner) =>
          initializeOwnedIdentityPersistence(selectedOwner, {
            assignPendingAccess: user =>
              data.users.get().findAndAssignAccessToRecords(String(user.email), String(user.id)),
          }),
        initializeOwnedVocabularyPersistence,
        initializeOwnedBrandingPersistence,
        initializeOwnedEmailPersistence,
        initializeOwnedSavedGridPersistence,
        initializeOwnedExportJobPersistence,
        ...(pdfOwner ? [initializeOwnedRenditionJobPersistence] : []),
        initializeOwnedGenerationRunPersistence,
        initializeOwnedGenerationProvenancePersistence,
        initializeOwnedGenerationProfilePersistence,
        initializeOwnedGenerationModelPersistence,
        initializeOwnedKnowledgePersistence,
        (selectedOwner: PersistenceOwner) =>
          initializeOwnedStoragePersistence(selectedOwner, {
            log: options.log,
            emitAccessEvent: entry => providers.security.get().emitFromAttachmentAudit({ ...entry }),
            retainFollowup: work => retainHttpRequestFollowup(owner, retainFollowup(work)),
          }),
      ])
        await initialize(owner);
    },
    migrations: () =>
      runApplicationMigrations(migrations, {
        ledger: persistence.getMigrationLedgerRepository(owner),
        context: {},
        log: options.log,
      }),
    coreBootstrap: data.reference.bootstrap,
    extensionBootstrap,
    postBootstrap: [
      { name: 'generation-retention', run: expiry.bootstrap },
      ...data.reference.postBootstrap,
      { name: 'generation-bootstrap', run: portalGenerationBootstrap(owner, data, generationModels, options.appPath) },
      { name: 'background-exports', run: () => backgroundExports.service.init() },
      { name: 'figshare-vocabulary', run: () => providers.figshareVocabulary.get().bootstrapData() },
      ...(options.postBootstrap ?? []),
      ...(demo ? [{
        name: demo.declaration.name,
        requires: demo.declaration.requires,
        run: () => runReportingDemo(owner, data, forms['rdmp-reporting-demo'], demo.declaration.run, options.log),
      }] : []),
    ],
  });
  // Resolution already verified the canonical path and method of each named replacement.
  const separateHeads = new Set(ownedRoutes.filter(route => route.separateHead).map(route => route.name));
  const deferHead: RequestHandler = (req, _res, next) => {
    if (req.method === 'HEAD') next('route');
    else next();
  };
  let handlerInstances: Map<string, RequestHandler> | undefined;
  return {
    application,
    owner,
    config,
    data,
    providers,
    models,
    resolved: selection,
    mcp,
    jobs,
    generationLaunch: portalGenerationLaunch(owner, data, options.env ?? process.env, config.server.rootContext, undefined, retainFollowup),
    generationModels,
    generationProfiles: portalGenerationProfiles(owner, data, generationModels),
    backgroundExports: backgroundExports.service,
    resolveHook,
    preflight,
    log: options.log,
    async prepareExtensions(
      stage: 'beforeRoutes' | 'afterRoutes',
      router: Router,
      server: Server,
      policy: (names: readonly string[]) => RequestHandler
    ): Promise<void> {
      handlerInstances ??= new Map(
        handlers.map(item => {
          const handler = item.create();
          return [
            item.name,
            httpAction(async (req, res, next) => {
              await handler(req, res, next);
            }),
          ];
        })
      );
      if (stage === 'beforeRoutes') {
        for (const instance of integrations.values()) await instance.prepare(server);
        for (const { declaration: middleware } of resolved.middleware)
          if (middleware.stage === stage) router.use(handlerInstances.get(middleware.handler)!);
        for (const { provider, declaration: route } of resolved.routes) {
          // MCP has its own pre-parser and browser mounts. Never mount a generic alias.
          if (provider === mcpProvider) continue;
          const boundPolicy = route.access === 'public' ? undefined : policy(route.access);
          router[route.method](
            route.path,
            ...(separateHeads.has(route.name) ? [deferHead] : []),
            ...(boundPolicy
              ? [
                  httpAction(async (req, res, next) => {
                    await boundPolicy(req, res, next);
                  }),
                ]
              : []),
            handlerInstances.get(route.handler)!
          );
        }
      } else {
        for (const { declaration: middleware } of resolved.middleware)
          if (middleware.stage === stage) router.use(handlerInstances.get(middleware.handler)!);
      }
    },
  };
}
