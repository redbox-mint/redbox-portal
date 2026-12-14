import { initializeStoragePersistence } from './persistence/storage/runtime';
import { initializeCachePersistence, cleanupCachePersistenceAfterFailure } from './persistence/cache/runtime';
import { getReferenceRepositories, initializePersistence, initializeIdentityPersistence, cleanupPersistenceAfterFailure, initializeSavedGridPersistence, initializeExportJobPersistence, initializeRenditionJobPersistence, initializeGenerationModelPersistence, initializeKnowledgePersistence, initializeGenerationProfilePersistence, initializeGenerationRunPersistence, initializeGenerationProvenancePersistence, initializeEmailPersistence, initializeBrandingPersistence, initializeVocabularyPersistence, initializeMigrationPersistence, initializeReferencePersistence, initializeConfigurationPersistence, initializeProgressPersistence, initializeHarvestPersistence, initializeSiemPersistence, initializeFigsharePersistence } from './persistence/runtime';
/**
 * Core Bootstrap Function
 *
 * This is the main bootstrap logic for ReDBox Portal.
 * Called by the generated config/bootstrap.js shim.
 *
 * Hooks can provide additional bootstrap functions via:
 * 1. Add "sails": { "hasBootstrap": true } to package.json
 * 2. Export registerRedboxBootstrap() returning an async function
 */

import { lastValueFrom, Observable } from 'rxjs';
import { registerRequestChronicleErrorCapture } from './middleware/requestChronicle';
import { BrandingAwareFunction, isPinoLogger } from './config';
import type { LoDashStatic } from 'lodash';
import { BrandingModel } from './model';
import { getMergedApiRoutes, resetResolvedApiRouteCache } from './api-routes';
import { warmSanitizer } from './services/DomSanitizerService';

declare const sails: Sails.Application;
declare const _: LoDashStatic;

/**
 * Interface for hook-provided bootstrap functions
 */
export interface BootstrapProvider {
  name: string;
  bootstrap: () => Promise<void>;
}

/** Await candidate compilation and storage-dependent record-schema startup before Sails can become ready. */
export async function bootstrapRecordSchema(): Promise<void> {
  const service = sails.services.recordschemaservice as { bootstrap?: () => Promise<void> } | undefined;
  if (!service || typeof service.bootstrap !== 'function') {
    throw new Error('Record schema bootstrap is unavailable.');
  }
  await service.bootstrap();
}

/**
 * Core bootstrap function - initializes all ReDBox services
 *
 * This function is called during Sails lift and bootstraps all core services
 * in the correct order. Hook bootstraps run after this completes.
 */
