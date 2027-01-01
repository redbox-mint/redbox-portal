import { createRequire } from 'node:module';
import path from 'path';

const require = createRequire(import.meta.url);

export function getResolutionPaths(project = process.cwd()): string[] {
  const paths: string[] = [];

  try {
    const redboxCorePackageJson = require.resolve('@researchdatabox/redbox-core/package.json');
    paths.push(path.dirname(redboxCorePackageJson));
  } catch (_error) {}

  paths.push(import.meta.dirname);
  paths.push(project);

  return paths;
}

export function resolveFromRedboxContract(request: string): string {
  return require.resolve(request, { paths: getResolutionPaths() });
}

export function requireFromRedboxContract<T = unknown>(request: string): T {
  return require(resolveFromRedboxContract(request)) as T;
}
