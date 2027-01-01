import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { createHash } from 'node:crypto';
import ts from 'typescript';
import { getResolutionPaths } from '../runtime-resolver.js';
import { hookSharedPackages } from './hook-shared-packages.js';

type PackageRequire = ReturnType<typeof createRequire>;

type HookCompilerOptions = {
  baseUrl: string;
  paths: Record<string, string[]>;
  typeRoots: string[];
};

function toPosixPath(value: string): string {
  return value.split(path.sep).join('/');
}

function resolvePackageDir(resolver: PackageRequire, request: string): string | null {
  try {
    return path.dirname(resolver.resolve(`${request}/package.json`));
  } catch {
    return null;
  }
}

function collectPathEntries(projectDir: string, entries: Array<string | null | undefined>): string[] {
  return entries
    .filter((entry): entry is string => Boolean(entry))
    .map(entry => toPosixPath(path.relative(projectDir, entry)))
    .filter((entry, index, all) => entry.length > 0 && all.indexOf(entry) === index);
}

function getHookCompilerOptions(projectDir: string, projectTsconfig: string): HookCompilerOptions {
  const anchors = [projectTsconfig, ...getResolutionPaths().map(directory => path.join(directory, 'package.json'))];
  const devToolsDirectory = path.resolve(import.meta.dirname, '..', '..');
  const devToolsRequire = createRequire(path.join(devToolsDirectory, 'package.json'));
  const localNodeTypes = path.join(projectDir, 'node_modules', '@types');
  const devToolsNodeTypes = path.join(devToolsDirectory, 'node_modules', '@types');
  const paths: Record<string, string[]> = {};
  const options = { module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext };
  const declarations = new Set<string>([ts.Extension.Dts, ts.Extension.Dcts, ts.Extension.Dmts]);
  const resolveType = (specifier: string, anchor: string) => {
    const result = ts.resolveModuleName(
      specifier,
      anchor,
      options,
      ts.sys,
      undefined,
      undefined,
      ts.ModuleKind.CommonJS
    );
    const entry = result.resolvedModule;
    return entry && declarations.has(entry.extension) ? entry.resolvedFileName : undefined;
  };

  for (const name of hookSharedPackages) {
    const lookups = anchors.map(anchor => {
      const directory = resolvePackageDir(createRequire(anchor), name);
      const exports: Record<string, { types?: unknown; require?: { types?: unknown } }> = directory
        ? (JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8')).exports ?? {})
        : {};
      return { anchor, directory, exports };
    });
    const subpaths = new Set(['.', ...lookups.flatMap(({ exports }) => Object.keys(exports))]);
    for (const subpath of subpaths) {
      if (subpath !== '.' && (!subpath.startsWith('./') || subpath === './package.json')) continue;
      const specifier = name + subpath.slice(1);
      const targets = lookups.map(({ anchor, directory, exports }) => {
        if (!subpath.includes('*')) return resolveType(specifier, anchor);
        const entry = exports[subpath];
        const types = entry?.require?.types ?? entry?.types;
        const target = Array.isArray(types) ? types[0] : types;
        return directory && typeof target === 'string' ? path.resolve(directory, target) : undefined;
      });
      const entries = collectPathEntries(projectDir, targets);
      if (entries.length) paths[specifier] = entries;
    }
  }

  return {
    baseUrl: '.',
    paths,
    typeRoots: [
      fs.existsSync(localNodeTypes) ? toPosixPath(path.relative(projectDir, localNodeTypes)) : null,
      fs.existsSync(devToolsNodeTypes) ? toPosixPath(path.relative(projectDir, devToolsNodeTypes)) : null,
      ...['@types/node', '@types/mocha', '@types/chai'].map(name => {
        const directory = resolvePackageDir(devToolsRequire, name);
        return directory ? toPosixPath(path.relative(projectDir, path.dirname(directory))) : null;
      }),
    ]
      .filter((entry): entry is string => Boolean(entry))
      .filter((entry, index, all) => all.indexOf(entry) === index),
  };
}

export function createHookCompilerOptions(projectPath: string): HookCompilerOptions {
  const projectDir = process.cwd();
  const projectTsconfig = path.resolve(projectDir, projectPath);

  return getHookCompilerOptions(projectDir, projectTsconfig);
}

export function createHookTsConfig(projectPath: string, incremental = false): string {
  const projectDir = process.cwd();
  const projectTsconfig = path.resolve(projectDir, projectPath);
  const compilerOptions = getHookCompilerOptions(projectDir, projectTsconfig);
  const tempRootDir = path.join(projectDir, '.tmp', 'redbox-dev-tools');

  fs.mkdirSync(tempRootDir, { recursive: true });

  // Keep the test overlay at a stable path for TypeScript's incremental cache.
  const tempDir = incremental
    ? path.join(tempRootDir, `test-${createHash('sha256').update(projectTsconfig).digest('hex').slice(0, 16)}`)
    : fs.mkdtempSync(path.join(tempRootDir, 'tsconfig-'));
  fs.mkdirSync(tempDir, { recursive: true });
  const tempTsconfigPath = path.join(tempDir, 'tsconfig.json');
  const { config, error } = ts.readConfigFile(projectTsconfig, ts.sys.readFile);
  if (error) throw new Error(ts.flattenDiagnosticMessageText(error.messageText, '\n'));
  const references = config.references?.map(({ path: reference }: { path: string }) => ({
    path: toPosixPath(path.relative(tempDir, path.resolve(path.dirname(projectTsconfig), reference))),
  }));
  const tempConfig = {
    extends: toPosixPath(path.relative(tempDir, projectTsconfig)),
    references,
    compilerOptions: {
      baseUrl: toPosixPath(path.relative(tempDir, projectDir)) || '.',
      paths: compilerOptions.paths,
      typeRoots: compilerOptions.typeRoots.map(entry =>
        toPosixPath(path.relative(tempDir, path.resolve(projectDir, entry)))
      ),
    },
  };

  const contents = JSON.stringify(tempConfig, null, 2) + '\n';
  if (!fs.existsSync(tempTsconfigPath) || fs.readFileSync(tempTsconfigPath, 'utf8') !== contents) {
    fs.writeFileSync(tempTsconfigPath, contents);
  }

  return tempTsconfigPath;
}

export function cleanupHookTsConfig(tempTsconfigPath: string): void {
  const tempDir = path.dirname(tempTsconfigPath);

  fs.rmSync(tempDir, { recursive: true, force: true });
}
