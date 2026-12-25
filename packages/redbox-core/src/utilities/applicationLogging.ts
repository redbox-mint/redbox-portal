import { createNamespaceLogger, log, type ApplicationLogLevel, type LogConfig } from '../config/log.config';

type NamespaceLevels = Readonly<Record<string, ApplicationLogLevel | undefined>>;

/** Read this application's current overrides each time it creates a child logger. */
export function applicationLogging(readLevels: () => NamespaceLevels | undefined): LogConfig {
  return {
    ...log,
    requestChronicle: { ...log.requestChronicle },
    createNamespaceLogger(name, parent, prefix, level) {
      const levels = level === undefined ? readLevels() : undefined;
      const configured = levels && Object.prototype.hasOwnProperty.call(levels, name) ? levels[name] : undefined;
      return createNamespaceLogger(name, parent, prefix, level ?? configured);
    },
  };
}
