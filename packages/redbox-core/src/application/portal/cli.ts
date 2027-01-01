import path from 'node:path';
import pino from 'pino';
import type { Level, Logger } from 'pino';
import type { ILogger } from '@researchdatabox/sails-ng-common';
import { ConfigurationError } from '../../configuration/resolution.js';
import { ExtensionError } from '../../extensions/loading.js';
import { prepareSelectedPersistenceIndexes } from '../../persistence/maintenance.js';
import { cleanupPersistence, persistenceStatus } from '../../persistence/runtime.js';
import { selectedAgendaMongoOptions, selectedAgendaPostgresqlOptions } from '../../queues/indexes.js';
import { rememberPinoLoggerDestination } from '../../utilities/PinoLoggerUtils.js';
import type { PortalApplicationOptions } from './application.js';
import { createDefaultPortalApplication, createDefaultPortalHost } from './defaults.js';

type PortalCliMode = '--initialize-only' | '--maintenance=indexes:inspect' | '--maintenance=indexes:ensure';

/** Run the production executable in the current process. */
export function runPortalCli({
  appPath,
  argv = process.argv.slice(2),
  env = process.env,
}: {
  appPath: string;
  argv?: readonly string[];
  env?: NodeJS.ProcessEnv;
}): Promise<void> {
  const modes = argv.filter(arg => arg.startsWith('--maintenance=') || arg === '--initialize-only');
  if (modes.length > 1) throw new Error('Select one maintenance operation.');
  const [mode] = modes;
  if (
    mode !== undefined &&
    mode !== '--maintenance=indexes:inspect' &&
    mode !== '--maintenance=indexes:ensure' &&
    mode !== '--initialize-only'
  ) {
    throw new Error('Use --maintenance=indexes:inspect, --maintenance=indexes:ensure or --initialize-only.');
  }

  const directory = path.resolve(appPath);
  process.chdir(directory);
  const destination = pino.destination({ dest: 1, sync: true });
  const logger = pino({ level: 'info' }, destination);
  // Resolve methods on each call so they reflect changes to the configured level.
  const write =
    (level: Level) =>
    (...args: unknown[]): void => {
      Reflect.apply(logger[level], logger, args);
    };
  const log: ILogger = {
    info: write('info'),
    warn: write('warn'),
    error: write('error'),
    fatal: write('fatal'),
    debug: write('debug'),
    trace: write('trace'),
    verbose: write('debug'),
    silly: write('trace'),
    crit: write('fatal'),
    log: write('info'),
    blank: () => {},
    silent: () => {},
  };
  rememberPinoLoggerDestination(log, destination);

  const { REDBOX_APPLICATION_CONFIG, REDBOX_ENVIRONMENT_CONFIG, REDBOX_LOCAL_CONFIG, ...domainEnvironment } = env;
  return startPortal(
    {
      env: domainEnvironment,
      appPath: directory,
      log,
      environment: env.NODE_ENV || 'development',
      includeDevDependencies: env.NODE_ENV !== 'production',
      files: {
        application: REDBOX_APPLICATION_CONFIG,
        environment: REDBOX_ENVIRONMENT_CONFIG,
        local: REDBOX_LOCAL_CONFIG,
      },
      localesDirectory: path.resolve(directory, 'language-defaults'),
      argv: argv.filter(arg => arg !== mode),
    },
    logger,
    mode
  );
}

async function startPortal(options: PortalApplicationOptions, logger: Logger, mode: PortalCliMode | undefined) {
  const { log } = options;
  let portal: Awaited<ReturnType<typeof createDefaultPortalApplication>> | undefined;
  let host: Awaited<ReturnType<typeof createDefaultPortalHost>>['host'] | undefined;
  try {
    portal = await createDefaultPortalApplication(options);
    if (!mode) ({ host } = await createDefaultPortalHost(portal));
    logger.level = portal.config.logging.level;

    if (mode === '--maintenance=indexes:inspect' || mode === '--maintenance=indexes:ensure') {
      try {
        const agendaPostgresql = selectedAgendaPostgresqlOptions(portal.config.agendaQueue);
        const report = await prepareSelectedPersistenceIndexes(
          portal.owner,
          mode === '--maintenance=indexes:ensure' ? 'ensure' : 'inspect',
          {
            storage: portal.preflight,
            agenda: selectedAgendaMongoOptions(portal.config.agendaQueue),
            ...(agendaPostgresql ? { agendaPostgresql } : {}),
            session: portal.config.redboxSession,
          }
        );
        process.stdout.write(JSON.stringify(report) + '\n');
        process.exitCode = report.ready ? 0 : 2;
      } finally {
        await cleanupPersistence(portal.owner);
        process.stdout.write(JSON.stringify({ persistence: persistenceStatus(portal.owner) }) + '\n');
      }
    } else if (mode === '--initialize-only') {
      try {
        await portal.application.initialize();
      } finally {
        await portal.application.stop();
      }
    } else if (host) {
      host.installSignalHandlers({
        onStopped: () => {
          log.info('Fastify host stopped.');
          process.exit(0);
        },
        onError: () => {
          log.error('Fastify shutdown failed; resources remain owned. Retry the stop signal.');
          process.exitCode = 1;
        },
      });
      await host.initialize();
      await host.activate();
      log.info(
        {
          startupMs: Math.round(process.uptime() * 1000),
          address: host.address(),
          publicUrl: portal.config.server.publicUrl,
          host: 'fastify',
        },
        'Fastify host ready.'
      );
    }
  } catch (error) {
    // Configuration and extension errors expose controlled identifiers and diagnostics.
    // Arbitrary database/provider errors can contain credentials; retain lifecycle status only.
    log.error(
      {
        name: (error as { name?: unknown } | null)?.name,
        ...(error instanceof ConfigurationError || error instanceof ExtensionError ? { message: error.message } : {}),
        status: portal?.application.status(),
      },
      'Fastify startup or maintenance failed.'
    );
    try {
      await (host?.stop() ?? portal?.application.stop());
    } catch {
      log.error('Cleanup failed; resources remain owned until process exit.');
    }
    process.exit(1);
  }
}
