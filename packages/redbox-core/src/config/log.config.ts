/**
 * Built-in Log Configuration
 *
 * Configure the log level for your app, as well as the transport.
 *
 * Using pino for namespace logging and different formats to different transports.
 */

import * as _ from 'lodash';
const pino = require('pino');
import type { Logger, LoggerOptions, DestinationStream } from 'pino';
import { AvailableLogLevels, ILogger, isLogger } from '@researchdatabox/sails-ng-common';
import { isPinoLogger, rememberPinoLoggerDestination } from '../utilities/PinoLoggerUtils';
import { defaultRequestChronicleSettings, RequestChronicleSettings } from '../utilities/RequestChronicleSettings';
import { cachePersistenceFailureForLog } from '../persistence/cache/errors';

export { isPinoLogger } from '../utilities/PinoLoggerUtils';

/**
 * The application log levels.
 * Retained for compatibility; equivalent to {@link AvailableLogLevels}.
 */
export type ApplicationLogLevel = AvailableLogLevels;
export type SailsLogLevel = ApplicationLogLevel;

const initialLogLevel = 'verbose' as const;

/**
 * Pino level values for the application log levels that pino does not provide.
 * Pino provides fatal (60), error (50), warn (40), info (30), debug (20), trace (10), and silent.
 */
const customLevelBlank = 69;
const customLevelMap: Record<'blank' | 'crit' | 'log' | 'verbose' | 'silly', number> = {
  blank: customLevelBlank,
  crit: 59,
  log: 29,
  verbose: 19,
  silly: 9,
};

export interface LogConfig {
  custom: ILogger; // Use ILogger instead of custom interface
  inspect: boolean;
  level: ApplicationLogLevel;
  customLogger: ILogger;
  createNamespaceLogger: typeof createNamespaceLogger;
  createPinoLogger: typeof createPinoLogger;
  /**
   * Retention settings for the request chronicle event logged at the end of each HTTP request.
   * See the 'Request Chronicle Logging' wiki page.
   */
  requestChronicle?: Partial<RequestChronicleSettings>;
}

/** The default transport is shipped as CommonJS so Pino workers can load it without a TypeScript loader. */
export const logfmtTransportTarget = require.resolve('../../logfmt-transport.cjs');
/** The options for the default logfmt transport. */
export const logfmtTransportOptions = Object.freeze({
  formatTime: true,
  flattenNestedObjects: true,
  convertToSnakeCase: true,
});

/**
 * Create a pino logger, using an optional log level and an optional destination.
 */
function createPinoLogger(level?: AvailableLogLevels, destination?: DestinationStream): ILogger & Logger {
  const options: LoggerOptions = {
    formatters: {
      level: (label: string) => ({ level: label }),
    },
    customLevels: customLevelMap,
    level: level ?? initialLogLevel,
    serializers: {
      // Startup diagnostics can include the original cache error.
      err: error => cachePersistenceFailureForLog(error) ?? pino.stdSerializers.err(error),
    },
    hooks: {
      logMethod(inputArgs: unknown[], method: (...args: unknown[]) => void, level: number) {
        if (level === customLevelBlank) {
          return;
        } else if (inputArgs.length === 1) {
          return method.apply(this, inputArgs);
        } else if (inputArgs.length >= 2 && _.isString(inputArgs[0]) && !_.isString(inputArgs[1])) {
          const arg1 = (inputArgs as unknown[]).shift();
          const arg2 = (inputArgs as unknown[]).shift();
          return method.apply(this, [arg2, arg1, ...inputArgs]);
        } else if (inputArgs.length > 1 && _.isString(inputArgs[0])) {
          const arg1 = (inputArgs as unknown[]).shift();
          const arg2 = (inputArgs as unknown[]).shift();
          return method.apply(this, [arg2, arg1, ...inputArgs]);
        } else {
          return method.apply(this, inputArgs);
        }
      },
    },
  };

  // Retain the concrete, public destination for optional Fastify observation.
  // No listeners, wrapping, recovery or logger settings change for Express.
  const stream =
    destination ||
    pino.transport({
      target: logfmtTransportTarget,
      options: { ...logfmtTransportOptions },
    });
  const logger: Logger = pino(options, stream);

  if (!isLogger(logger)) {
    throw new Error(`Pino logger does not have all the log level functions expected.`);
  }
  rememberPinoLoggerDestination(logger, stream);
  return logger;
}

/**
 * Create a namespaced logger using the pino 'childlogger' feature.
 */
export function createNamespaceLogger(
  name: string,
  parentLogger: ILogger,
  prefix?: string,
  level?: AvailableLogLevels
): ILogger & Logger {
  if (!name) {
    throw new Error('Must provide a logger name.');
  }
  if (!isPinoLogger(parentLogger)) {
    throw new Error(
      `Expected parentLogger to be a pino logger with a 'child' function, but got ${typeof parentLogger}.`
    );
  }

  const bindings = { name: name };
  const options: Record<string, unknown> = {};

  if (level != null) {
    options['level'] = level;
  }
  if (prefix) {
    options['msgPrefix'] = prefix;
  }

  const namespaceLogger = parentLogger.child(bindings, options);

  if (!isLogger(namespaceLogger)) {
    throw new Error(`Pino namespace logger does not have the expected log level functions.`);
  }
  return namespaceLogger;
}

const customLogger = createPinoLogger(initialLogLevel);

export const log: LogConfig = {
  custom: customLogger,
  inspect: false,
  level: initialLogLevel,
  customLogger: customLogger,
  createNamespaceLogger,
  createPinoLogger: createPinoLogger,
  requestChronicle: { ...defaultRequestChronicleSettings },
};

/** Resolve once per service construction using the owning application's logging configuration. */
export function createServiceLogger(
  name: string,
  config: Pick<LogConfig, 'createNamespaceLogger' | 'customLogger'>,
  fallback: ILogger
): ILogger {
  try {
    const parent = config.customLogger;
    if (!isPinoLogger(parent)) return fallback;
    return config.createNamespaceLogger(name, parent);
  } catch (error) {
    try {
      fallback.warn(`Could not create namespace logger '${name}', using the default logger.`, error);
    } catch {
      // A failed warning must not prevent fallback.
    }
    return fallback;
  }
}
