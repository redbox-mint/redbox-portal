import path from 'node:path';

const buildDirectory = path.resolve(import.meta.dirname, '../../..');

// Tests load compiled modules but inspect authored files and run the original
// shell and CommonJS fixtures from their source directories.
export function sourceDirectory(directory: string): string {
  if (path.basename(buildDirectory) !== 'dist-test') return directory;
  const compiledPackage = path.join(buildDirectory, 'redbox-core');
  return path.resolve(buildDirectory, '..', path.relative(compiledPackage, directory));
}

export function sourcePath(directory: string, ...segments: string[]): string {
  return path.resolve(sourceDirectory(directory), ...segments);
}
