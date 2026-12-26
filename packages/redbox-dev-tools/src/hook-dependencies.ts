import { readPackageJson, type PackageJson as HookPackage } from './package-json';
export { readPackageJson } from './package-json';
import * as fs from 'fs';
import * as path from 'path';
import { isExactVersion, resolveHookVersions } from './templates/hook-archetype';

// List of dependencies that are common in our legacy hooks but should not be in modern hook packages as they are supplied by redbox-core
const forbiddenHookDeps = ['axios', 'rxjs', 'lodash', 'mocha', 'chai', 'ts-node', 'typescript'];
const allowedSharedHookDeps: Record<'dependencies' | 'devDependencies' | 'peerDependencies', Set<string>> = {
  dependencies: new Set<string>(),
  devDependencies: new Set(['@researchdatabox/redbox-core', '@researchdatabox/redbox-dev-tools']),
  peerDependencies: new Set(['@researchdatabox/redbox-core']),
};

function isForbiddenSharedHookDep(section: keyof typeof allowedSharedHookDeps, depName: string): boolean {
  if (!depName.startsWith('@researchdatabox/')) {
    return false;
  }

  return !allowedSharedHookDeps[section].has(depName);
}

export function migrateHookDependencyContract(pkg: HookPackage, coreVersion?: string): HookPackage {
  const nextPkg = {
    ...pkg,
    dependencies: { ...pkg.dependencies },
    devDependencies: { ...pkg.devDependencies },
    peerDependencies: { ...pkg.peerDependencies },
  };

  for (const finding of findForbiddenHookDeps(pkg, true)) {
    const dot = finding.indexOf('.');
    const section = finding.slice(0, dot) as keyof typeof allowedSharedHookDeps;
    delete nextPkg[section][finding.slice(dot + 1)];
  }

  const { redboxCoreVersion, redboxDevToolsVersion } = resolveHookVersions(coreVersion);
  const core = '@researchdatabox/redbox-core';
  const tools = '@researchdatabox/redbox-dev-tools';
  if (!isExactVersion(nextPkg.peerDependencies[core])) {
    nextPkg.peerDependencies[core] = redboxCoreVersion;
  }
  if (!isExactVersion(nextPkg.devDependencies[core])) {
    nextPkg.devDependencies[core] = nextPkg.peerDependencies[core];
  }
  if (!isExactVersion(nextPkg.devDependencies[tools])) {
    nextPkg.devDependencies[tools] = redboxDevToolsVersion;
  }

  return nextPkg;
}

export function findForbiddenHookDeps(pkg: HookPackage, includeNull = false): string[] {
  const sections = ['dependencies', 'devDependencies', 'peerDependencies'] as const;
  const findings: string[] = [];

  for (const section of sections) {
    const deps = pkg[section] ?? {};

    for (const depName of Object.keys(deps)) {
      if (isForbiddenSharedHookDep(section, depName)) {
        findings.push(`${section}.${depName}`);
      }
    }

    for (const depName of forbiddenHookDeps) {
      if (includeNull ? Object.hasOwn(deps, depName) : deps[depName] != null) {
        findings.push(`${section}.${depName}`);
      }
    }
  }

  return findings;
}

export function checkHookDependencies(target: string): string[] {
  return findForbiddenHookDeps(readPackageJson(path.join(target, 'package.json')));
}

export function migrateHookDependencies(target: string, coreVersion?: string): void {
  const manifest = path.join(target, 'package.json');
  const pkg = migrateHookDependencyContract(readPackageJson(manifest), coreVersion);
  fs.writeFileSync(manifest, JSON.stringify(pkg, null, 2) + '\n');
}