export async function coreBootstrap(): Promise<void> {
  if (sails.config.appmode?.refreshConfiguredDefinitions) getReferenceRepositories(sails);
  const schedule = require('node-schedule');

  await sails.services.emailtemplateservice.bootstrap();
  sails.services.emailservice.validateExposedConfig();

  const defaultBrand = await lastValueFrom(sails.services.brandingservice.bootstrap() as Observable<unknown>);
  sails.log.verbose('Branding service, bootstrapped.');

  const _rolesBootstrapResult = await lastValueFrom(
    sails.services.rolesservice.bootstrap(defaultBrand) as Observable<unknown>
  );
  sails.log.verbose('Roles service, bootstrapped.');

  await sails.services.reportsservice.bootstrapData(sails.services.brandingservice.getDefault());
  sails.log.verbose('Reports service, bootstrapped.');

  // sails doesn't support 'populating' of nested associations
  // intentionally queried again because of nested 'users' population
  const defRoles = await lastValueFrom(
    sails.services.rolesservice.getRolesWithBrand(sails.services.brandingservice.getDefault()) as Observable<unknown>
  );
  sails.log.verbose('Roles service, bootstrapped.');
  sails.log.verbose(defRoles);

  const defUserAndDefRoles: { defUser: unknown; defRoles: unknown } = await lastValueFrom(
    sails.services.usersservice.bootstrap(defRoles) as Observable<{ defUser: unknown; defRoles: unknown }>
  );
  sails.log.verbose('Users service, bootstrapped.');

  const _pathRulesBootstrapResult = await lastValueFrom(
    sails.services.pathrulesservice.bootstrap(
      defUserAndDefRoles.defUser,
      defUserAndDefRoles.defRoles
    ) as Observable<unknown>
  );
  sails.log.verbose('Pathrules service, bootstrapped.');

  const recordsTypes = await sails.services.recordtypesservice.bootstrap(sails.services.brandingservice.getDefault());
  sails.log.verbose('Record types service, bootstrapped.');

  const _dashboardTypes = await sails.services.dashboardtypesservice.bootstrap(
    sails.services.brandingservice.getDefault()
  );
  sails.log.verbose('DashboardTypes service, bootstrapped.');

  const workflowSteps = await sails.services.workflowstepsservice.bootstrap(recordsTypes);
  sails.log.verbose('Workflowsteps service, bootstrapped.');

  const defaultBranding = sails.services.brandingservice.getDefault() as BrandingModel;
  const defaultBrandingId = String(defaultBranding?.id ?? '');

  const steps = _.isArray(workflowSteps) ? workflowSteps : [workflowSteps];
  if (sails.config.appmode?.refreshConfiguredDefinitions) {
    await sails.services.formsservice.bootstrapConfiguredForms(
      defaultBrandingId,
      steps.map(step => step.config.form)
    );
  }
  for (const workflowStep of steps) {
    await sails.services.formsservice.bootstrap(workflowStep, defaultBrandingId);
  }

  sails.log.verbose('Forms service, bootstrapped.');
  // Static GraphQL import validation requires configured read forms on first lift.
  await sails.services.namedqueryservice.bootstrapData(sails.services.brandingservice.getDefault());
  sails.log.verbose('Named Query service, bootstrapped.');

  sails.log.verbose('Record validation rollout configuration loaded.');
  await sails.services.vocabularyservice.bootstrapData();
  sails.log.verbose('Vocabulary bootstrap data, loaded.');
  await sails.services.recordsservice.bootstrapData();
  sails.log.verbose('Records bootstrap data, loaded.');

  await sails.services.generationpersistenceservice.bootstrap();
  await sails.services.generationbootstrapservice.bootstrap(defaultBranding);
  sails.log.verbose('Generation services, bootstrapped.');

  // Schedule cronjobs
  if (sails.config.crontab.enabled) {
    sails.config.crontab.crons().forEach((item: { interval: string; service: string; method: string }) => {
      schedule.scheduleJob(item.interval, () => {
        sails.services[item.service][item.method]();
      });
    });
    sails.log.debug('cronjobs scheduled...');
  }

  // Seed default i18n data into DB if missing
  await sails.services.i18nentriesservice.bootstrap();
  sails.log.verbose('I18n entries service, seeded defaults.');
  await sails.services.translationservice.bootstrap();
  sails.log.verbose('Translation service, bootstrapped.');

  // Initialise the applicationConfig for all the brands
  await sails.services.appconfigservice.bootstrap();
  // bind convenience function to sails.config so that configuration access syntax is consistent
  sails.config.brandingAware = AppConfigService.getAppConfigurationForBrand as BrandingAwareFunction;

  // Must run after appconfigservice: the Figshare connection settings it needs live in
  // the per-brand application configuration, not in sails.config.
  await sails.services.figsharevocabularyservice.bootstrapData();
  sails.log.verbose('Figshare vocabulary bootstrap data, loaded.');

  sails.log.verbose('Cron service, bootstrapped.');

  await sails.services.agendaqueueservice.init();
  sails.log.verbose('Agenda Queue service, bootstrapped.');

  // After last, because it was being triggered twice
  await lastValueFrom(
    sails.services.workspacetypesservice.bootstrap(sails.services.brandingservice.getDefault()) as Observable<unknown>
  );
  sails.log.verbose('WorkspaceTypes service, bootstrapped.');

  await sails.services.cacheservice.bootstrap();
  sails.log.verbose('Cache service, bootstrapped.');

  // ReDBox ASCII art banner
  const logWithShip = sails.log as typeof sails.log & { ship?: () => void };
  logWithShip.ship = function () {
    sails.log.info('.----------------. .----------------. .----------------. ');
    sails.log.info('| .--------------. | .--------------. | .--------------. |');
    sails.log.info('| |  _______     | | |  _________   | | |  ________    | |');
    sails.log.info('| | |_   __ \\    | | | |_   ___  |  | | | |_   ___ `.  | |');
    sails.log.info('| |   | |__) |   | | |   | |_  \\_|  | | |   | |   `. \\ | |');
    sails.log.info('| |   |  __ /    | | |   |  _|  _   | | |   | |    | | | |');
    sails.log.info("| |  _| |  \\ \\_  | | |  _| |___/ |  | | |  _| |___.' / | |");
    sails.log.info("| | |____| |___| | | | |_________|  | | | |________.'  | |");
    sails.log.info('| |              | | |              | | |              | |');
    sails.log.info("| '--------------' | '--------------' | '--------------' |");
    sails.log.info("'----------------' '----------------' '----------------' ");
    sails.log.info('.----------------. .----------------. .----------------. ');
    sails.log.info('| .--------------. | .--------------. | .--------------. |');
    sails.log.info('| |   ______     | | |     ____     | | |  ____  ____  | |');
    sails.log.info("| |  |_   _ \\    | | |   .'    `.   | | | |_  _||_  _| | |");
    sails.log.info('| |    | |_) |   | | |  /  .--.  \\  | | |   \\ \\  / /   | |');
    sails.log.info("| |    |  __'.   | | |  | |    | |  | | |    > `' <    | |");
    sails.log.info("| |   _| |__) |  | | |  \\  `--'  /  | | |  _/ /'`\\ \\_  | |");
    sails.log.info("| |  |_______/   | | |   `.____.'   | | | |____||____| | |");
    sails.log.info('| |              | | |              | | |              | |');
    sails.log.info("| '--------------' | '--------------' | '--------------' |");
    sails.log.info("'----------------' '----------------' '----------------' ");
  };

  sails.log.verbose('Waiting for ReDBox Storage to start...');

  const response = await sails.services.recordsservice.checkRedboxRunning();
  if (response === true) {
    await bootstrapRecordSchema();
    sails.log.verbose('Bootstrap complete!');
  } else {
    throw new Error('ReDBox Storage failed to start');
  }
}

