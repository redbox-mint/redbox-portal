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

type HookPackage = {
  [section in keyof typeof allowedSharedHookDeps]?: Record<string, string>;
} & Record<string, unknown>;

export function readPackageJson(pkgPath: string): HookPackage {
  return JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
}

function writePackageJson(pkgPath: string, pkg: HookPackage): void {
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
}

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

  for (const section of Object.keys(allowedSharedHookDeps) as Array<keyof typeof allowedSharedHookDeps>) {
    for (const depName of Object.keys(nextPkg[section] ?? {})) {
      if (isForbiddenSharedHookDep(section, depName)) {
        delete nextPkg[section][depName];
      }
    }
  }

  for (const depName of forbiddenHookDeps) {
    delete nextPkg.dependencies[depName];
    delete nextPkg.devDependencies[depName];
    delete nextPkg.peerDependencies[depName];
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

export function findForbiddenHookDeps(pkg: HookPackage): string[] {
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
      if (deps[depName] != null) {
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
  writePackageJson(manifest, migrateHookDependencyContract(readPackageJson(manifest), coreVersion));
}
