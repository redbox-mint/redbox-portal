import { createHash } from 'node:crypto';
import * as fs from 'fs';
import * as path from 'path';
import Handlebars from 'handlebars';


export interface HookArchetypeOptions {
  cwd: string;
  packageName: string;
  description?: string;
  force?: boolean;
  recordStarter?: boolean;
  templateName?: string;
  coreVersion?: string;
  hookName?: string;
}

export interface HookArchetypeResult {
  created: string[];
  skipped: string[];
}

type HookTemplateContext = {
  packageName: string;
  hookName: string;
  dockerStage: string;
  bucketName: string;
  routeSegment: string;
  hookShortName: string;
  hookPascalName: string;
  description: string;
  integrationDirName: string;
  redboxCoreVersion: string;
  redboxDevToolsVersion: string;
};

type PackageJson = {
  version?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
};

const handlebars = Handlebars.create();

handlebars.registerHelper('json', (value: unknown) => JSON.stringify(value));

function toPascalCase(value: string): string {
  return value
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');
}

export function normalizePackageName(value: string): string {
  const name = value.trim();
  if (/^(?:@|sails-hook-|redbox-hook-)/.test(name)) {
    if (name.length > 214 || !/^(?:@[a-z0-9._-]+\/)?[a-z0-9_-][a-z0-9._-]*$/.test(name)) {
      throw new Error('Invalid hook package name');
    }
    return name;
  }
  return 'redbox-hook-' + name.toLowerCase().replace(/[^a-z0-9-_]/g, '-');
}

export function deploymentIdentifiers(packageName: string) {
  const slug = packageName.replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'hook';
  // Keep common names readable. Distinguish scopes, punctuation and truncated names.
  const hash = createHash('sha256').update(packageName).digest('hex').slice(0, 12);
  const id = slug === packageName && slug.length <= 42 && !/-[0-9a-f]{12}$/.test(slug)
    ? slug : slug.slice(0, 29).replace(/-+$/, '') + '-' + hash;
  // Only canonical redbox-hook names can use an unhashed short route.
  // Reserve hash suffixes above so a literal package cannot mimic one.
  const short = id.replace(/^redbox-hook-/, '');
  const routeSegment = packageName.startsWith('redbox-hook-') && short
    ? short : id === packageName ? id.slice(0, 29) + '-' + hash : id;
  return {
    dockerStage: /^[a-z]/.test(id) ? id : 'hook-' + id,
    bucketName: 'test-aws-' + id + '-attachments',
    routeSegment,
  };
}

function getPackageRoot(): string {
  return path.resolve(__dirname, '..', '..');
}

function getTemplateRoot(templateName: string): string {
  return path.join(getPackageRoot(), 'templates', 'hook-archetype', templateName);
}

function walkTemplateFiles(dir: string): string[] {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files: string[] = [];

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...walkTemplateFiles(fullPath));
    } else if (entry.isFile()) {
      files.push(fullPath);
    }
  }

  return files;
}

function renderTemplate(sourcePath: string, context: HookTemplateContext): string {
  const templateSource = fs.readFileSync(sourcePath, 'utf8');
  const template = handlebars.compile(templateSource, { noEscape: true });
  return template(context);
}

function toOutputRelativePath(templateRoot: string, filePath: string): string {
  const relativePath = path.relative(templateRoot, filePath);
  return relativePath.endsWith('.hbs')
    ? relativePath.slice(0, -4)
    : relativePath;
}

function shouldMarkExecutable(relativePath: string): boolean {
  return relativePath.endsWith('.sh');
}

function readPackageJson(packageJsonPath: string): PackageJson {
  return JSON.parse(fs.readFileSync(packageJsonPath, 'utf8')) as PackageJson;
}

function tryReadPackageJson(packageJsonPath: string): PackageJson | undefined {
  return fs.existsSync(packageJsonPath)
    ? readPackageJson(packageJsonPath)
    : undefined;
}

function getScopedPackageName(packageName: string): string {
  return `@researchdatabox/${packageName}`;
}

function readOwnPackageVersion(packageRoot: string): string {
  const packageJson = tryReadPackageJson(path.join(packageRoot, 'package.json'));

  if (!packageJson?.version) {
    throw new Error('Could not determine version for @researchdatabox/redbox-dev-tools');
  }

  return packageJson.version;
}

function tryReadInstalledPackageVersion(packageRoot: string, packageName: string): string | undefined {
  const packageJsonPath = path.join(packageRoot, 'node_modules', ...getScopedPackageName(packageName).split('/'), 'package.json');
  return tryReadPackageJson(packageJsonPath)?.version;
}

function isReusableDependencySpecifier(versionSpecifier: string): boolean {
  return !/^(file:|workspace:|link:|portal:)/.test(versionSpecifier);
}

