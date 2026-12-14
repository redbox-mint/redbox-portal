import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  ConfigurationError,
  isConfigurationObject,
  own,
  ownOptions,
  resolveStartupConfiguration,
  type ConfigurationLayer,
  type StartupConfigurationOptions,
} from './resolution';

async function load(file: unknown, source: string): Promise<ConfigurationLayer | undefined> {
  if (file === undefined) return;
  if (typeof file !== 'string' || !file.trim()) throw new ConfigurationError(source, 'root', 'invalid file');
  let values: unknown;
  try {
    const loaded: Record<string, unknown> = await import(pathToFileURL(path.resolve(file)).href);
    values = own(loaded, 'default', source);
  } catch {
    throw new ConfigurationError(source, 'root', 'cannot asynchronously load the selected configuration module');
  }
  if (!isConfigurationObject(values))
    throw new ConfigurationError(source, 'root', 'module must default-export configuration data');
  return { source, values };
}

/** Explicit v6 files; never scans generated config shims or executes legacy bootstrap. */
export async function loadStartupConfiguration<T extends Record<string, unknown>>(
  options: Omit<StartupConfigurationOptions<T>, 'application' | 'environment' | 'local'> & {
    readonly files?: { readonly application?: string; readonly environment?: string; readonly local?: string };
  }
): Promise<Readonly<T>> {
  options = ownOptions(options, 'startup');
  const application = await load(own(options.files ?? {}, 'application', 'files'), 'application file');
  const environment = await load(own(options.files ?? {}, 'environment', 'files'), 'selected environment file');
  const local = await load(own(options.files ?? {}, 'local', 'files'), 'local file');
  return resolveStartupConfiguration({ ...options, application, environment, local });
}
