import type { ILogger } from '@researchdatabox/sails-ng-common';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import { randomUUID } from 'node:crypto';
import { createActionExecutionSupervisor, type ActionExecutionOperation } from '../action-execution';
import { RBValidationError } from '../model/RBValidationError';
import {
  RecordHookCoordinator,
  type RecordHookResolver,
  validateRecordHookConfiguration,
} from '../services/record-hooks/coordinator';

export interface RecordHookExecutionInput {
  log: ILogger;
  resolveHook(name: string): unknown;
  runAcceptedWork?<T>(operation: () => Promise<T>): Promise<T>;
  retainFollowup?(work: Promise<void>): Promise<void>;
}

function invalidConfiguration(cause?: unknown): RBValidationError {
  return new RBValidationError({
    message: 'Invalid record hook configuration.',
    options: { cause },
    displayErrors: [{ title: '@record-save-invalid-hook-configuration', code: 'invalid-hook-configuration' }],
  });
}

/** Named declarations and outstanding work belong to a single application. */
export class RecordHookExecution {
  private readonly supervisor = createActionExecutionSupervisor();
  private readonly cache = new WeakMap<object, { name: string; fn: ReturnType<RecordHookResolver> }>();

  constructor(private readonly input: RecordHookExecutionInput) {}

  private readonly resolveHook: RecordHookResolver = hook => {
    if (!hook || typeof hook !== 'object') throw invalidConfiguration();
    const name: unknown = Object.getOwnPropertyDescriptor(hook, 'function')?.value;
    const cached = this.cache.get(hook);
    if (cached && cached.name === name) return cached.fn;
    this.cache.delete(hook);
    if (typeof name !== 'string' || !name.trim()) throw invalidConfiguration();

    let provider: unknown;
    try {
      provider = this.input.resolveHook(name);
    } catch (error) {
      throw invalidConfiguration(error);
    }
    if (typeof provider !== 'function') throw invalidConfiguration();
    const fn = provider as ReturnType<RecordHookResolver>;
    this.cache.set(hook, { name, fn });
    return fn;
  };

  validate(recordType: unknown, modes: readonly string[]): void {
    try {
      validateRecordHookConfiguration(recordType, modes, this.resolveHook, 'named');
    } catch (error) {
      if (RBValidationError.isRBValidationError(error)) throw error;
      throw invalidConfiguration(error);
    }
  }

  coordinator(
    operation: ActionExecutionOperation,
    normalizeRecord?: (record: Record<string, unknown>) => Record<string, unknown>
  ): RecordHookCoordinator {
    const input = this.input;
    return new RecordHookCoordinator({
      operation,
      normalizeRecord,
      resolveHook: this.resolveHook,
      resolutionMode: 'named',
      dependencies: {
        uuid: randomUUID,
        // Always use the owned adapter, even without an external admission scope.
        runLegacyWork: work => {
          // A getter may select a different persistence owner on the next attempt.
          const admit = input.runAcceptedWork;
          return admit ? admit.bind(input)(work) : work();
        },
        logger: {
          debug: (message, fields) => input.log.debug(`RecordsService::${message}`, fields),
          info: (message, fields) => input.log.info(`RecordsService::${message}`, fields),
          warn: (message, fields) => input.log.warn(`RecordsService::${message}`, fields),
          error: (message, fields) => input.log.error(`RecordsService::${message}`, fields),
        },
        supervisor: {
          ...this.supervisor,
          track: work => this.observe(work),
          register: fiber => {
            this.supervisor.register(fiber);
            // Detached completion can enqueue an audit after the hook settles.
            this.observe(Effect.runPromise(Fiber.await(fiber)));
          },
        },
      },
    });
  }

  retainFollowup(work: Promise<void>): Promise<void> {
    return this.observe(work);
  }

  private observe(work: Promise<unknown>): Promise<void> {
    // The executor still receives the original result. External bookkeeping
    // can neither shorten local ownership nor replace an operation failure.
    const observed = work.then(() => undefined, () => undefined);
    this.supervisor.track(observed);
    try {
      // Only an accepted request can transfer responsibility for waiting.
      return this.input.retainFollowup?.(observed).catch(() => observed) ?? observed;
    } catch {
      return observed;
    }
  }

  drain(): Promise<void> {
    return this.supervisor.drain();
  }

  close(): Promise<void> {
    return this.drain();
  }
}