function readDeclaredDependencyVersion(packageRoot: string, packageName: string): string | undefined {
  const packageJson = tryReadPackageJson(path.join(packageRoot, 'package.json'));
  const dependencyName = getScopedPackageName(packageName);
  const versionSpecifier = packageJson?.dependencies?.[dependencyName]
    ?? packageJson?.peerDependencies?.[dependencyName]
    ?? packageJson?.devDependencies?.[dependencyName];

  return versionSpecifier && isReusableDependencySpecifier(versionSpecifier)
    ? versionSpecifier
    : undefined;
}

function readDependencyPackageVersion(packageRoot: string, packageName: string): string {
  const installedVersion = tryReadInstalledPackageVersion(packageRoot, packageName);

  if (installedVersion) {
    return installedVersion;
  }

  const siblingPackageJson = tryReadPackageJson(path.join(packageRoot, '..', packageName, 'package.json'));

  if (siblingPackageJson?.version) {
    return siblingPackageJson.version;
  }

  const declaredVersion = readDeclaredDependencyVersion(packageRoot, packageName);

  if (declaredVersion) {
    return declaredVersion;
  }

  throw new Error(`Could not determine version for ${getScopedPackageName(packageName)}`);
}

const numericIdentifier = '(?:0|[1-9][0-9]*)';
const prereleaseIdentifier = `(?:${numericIdentifier}|[0-9]*[A-Za-z-][0-9A-Za-z-]*)`;
const exactVersion = new RegExp(
  `^${numericIdentifier}[.]${numericIdentifier}[.]${numericIdentifier}` +
  `(?:-${prereleaseIdentifier}(?:[.]${prereleaseIdentifier})*)?` +
  '(?:[+][0-9A-Za-z-]+(?:[.][0-9A-Za-z-]+)*)?$',
);

export function isExactVersion(version: string): boolean {
  return exactVersion.test(version);
}

export function resolveHookVersions(coreVersion?: string) {
  const packageRoot = getPackageRoot();
  const versions = {
    redboxCoreVersion: coreVersion ?? readDependencyPackageVersion(packageRoot, 'redbox-core'),
    redboxDevToolsVersion: readOwnPackageVersion(packageRoot),
  };
  for (const [name, version] of Object.entries(versions)) {
    if (!isExactVersion(version)) {
      throw new Error(`Expected an exact version for ${name}, got ${version}`);
    }
  }
  return versions;
}

// Match Sails moduleloader's fallback when no explicit hook identity is set.
export function implicitHookName(identity: string) {
  return identity.replace(/^(@.+?[\/\\])?(sails-hook-)?/, '');
}

function buildTemplateContext(options: HookArchetypeOptions): HookTemplateContext {
  const packageName = normalizePackageName(options.packageName);
  const versions = resolveHookVersions(options.coreVersion);
  if (['0.0.0', '0.0.1-beta.9022'].includes(versions.redboxCoreVersion)) {
    throw new Error('Placeholder redbox-core version. Supply --core-version with an exact published version.');
  }
  const identifiers = deploymentIdentifiers(packageName);
  const hookShortName = identifiers.routeSegment;
  const hookPascalName = toPascalCase(hookShortName);

  return {
    packageName,
    hookShortName,
    hookPascalName,
    description: options.description ?? `ReDBox hook for ${hookPascalName}`,
    integrationDirName: `hook-${hookShortName}`,
    hookName: options.hookName || implicitHookName(packageName),
    ...identifiers,
    ...versions,
  };
}

export function renderArchetype(options: HookArchetypeOptions) {
  const templateName = options.templateName ?? 'standard';
  const templateRoot = getTemplateRoot(templateName);

  if (!fs.existsSync(templateRoot)) {
    throw new Error(`Unknown hook archetype template: ${templateName}`);
  }

  const context = buildTemplateContext(options);
  const templateFiles = walkTemplateFiles(templateRoot);
  return new Map(templateFiles.map(file => [
    toOutputRelativePath(templateRoot, file),
    file.endsWith('.hbs') ? Buffer.from(renderTemplate(file, context)) : fs.readFileSync(file),
  ]));
}

export const starterFile = '.redbox-starter.json';

export function starterHashes(files: Map<string, Buffer>) {
  return Object.fromEntries(Array.from(files, ([file, bytes]) =>
    [file, createHash('sha256').update(bytes).digest('hex')]));
}

export function generateHookArchetype(options: HookArchetypeOptions): HookArchetypeResult {
  const files = renderArchetype(options);
  const created: string[] = [];
  const skipped: string[] = [];
  if (options.recordStarter) {
    files.set(starterFile, Buffer.from(JSON.stringify({
      ...resolveHookVersions(options.coreVersion), files: starterHashes(files),
    }, null, 2) + '\n'));
  }
  for (const [relativePath, bytes] of files) {
    const outputPath = path.join(options.cwd, relativePath);
    if (fs.existsSync(outputPath) && !options.force) {
      skipped.push(relativePath);
      continue;
    }
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, bytes, { flag: options.force ? 'w' : 'wx' });

    if (shouldMarkExecutable(relativePath)) {
      fs.chmodSync(outputPath, 0o755);
    }

    created.push(relativePath);
  }

  return { created, skipped };
}
