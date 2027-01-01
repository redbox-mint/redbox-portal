import { agendaQueueDefaultJobs } from '../config/agendaQueueJobs.js';
import { agendaQueueDefaultOptions } from '../config/agendaQueueDefaults.js';
import { redboxSession } from '../config/redboxSession.config.js';
import type { StorageIndexPreparation } from '../persistence/maintenance.js';
import { resolveExtensionData } from '../extensions/resolution.js';
import { loadInstalledExtensionProvidersV2 } from '../extensions/v2.js';
import {
  loadStartupConfiguration,
  deploymentSchema,
  deploymentDefaults,
  deploymentEnvironmentInputs,
  deploymentSessionInput,
  convertLegacyEnvironment,
  resolveStartupConfiguration,
} from '../configuration/index.js';
import { assertPersistenceConfiguration } from '../persistence/selection.js';
import { prepareSelectedPersistenceIndexes } from '../persistence/maintenance.js';
import { cleanupPersistence, persistenceStatus } from '../persistence/runtime.js';
import type { PersistenceOwner } from '../persistence/owner.js';
import { selectedAgendaMongoOptions, selectedAgendaPostgresqlOptions } from '../queues/indexes.js';

export interface IndexMaintenanceOptions {
  readonly appPath: string;
  readonly mode: 'inspect' | 'ensure';
  readonly environment?: string;
  /** Explicit shared operational files, never Sails configuration directories. */
  readonly files?: { readonly application?: string; readonly environment?: string; readonly local?: string };
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/** Standalone selected persistence. Never constructs ApplicationRuntime or business factories. */
export async function runIndexMaintenance(options: IndexMaintenanceOptions) {
  const installed = await loadInstalledExtensionProvidersV2(options.appPath);
  // Only these startup sections are consumed by maintenance. Forms, provider auth,
  // views, domain configuration and executable work remain offline declarations.
  const sections = new Set(['datastores', 'agendaQueue', 'storage', 'redboxSession']);
  const providers = installed.providers.map(provider => {
    assertPersistenceConfiguration(provider.declaration.config ?? {});
    return {
      ...provider,
      declaration: {
        // Operational data only; API2 discovery validates the installed contract.
        jobs: provider.declaration.jobs,
        // Select storage ownership without composing offline portal factories.
        // Their core prerequisites and named core replacements belong to startup.
        modules: provider.declaration.modules
          ?.filter(module => module.name === 'storage')
          .map(module => ({ name: module.name, replaces: module.replaces, create: module.create })),
        config: Object.fromEntries(
          Object.entries(provider.declaration.config ?? {}).filter(([name]) => sections.has(name))
        ),
      },
    };
  });
  const resolved = resolveExtensionData(providers, installed.hookLoadPriority);
  const storage = resolved.modules.find(item => item.declaration.name === 'storage');
  if (storage?.provider !== '@researchdatabox/sails-hook-redbox-storage-mongo')
    throw new Error(
      'Index maintenance requires the selected bundled Mongo storage provider; custom replacements need their own explicit preflight.'
    );
  const snapshot = await loadStartupConfiguration({
    schema: deploymentSchema.extend({ redboxSession: deploymentSessionInput.optional() }),
    core: {
      source: 'core',
      values: {
        ...deploymentDefaults(options.environment).values,
        // Match the portal's offline job catalog, including jobs explicitly
        // bound to Mongo when the deployment's default backend is SQS.
        agendaQueue: { options: agendaQueueDefaultOptions, jobs: agendaQueueDefaultJobs },
      },
    },
    extensions: resolved,
    files: options.files,
    env: convertLegacyEnvironment(options.env ?? process.env),
    environmentInputs: deploymentEnvironmentInputs,
  });
  const config = resolveStartupConfiguration({
    schema: deploymentSchema,
    core: {
      source: 'final index maintenance configuration',
      values: {
        ...snapshot,
        redboxSession: snapshot.redboxSession ? { ...redboxSession, ...snapshot.redboxSession } : undefined,
      },
    },
  });
  if (config.storage.serviceName !== 'mongostorageservice')
    throw new Error('Index maintenance requires the selected Mongo storage configuration.');
  const hook = installed.entrypoints.get(storage.provider)!;
  if (!storagePreflight(hook)) throw new Error('Selected Mongo storage preflight exports are unavailable.');
  const owner: PersistenceOwner = { config, log: { warn() {} } };
  let report;
  try {
    report = await prepareSelectedPersistenceIndexes(owner, options.mode, {
      storage: hook,
      session: config.redboxSession,
      agenda: selectedAgendaMongoOptions(config.agendaQueue),
      agendaPostgresql: selectedAgendaPostgresqlOptions(config.agendaQueue),
    });
  } finally {
    await cleanupPersistence(owner);
  }
  return {
    ...report,
    providers: resolved.providers.map(provider => provider.name),
    persistence: persistenceStatus(owner),
  };
}

function storagePreflight(value: Record<string, unknown>): value is Record<string, unknown> & StorageIndexPreparation {
  return (
    typeof value.inspectPrismaStagedStorage === 'function' &&
    typeof value.ensurePrismaStagedStorageIndexes === 'function'
  );
}
