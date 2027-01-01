import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { getResolutionPaths } from '../dist/runtime-resolver.js';
import { hookSharedPackages } from '../dist/utils/hook-shared-packages.js';

const project = process.env.REDBOX_HOOK_TEST_ROOT;
if (!project || !path.isAbsolute(project)) throw new Error('The hook test resolver needs an absolute project root');
const anchors = getResolutionPaths(project).map(directory => pathToFileURL(path.join(directory, 'package.json')).href);

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (
        error.code !== 'ERR_MODULE_NOT_FOUND' ||
        !context.conditions.includes('import') ||
        !context.parentURL?.startsWith('file:') ||
        !hookSharedPackages.some(name => specifier === name || specifier.startsWith(name + '/'))
      )
        throw error;

      const parent = path.relative(project, fileURLToPath(context.parentURL));
      const parts = parent.split(path.sep);
      if (path.isAbsolute(parent) || parts[0] === '..' || parts.includes('node_modules')) throw error;

      for (const parentURL of anchors) {
        try {
          return nextResolve(specifier, { ...context, parentURL });
        } catch (failure) {
          if (failure.code !== 'ERR_MODULE_NOT_FOUND' && failure.code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED')
            throw failure;
        }
      }
      throw error;
    }
  },
});
