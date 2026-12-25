import { consoleLogger, type ILogger, logAtLevel } from '@researchdatabox/sails-ng-common';
export abstract class CoreBase {
  protected _exportedMethods: string[] = [];
  protected abstract _loggerNamespaceSuffix: string;
  constructor(private readonly _serviceLogger: ILogger = consoleLogger) {}

  protected get logger(): ILogger {
    return this._serviceLogger;
  }

  protected logAtLevel(level: string, ...args: unknown[]): void {
    try {
      logAtLevel(this.logger, level, ...args);
    } catch {
      // Logger lookup and transports must not interrupt lifecycle or service work.
    }
  }
}
