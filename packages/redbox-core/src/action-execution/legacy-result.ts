import * as Effect from 'effect/Effect';
import * as Cause from 'effect/Cause';
import { isObservable, Observable, Subscriber } from 'rxjs';
import { ActionInterruptedFailure } from './failure';
import type { ActionExecutionDependencies } from './types';

/**
 * A mutable cell reporting whether the value a hook returned can genuinely be
 * cancelled. It is only known after the hook has been invoked, which is later
 * than the point where the action is described.
 */
export interface CancellationCell {
  value: boolean;
}

export interface LegacyEffectAdaptation {
  effect: Effect.Effect<unknown, unknown, never>;
  cooperativeCancellation: boolean;
}

/** Legacy Observable hooks are first-value: later emissions are ignored. */
function observableEffect(observable: Observable<unknown>): Effect.Effect<unknown, unknown, never> {
  return Effect.callback(resume => {
    // Construct the subscriber first so synchronous producers also see closed
    // immediately. Wait for subscribe to return (including its teardown).
    let subscribing = true;
    let result: Effect.Effect<unknown, unknown> | undefined;
    const settle = (effect: Effect.Effect<unknown, unknown>): void => {
      if (result) return;
      result = effect;
      try {
        subscriber.unsubscribe();
      } catch (error) {
        result = Effect.fail(error);
      }
      if (!subscribing) resume(result);
    };
    const subscriber = new Subscriber<unknown>({
      next: value => settle(Effect.succeed(value)),
      error: (error: unknown) => settle(Effect.fail(error)),
      complete: () => settle(Effect.fail(new Error('Observable hook completed without a value'))),
    });
    try {
      // A forwarding Observable may return a separate subscription. RxJS add
      // ignores self and immediately tears down additions after sync closure.
      subscriber.add(observable.subscribe(subscriber));
    } catch (error) {
      settle(Effect.fail(error));
      result = Effect.fail(error);
    }
    subscribing = false;
    if (result) resume(result);
    return Effect.sync(() => subscriber.unsubscribe());
  });
}

/**
 * There is deliberately no attempt to abort the Promise. Effect stops waiting
 * once the fiber is interrupted, but an opaque Promise side effect continues,
 * which is why Promise-backed hooks report non-cooperative cancellation.
 */
function promiseEffect(promise: PromiseLike<unknown>): Effect.Effect<unknown, unknown, never> {
  return Effect.tryPromise({ try: () => promise, catch: error => error });
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) {
    return false;
  }
  return typeof (value as PromiseLike<unknown>).then === 'function';
}

/** Adapt whatever a legacy hook returned to an Effect. */
export function adaptLegacyHookResult(value: unknown): LegacyEffectAdaptation {
  if (Effect.isEffect(value)) {
    return { effect: value as Effect.Effect<unknown, unknown, never>, cooperativeCancellation: false };
  }
  if (isObservable(value)) {
    return { effect: observableEffect(value), cooperativeCancellation: false };
  }
  if (isThenable(value)) {
    return { effect: promiseEffect(value), cooperativeCancellation: false };
  }
  return { effect: Effect.succeed(value), cooperativeCancellation: true };
}

/** Keep the inner execution independent of the deadline on the caller's wait. */
export async function settleLegacyHookResult(value: unknown): Promise<unknown> {
  const exit = await Effect.runPromiseExit(adaptLegacyHookResult(value).effect);
  if (exit._tag === 'Success') return exit.value;
  if (Cause.hasInterruptsOnly(exit.cause)) throw new ActionInterruptedFailure(false);
  const error = Cause.findErrorOption(exit.cause);
  throw error._tag === 'Some' ? error.value : Cause.squash(exit.cause);
}

export function legacyHookToEffect(
  invoke: () => unknown,
  cancellation: CancellationCell = { value: true },
  dependencies: Pick<ActionExecutionDependencies, 'runLegacyWork' | 'supervisor'> = {}
): Effect.Effect<unknown, unknown, never> {
  return Effect.suspend(() => {
    if (!dependencies.runLegacyWork) {
      // Sails can interrupt the subscription/fiber, but cannot guarantee that
      // any underlying I/O stopped. Do not authorize overlapping retries.
      const adaptation = adaptLegacyHookResult(invoke());
      cancellation.value = adaptation.cooperativeCancellation;
      return adaptation.effect;
    }

    // Admission itself may outlive the deadline, before invoke even runs.
    cancellation.value = false;
    const run = dependencies.runLegacyWork.bind(dependencies);
    return Effect.tryPromise({
      try: () => {
        // Register before entry, even if the hook starts shutdown synchronously.
        const work = Promise.withResolvers<unknown>();
        dependencies.supervisor?.track?.(work.promise);
        try {
          work.resolve(run(async () => settleLegacyHookResult(invoke())));
        } catch (error) {
          work.reject(error);
        }
        return work.promise;
      },
      catch: error => error,
    });
  });
}
