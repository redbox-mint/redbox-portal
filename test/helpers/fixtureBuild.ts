import path from 'node:path';

// These integration fixtures exercise the same production build as the host.
const packages = path.resolve(__dirname, '../../../../packages');

export function fixtureBuild(workspace: string, file: string): unknown {
  return require(path.join(packages, workspace, 'dist', file));
}
