import { types } from 'node:util';
import { ConfigurationError } from '../../configuration/resolution';
import { ExtensionError } from '../../extensions/loading';

function diagnostic(error: unknown) {
  if (error && typeof error === 'object' && !types.isProxy(error)) {
    const identifier = (key: string) => {
      const value = Object.getOwnPropertyDescriptor(error, key)?.value;
      return typeof value === 'string' && value.length <= 160 && /^(?:@[\w.-]+\/)?[\w.-]{1,120}$/.test(value)
        ? value : '[redacted]';
    };
    const prototype = Object.getPrototypeOf(error);
    if (prototype === ConfigurationError.prototype)
      return { name: 'ConfigurationError', source: identifier('source'), path: identifier('path') };
    if (prototype === ExtensionError.prototype)
      return { name: 'ExtensionError', provider: identifier('provider') };
  }
  return { name: 'StartupError' };
}

export async function reportStartupFailure(
  error: unknown,
  log: (...args: unknown[]) => void,
  stop: () => Promise<void>
): Promise<void> {
  try {
    log(diagnostic(error), 'Express startup or maintenance failed.');
  } catch {
    // Diagnostics must never prevent the owner from stopping.
  }
  try {
    await stop();
  } catch {
    try {
      log('Cleanup failed; resources remain owned until process exit.');
    } catch {
      // The entry point must still exit unsuccessfully.
    }
  }
}