/** Environment overrides arrive as strings (`sails_appmode__refreshConfiguredDefinitions=false`). */
export function normalizeRefreshConfiguredDefinitions(value: unknown): boolean {
  if (typeof value === 'string') return ['true', '1', 'yes'].includes(value.trim().toLowerCase());
  return value === true;
}

/**
 * Pre-lift configuration setup
 *
 * Called before coreBootstrap to configure Sails settings
 * that need to be in place before services bootstrap.
 */
export async function preLiftSetup(): Promise<void> {
  try {
    await runPreLiftSetup();
  } catch (error) {
    await cleanupCachePersistenceAfterFailure(sails);
    await cleanupPersistenceAfterFailure(sails);
    throw error;
  }
}

async function runPreLiftSetup(): Promise<void> {
  if (sails.config.appmode) {
    sails.config.appmode.refreshConfiguredDefinitions = normalizeRefreshConfiguredDefinitions(
      sails.config.appmode.refreshConfiguredDefinitions
    );
  }
  registerRequestChronicleErrorCapture(sails);
  const csrfSetting = sails.config.security.csrf as boolean | string;
  if (csrfSetting === 'false') {
    sails.config.security.csrf = false;
  }

  sails.config.startupMinute = Math.floor(Date.now() / 60000);

  const configuredBootstrapDataPath = _.get(sails.config, 'bootstrap.bootstrapDataPath');
  if (typeof configuredBootstrapDataPath !== 'string' || !configuredBootstrapDataPath.trim()) {
    _.set(sails.config, 'bootstrap.bootstrapDataPath', 'bootstrap-data');
  }

  if (sails.config.environment === 'production' || sails.config.ng2.force_bundle) {
    sails.config.ng2.use_bundled = true;
    sails.log.debug('Using NG2 Bundled files.......');
  }

  if (isPinoLogger(sails.config.log.customLogger)) {
    // Update the pino log level to the sails.config.log.level.
    sails.config.log.customLogger.level = sails.config.log.level;
  }

  const middlewareOrder = (sails.config.http as { middleware?: { order?: unknown } } | undefined)?.middleware?.order;
  if (Array.isArray(middlewareOrder) && middlewareOrder[0] !== 'requestChronicle') {
    sails.log.warn(
      "The 'requestChronicle' middleware should be first in sails.config.http.middleware.order, " +
        'otherwise requests are not fully recorded in request chronicle logs.'
    );
  }

  sails.log.debug('Starting bootstrap process with bootstrapAlways set to: ' + sails.config.appmode.bootstrapAlways);
  void getMergedApiRoutes();

  await initializePersistence(sails);
  await initializeMigrationPersistence(sails);
  await initializeCachePersistence(sails);
  await initializeReferencePersistence(sails);
  await initializeConfigurationPersistence(sails);
  await initializeProgressPersistence(sails);
  await initializeHarvestPersistence(sails);
  await initializeSiemPersistence(sails);
  await initializeFigsharePersistence(sails);
  await initializeStoragePersistence(sails);
  await initializeIdentityPersistence(sails);
  await initializeBrandingPersistence(sails);
  await initializeEmailPersistence(sails);
  await initializeGenerationProfilePersistence(sails);
  await initializeGenerationRunPersistence(sails);
  await initializeGenerationProvenancePersistence(sails);
  await initializeKnowledgePersistence(sails);
  await initializeGenerationModelPersistence(sails);
  await initializeRenditionJobPersistence(sails);
  await initializeExportJobPersistence(sails);
  await initializeSavedGridPersistence(sails);
  await initializeVocabularyPersistence(sails);
  // Config is settled; warm the shared sanitizer before service init, migrations and record
  // writes so the first save does not absorb the JSDOM load. Failure falls back to lazy init.
  warmSanitizer();

  // Initialize all services that have an init() method
  // This allows services registered via redbox-loader shims to perform
  // setup after Sails is fully available (e.g., registering hooks)
  for (const serviceName of Object.keys(sails.services)) {
    // Record-schema startup is the post-storage readiness gate at the end of
    // coreBootstrap. Running its validation here would make service key order
    // decide whether the configured storage hook has initialized first.
    if (serviceName.toLowerCase() === 'recordschemaservice') {
      continue;
    }
    const service = sails.services[serviceName];
    if (service && typeof service.init === 'function') {
      await service.init();
      sails.log.verbose(`${serviceName} service, initialized.`);
    }
  }

  // Initialize all controllers that have an init action
  // Controllers register their init as sails actions (e.g., 'webservice/search/init')
  const sailsWithActions = sails as Sails.Application & { _actions?: Record<string, () => void> };
  const actions = sailsWithActions._actions;
  if (actions) {
    for (const actionKey of Object.keys(actions)) {
      if (actionKey.endsWith('/init')) {
        actions[actionKey]();
        sails.log.verbose(`${actionKey} controller action, initialized.`);
      }
    }
  }

  resetResolvedApiRouteCache();
}
