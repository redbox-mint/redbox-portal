import { availableLogLevels, consoleLogger, type ILogger, isLogger, logAtLevel } from '@researchdatabox/sails-ng-common';
import { isPinoLogger } from './utilities/PinoLoggerUtils';

export abstract class CoreBase {
  /**
   * Exported methods. Must be overridden by the child to add custom methods.
   */
  protected _exportedMethods: string[] = [];

  private _logger?: ILogger = undefined;

  private _namespaceLoggerFailed = false;

  protected abstract _loggerNamespaceSuffix: string;

  private readonly hasInjectedLogger: boolean;

  /** An injected logger selects synchronous construction. The caller owns initialization. */
  constructor(logger?: ILogger) {
    // Legacy JavaScript subclasses may forward unrelated constructor arguments.
    // isLogger accepts objects only. Callable loggers must implement the same full contract.
    this.hasInjectedLogger = typeof logger === 'function'
      ? availableLogLevels.every(level => typeof logger[level] === 'function')
      : isLogger(logger);
    if (this.hasInjectedLogger) {
      this._logger = logger;
      return;
    }
    this.processDynamicImports().then(() => {
      this.logAtLevel('verbose', 'Dynamic imports imported');
      this.onDynamicImportsCompleted();
    });
  }

  /**
   * Function that allows async dynamic imports of modules (such as ECMAScript modules).
   * Called in the constructor and intended to be overridden in sub class to allow imports.
   */
  protected async processDynamicImports(): Promise<void> {
    // Override in sub class as needed
  }

  /**
   * Function that is called during the construction of the Controller after the dynamic imports are completed.
   * Intended to be overridden in the sub class
   */
  protected onDynamicImportsCompleted(): void {
    // Override in sub class as needed
  }

  /**
   * Registers a Sails hook handler if Sails is available.
   * @protected
   */
  protected registerSailsHook(
    action: 'on',
    eventName: string,
    handler: (...args: unknown[]) => void | Promise<void>
  ): boolean;
  protected registerSailsHook(
    action: 'after',
    eventName: string | string[],
    handler: (...args: unknown[]) => void | Promise<void>
  ): boolean;
  protected registerSailsHook(
    action: 'on' | 'after',
    eventName: string | string[],
    handler: (...args: unknown[]) => void | Promise<void>
  ): boolean {
    if (this.hasInjectedLogger) return false;
    if (typeof sails === 'undefined') {
      this.logAtLevel(
        'warn',
        `Sails is undefined so did not register hook action ${action} eventName ${eventName} handler ${handler}`
      );
      return false;
    }
    if (action === 'on') {
      if (typeof sails.on !== 'function') {
        this.logAtLevel(
          'warn',
          `Sails.on is not a function so did not register hook action ${action} eventName ${eventName} handler ${handler}`
        );
        return false;
      }
      sails.on(eventName as string, handler);
      return true;
    }
    if (typeof sails.after !== 'function') {
      this.logAtLevel(
        'warn',
        `Sails.after is not a function so did not register hook action ${action} eventName ${eventName} handler ${handler}`
      );
      return false;
    }
    sails.after(eventName, handler);
    return true;
  }

  /**
   * Get a namespaced logger for this class.
   * Uses the class constructor name as the namespace.
   * Falls back to sails.log or console logger if pino namespaced logging is not available.
   * @protected
   */
  protected get logger(): ILogger {
    // Check logger in preference order.

    if (this._logger !== undefined) {
      // Injected and successfully created namespace loggers are stable per instance.
      return this._logger;
    }

    const logConfig = typeof sails !== 'undefined' ? sails?.config?.log : undefined;
    if (
      !this._namespaceLoggerFailed &&
      typeof logConfig?.createNamespaceLogger === 'function' &&
      isPinoLogger(logConfig?.customLogger)
    ) {
      // Create and store a pino namespace logger.
      const serviceName = this.constructor.name + this._loggerNamespaceSuffix;
      try {
        this._logger = logConfig.createNamespaceLogger(serviceName, logConfig.customLogger);
        return this._logger;
      } catch (error) {
        // Don't let a misconfigured logger break the class; use the fallback logger instead.
        this._namespaceLoggerFailed = true;
        try {
          sails.log?.warn(`Could not create namespace logger '${serviceName}', using the default logger.`, error);
        } catch {
          // A failed warning must not prevent fallback.
        }
      }
    }

    if (typeof sails !== 'undefined' && sails?.log !== undefined) {
      // Use sails.log without storing it - once the app has loaded the namespace config should be available.
      return sails.log;
    }

    // Console logger as fallback for when sails is not defined (e.g. during shim generation).
    // Don't store it - once the app has loaded the namespace config should be available.
    return consoleLogger;
  }

  /**
   * Log at a particular level.
   * This allows specifying the level in config so it can be changed.
   * @param level Log level.
   * @param args Log message.
   * @protected
   */
  protected logAtLevel(level: string, ...args: unknown[]): void {
    try {
      logAtLevel(this.logger, level, ...args);
    } catch {
      // Logger lookup and transports must not interrupt lifecycle or service work.
    }
  }
}
