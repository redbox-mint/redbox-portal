import * as fs from 'node:fs';

export type PackageJson = {
  version?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
} & Record<string, unknown>;

export function readPackageJson(pkgPath: string): PackageJson {
  return JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
}
