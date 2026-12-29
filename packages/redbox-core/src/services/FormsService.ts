export * from '../forms/Forms';
export * as Services from '../forms/Forms';
import _ from 'lodash';
import * as path from 'node:path';
import type { FormsInput } from '../forms/Forms';

export function loadFormRegistry(
  config: { appPath?: string; appmode?: { refreshConfiguredDefinitions?: boolean } },
  logger: FormsInput['log'],
): Record<string, unknown> {
  const appPath = config.appPath ?? process.cwd();
  try {
    logger.verbose(
      `Attempting to load form config registry from file system at path: ${appPath}/api/form-config`,
    );
    const registryModule = require(path.join(appPath, 'api', 'form-config')) as { forms?: unknown };
    const forms = registryModule?.forms;
    if (!_.isPlainObject(forms)) throw new Error('the registry must export a `forms` object.');
    return forms as Record<string, unknown>;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // Refresh reconciles stored forms against this registry; an empty fallback
    // would keep stale stored forms (and their missing write policies) in force.
    if (config.appmode?.refreshConfiguredDefinitions) {
      throw new Error(`Unable to load form-config registry for definition refresh: ${message}`);
    }
    logger.warn(`Unable to load form-config registry: ${message}`);
    return {};
  }
}
