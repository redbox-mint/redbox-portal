import { randomUUID } from 'node:crypto';
import { Command } from 'commander';
import { z } from 'zod';
import fs from "fs";
import * as path from 'path';

// Keep runtime bootstrap and its console output out of static commands.
function migrationRuntime() {
  const core: typeof import('@researchdatabox/redbox-core') = require('@researchdatabox/redbox-core');
  const { consoleLogger }: typeof import('@researchdatabox/sails-ng-common') = require('@researchdatabox/sails-ng-common');
  return { core, migrationLogger: consoleLogger };
}

// Dry runs and new output trees may have several missing parent directories.
function canonicalDirectory(directory: string): string {
  try {
    return fs.realpathSync(directory);
  } catch (error) {
    const parent = path.dirname(directory);
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || parent === directory) throw error;
    return path.join(canonicalDirectory(parent), path.basename(directory));
  }
}

export function checkMigrationPaths(files: string[], inputs: string[] = []) {
  const seen = new Set<string>();
  function check(file: string, remember: boolean) {
    const absolute = path.resolve(file);
    const canonical = path.join(canonicalDirectory(path.dirname(absolute)), path.basename(absolute));
    // Also protect new files on case-insensitive volumes, before they have inodes.
    const keys = [canonical.normalize('NFC').toLowerCase()];
    for (const inspect of [fs.lstatSync, fs.statSync]) {
      const entry = inspect(absolute, { bigint: true, throwIfNoEntry: false });
      if (entry) keys.push(`${entry.dev}:${entry.ino}`);
    }
    if (keys.some(key => seen.has(key))) throw Error('Input, output and report paths must be distinct');
    if (remember) keys.forEach(key => seen.add(key));
  }
  for (const file of files) check(file, true);
  // Scanned inputs may alias each other across overlapping audit roots.
  for (const input of inputs) check(input, false);
}

export function atomicWrite(destination: string, content: string) {
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  const temporary = destination + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temporary, content, { flag: 'wx' });
    fs.renameSync(temporary, destination);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

export function writeMigrationHelper(destination: string, content: string) {
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  try {
    fs.writeFileSync(destination, content, { flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    if (!fs.lstatSync(destination).isFile()) throw Error('Refusing non-regular _helpers.ts');
    const fd = fs.openSync(destination, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      if (fs.readFileSync(fd, 'utf8') !== content) throw Error('Refusing to overwrite a different _helpers.ts');
    } finally {
      fs.closeSync(fd);
    }
  }
}

function markdown(report: import('@researchdatabox/redbox-core').MigrationReport) {
  const { portal, sailsNgCommon } = report.minimumVersions;
  return [
    '# Migration report', '', `Minimum portal ${portal}, sails-ng-common ${sailsNgCommon}`, '',
    ...report.rules.map(rule => `- **${rule.status}**${rule.weakensValidation ? " [weakens validation]" : ""} \`${rule.id}\` → \`${rule.pointer ?? 'unmapped'}\` — ${rule.reason}. ${rule.recipe}` +
      (rule.snippet ? '\n    ' + rule.snippet : '')),
    ...report.warnings.map(w => `- ${w.acknowledged ? 'Acknowledged' : 'Warning'} \`${w.id}\` — ${w.message}`), ''
  ].join('\n');
}

// The visitor builds data records using sails-ng-common classes as well as plain objects.
export function assertJsonSafe(value: unknown, records: Set<object>, pointer = '', ancestors = new Set<object>()): void {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)) return;
  const invalid = (type: string, location = pointer) =>
    new Error(`Migrated form contains a value that cannot be preserved in JSON at ${location || '<root>'} (${type})`);
  if (typeof value !== 'object') throw invalid(typeof value);
  if (ancestors.has(value)) throw invalid('cycle');
  ancestors.add(value);
  const prototype = Object.getPrototypeOf(value);
  if (Array.isArray(value)) {
    // Only dense arrays without extra properties survive JSON serialization.
    if (prototype !== Array.prototype || Reflect.ownKeys(value).length !== value.length + 1) throw invalid('Array');
    for (let i = 0; i < value.length; i++) {
      if (!Object.hasOwn(value, i)) throw invalid('array hole', `${pointer}/${i}`);
      assertJsonSafe(value[i], records, `${pointer}/${i}`, ancestors);
    }
  } else {
    if (prototype !== Object.prototype && prototype !== null && !records.has(prototype)) {
      throw invalid(prototype.constructor?.name || 'object');
    }
    if (typeof (value as { toJSON?: unknown }).toJSON === 'function') throw invalid('function', `${pointer}/toJSON`);
    for (const key of Reflect.ownKeys(value)) {
      const property = Object.getOwnPropertyDescriptor(value, key)!;
      const location = pointer + '/' + String(key).replace(/~/g, '~0').replace(/\//g, '~1');
      if (typeof key !== 'string') throw invalid('symbol', location);
      if (!('value' in property)) throw invalid('accessor', location);
      if (!property.enumerable) throw invalid('non-enumerable ' + typeof property.value, location);
      // The visitor uses undefined to omit optional object properties.
      if (property.value !== undefined) assertJsonSafe(property.value, records, location, ancestors);
    }
  }
  ancestors.delete(value);
}

export function registerMigrateFormConfigCommand(program: Command): void {
  program
    .command('migrate-form-config')
    .description('Migrate a legacy v4 JS form config file to the v5 TS form framework format')
    .requiredOption('-i, --input <path>', 'Path to the legacy v4 form config JS file')
    .requiredOption('-o, --output <path>', 'Path to write the migrated v5 TypeScript config file')
    .option('--format <name>', "The output format, either 'esm' or 'cjs'")
    .option('--report-json <path>', 'Write a structured migration report')
    .option('--report-md <path>', 'Write a Markdown migration report')
    .option('--overrides <path>', 'Read versioned migration-overrides.json')
    .option('--accept-weakened-validation', 'Write output despite unresolved validation gaps')
    .option('--helpers', 'Use shared TypeScript expression builders in _helpers.ts')
    .action(async (options) => {
      try {
        const { core, migrationLogger } = migrationRuntime();
        const globalOptions = program.opts();
        const inputPath = path.resolve(options.input);
        const outputPath = path.resolve(options.output);
        const outputFormat = options.format || "esm";

        console.log(`\n🛠️  Migrating form config to ${outputFormat} format: ${inputPath} -> ${outputPath}\n`);

        const migrateVisitor = new core.MigrationV4ToV5FormConfigVisitor(migrationLogger);

        const overrides = core.MigrationOverridesSchema.parse(options.overrides
          ? JSON.parse(fs.readFileSync(options.overrides, 'utf8')) : { version: 1 });
        migrateVisitor.overrides = overrides;
        const helperPath = path.join(path.dirname(outputPath), '_helpers.ts');
        checkMigrationPaths([
          inputPath, options.overrides, outputPath, options.helpers && helperPath, options.reportJson, options.reportMd
        ].filter(Boolean));
        const writeReport = (report: import('@researchdatabox/redbox-core').MigrationReport) => {
          if (globalOptions.dryRun) return;
          if (options.reportJson) atomicWrite(path.resolve(options.reportJson), JSON.stringify(report, null, 2) + '\n');
          if (options.reportMd) atomicWrite(path.resolve(options.reportMd), markdown(report));
        };
        const migrated = await core.migrateFormConfigFile(migrateVisitor, inputPath, outputFormat, options.helpers)
          .catch(error => {
            // Access checks run before synthesis, so validation overrides cannot be resolved yet.
            if (migrateVisitor.accessBlocks.length)
              writeReport(core.migrationReport(migrateVisitor.graph, { version: 1 }));
            throw error;
          });

        // Undefined overrides disappear in the emitted JSON and can change reusable component expansion.
        const common = require('@researchdatabox/sails-ng-common');
        const records = new Set(Object.values(common)
          .filter((item): item is Function => typeof item === 'function' && item.prototype)
          .map(item => item.prototype));
        assertJsonSafe(migrated.migrated, records);
        const emittedConfig = JSON.parse(JSON.stringify(migrated.migrated));
        const report = core.migrationReport(migrateVisitor.graph, overrides);
        writeReport(report);
        const gaps = report.rules.filter(rule => rule.weakensValidation);
        if (gaps.length) {
          const details = gaps.map(rule => `  ${rule.id} — ${rule.reason}`).join('\n');
          const message = `WEAKENED VALIDATION\n${details}\nResolve each rule in validationOverrides using --overrides migration-overrides.json.`;
          if (!options.acceptWeakenedValidation) throw Error(message + ' Refusing to write output.');
          console.warn('WARNING: ' + message + ' Writing output with unresolved validation gaps.');
        }
        await core.migrateFormConfigVerify(emittedConfig, migrationLogger);
        const review = report.rules.filter(rule => ['unsupported', 'best-effort'].includes(rule.status)).length;
        if (review || report.warnings.some(w => !w.acknowledged)) console.warn(`${review} legacy rules need review. Check warnings. Use --report-json or --report-md for details.`);
        if (globalOptions.dryRun) {
          console.log('[dry-run] Migration completed; no file written.');
        } else {
          if (migrated.helperSource) writeMigrationHelper(helperPath, migrated.helperSource);
          atomicWrite(outputPath, migrated.tsContent);
          console.log(`✅ Wrote migrated form config: ${outputPath}`);
        }

        console.log('\n✅ Done!\n');
      } catch (error) {
        console.error(`\n❌ Error: `, error instanceof Error ? error.message : error);
        process.exit(1);
      }
    });
}

export function registerMigrateDataClassificationCommand(program: Command): void {
  program
    .command('migrate-data-classification')
    .description('Migrate a legacy v4 JS data classification definition file to the v5 TS form framework format')
    .requiredOption('-i, --input <path>', 'Path to the legacy v4 JS data classification definition file')
    .requiredOption('-o, --output <path>', 'Path to write the migrated v5 TypeScript question tree config file')
    .option('--format <name>', "The output format, either 'esm' or 'cjs'")
    .action(async (options) => {
      try {
        const { core, migrationLogger } = migrationRuntime();
        const globalOptions = program.opts();
        const inputPath = path.resolve(options.input);
        const outputPath = path.resolve(options.output);
        const outputFormat = options.format || 'esm';

        console.log(`\n🛠️  Migrating data classification to question tree to ${outputFormat} format: ${inputPath} -> ${outputPath}\n`);

        const migrateVisitor = new core.MigrationV4ToV5FormConfigVisitor(migrationLogger);
        checkMigrationPaths([inputPath, outputPath]);
        const migrated = core.migrateDataClassification(migrateVisitor, inputPath, outputFormat);

        await core.migrateFormConfigVerify(migrated.formConfig, migrationLogger);
        if (globalOptions.dryRun) {
          console.log('[dry-run] Migration completed; no file written.');
        } else {
          atomicWrite(outputPath, migrated.tsContent);
          console.log(`✅ Wrote migrated question tree config: ${outputPath}`);
        }

        console.log('\n✅ Done!\n');
      } catch (error) {
        console.error(`\n❌ Error: `, error);
        process.exit(1);
      }
    });
}

export function registerClientFormConfigCommand(program: Command) {
  program
    .command('client-form-config')
    .description('Process a form config to produce the client form config')
    .requiredOption('-i, --input <path>', 'Path to read the server-side form config TypeScript file')
    .requiredOption('-o, --output <path>', 'Path to write the client-side form config TypeScript file')
    .option('--formMode <name>', "The form mode, either 'edit' or 'view'")
    .option('--userRoles <name...>', "The user roles, zero or more of 'Admin', 'Librarians', 'Researcher', 'Guest'")
    .option('-r, --record <path>', "Path to read the data record file")
    .action(async (options) => {
      try {
        const { core, migrationLogger } = migrationRuntime();
        const globalOptions = program.opts();
        const inputPath = path.resolve(options.input);
        const outputPath = path.resolve(options.output);

        const formMode = options.formMode ?? null;
        const userRoles = options.userRoles ?? null;
        const record = options.record ? require(path.resolve(options.record)) : null;

        console.log(`\n🛠️  Building client form config from server form config: ${inputPath} -> ${outputPath}\n`);

        const serverFormConfig = require(inputPath).default;
        const clientFormConfig = await core.createClientFormConfig(
          serverFormConfig, migrationLogger, formMode, userRoles, undefined, record
        );

        const tsContent = `import { FormConfigFrame } from '@researchdatabox/sails-ng-common';
const clientFormConfig: FormConfigFrame = ${JSON.stringify(clientFormConfig, null, 2)};
export default clientFormConfig;`;

        if (globalOptions.dryRun) {
          console.log('[dry-run] Client form config built from server form config; no file written.');
        } else {
          fs.mkdirSync(path.dirname(outputPath), { recursive: true });
          fs.writeFileSync(outputPath, tsContent, 'utf8');
          console.log(`✅ Wrote client form config: ${outputPath}`);
        }

        await core.migrateFormConfigVerify(clientFormConfig, migrationLogger);

        console.log('\n✅ Done!\n');
      } catch (error) {
        console.error(`\n❌ Error: `, error);
        process.exit(1);
      }
    });
}


export function registerQuestionTreeDiagramCommand(program: Command) {
  program
    .command('question-tree-diagram')
    .description('Convert a question tree config to a mermaid diagram text file')
    .requiredOption('-i, --input <path>', 'Path to read the question tree form config TypeScript file')
    .requiredOption('-o, --output <path>', 'Path to write the diagram text file')
    .action(async (options) => {
      try {
        const { core, migrationLogger } = migrationRuntime();
        const globalOptions = program.opts();
        const inputPath = path.resolve(options.input);
        const outputPath = path.resolve(options.output);

        console.log(`\n🛠️  Creating diagram from form config: ${inputPath} -> ${outputPath}\n`);

        const componentConfig = require(inputPath);
        const diagram = await core.createQuestionTreeDiagram(componentConfig, migrationLogger);

        if (globalOptions.dryRun) {
          console.log('[dry-run] Built diagram from form config; no file written.');
        } else {
          fs.mkdirSync(path.dirname(outputPath), { recursive: true });
          fs.writeFileSync(outputPath, diagram, 'utf8');
          console.log(`✅ Wrote diagram text file: ${outputPath}`);
        }

      } catch (error) {
        console.error(`\n❌ Error: `, error);
        process.exit(1);
      }
    });
}

function collectLegacyTemplates(value: unknown, pathPrefix = ''): string[] {
  if (typeof value === 'string') {
    return value.includes('<%') ? [pathPrefix] : [];
  }
  if (Array.isArray(value)) {
    return value.flatMap((entry, index) => collectLegacyTemplates(entry, `${pathPrefix}[${index}]`));
  }
  if (value && typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>).flatMap(([key, entry]) =>
      collectLegacyTemplates(entry, pathPrefix ? `${pathPrefix}.${key}` : key)
    );
  }
  return [];
}

type LegacyConfigModule = Record<string, unknown>;

function loadLegacyModule(modulePath: string): LegacyConfigModule {
  const resolvedPath = path.resolve(modulePath);
  const loaded = require(resolvedPath) as LegacyConfigModule;
  if (loaded == null || typeof loaded !== 'object') {
    throw new Error(`Legacy config module '${resolvedPath}' did not export an object`);
  }
  return loaded;
}

function pickLegacyExport<T extends Record<string, unknown>>(moduleExports: LegacyConfigModule, exportName: string): T {
  const named = moduleExports[exportName];
  if (named != null && typeof named === 'object') {
    return named as T;
  }
  return moduleExports as T;
}

// Parse only the legacy fields the converter understands. Never serialize a
// legacy object into a scalar destination or coerce one via String/Number.
const legacyInteger = z.union([z.int(), z.string().regex(/^\d+$/).transform(Number).pipe(z.int())]);
const legacyFlag = z.union([z.boolean(), z.enum(['true', 'false']).transform(value => value === 'true')]);
const legacyText = z.string().optional();
const figshareInput = z.object({
  brand: z.string(),
  baseURL: legacyText,
  frontEndURL: legacyText,
  testMode: legacyFlag.optional(),
  retry: z.object({
    maxAttempts: legacyInteger.optional(),
    baseDelayMs: legacyInteger.optional(),
    maxDelayMs: legacyInteger.optional(),
    retryOnStatusCodes: z.array(legacyInteger).optional(),
  }).optional(),
  categories: z.array(z.object({
    redboxCode: z.union([z.string(), z.int()]).optional(),
    sourceCode: z.union([z.string(), z.int()]).optional(),
    figshareCategoryId: legacyInteger.optional(),
    figCode: legacyInteger.optional(),
  })).optional(),
  mapping: z.object({
    figshareItemType: z.enum(['dataset', 'fileset', 'figure', 'media', 'poster', 'paper', 'presentation', 'thesis', 'code', 'metadata']).optional(),
    figshareItemGroupId: legacyInteger.optional(),
    figshareNeedsPublishAfterFileUpload: legacyFlag.optional(),
    figshareOnlyPublishSelectedAttachmentFiles: legacyFlag.optional(),
    figshareOnlyPublishSelectedLocationURLs: legacyFlag.optional(),
    figshareForceEmbargoUpdateAlways: legacyFlag.optional(),
    recordFigArticleURL: z.union([z.string(), z.array(z.string())]).optional(),
    recordFigArticleId: legacyText,
    recordDataLocations: legacyText,
    recordAllFilesUploaded: legacyText,
    recordAuthorUniqueBy: z.enum(['email', 'orcid', 'username', 'none']).optional(),
    recordAuthorExternalName: legacyText,
    recordLicensePath: legacyText,
    recordCategoryPath: legacyText,
    schedulePublishAfterUploadJob: legacyText,
    scheduleUploadedFilesCleanupJob: legacyText,
    figshareScheduledTransitionRecordWorkflowFromArticlePropertiesJob: z.object({
      enabled: legacyFlag.optional(),
      namedQuery: legacyText,
      targetStep: legacyText,
      paramMap: z.unknown().optional(), // reduced to validated selectors by migrateTransitionParameters
      figshareTargetFieldKey: legacyText,
      figshareTargetFieldValue: legacyText,
      username: legacyText,
      userType: legacyText,
    }).optional(),
  }),
});

function scrubCredentials(key: string, value: unknown): unknown {
  const normalized = key.replace(/[^a-z0-9]/gi, '').toLowerCase();
  // Preserve the schema's field-name mapping while removing credential keys
  // carried by arbitrary legacy parameters, including vendor-prefixed headers.
  if (/^(?:pass|pwd|session|sessionid)$|auth$|authorization|bearer|cookie|token|password|passwd|secret|signature|credential/.test(normalized) ||
      (normalized.endsWith('key') && key !== 'figshareTargetFieldKey')) {
    return '';
  }
  // Connection URLs can carry basic auth or signed query parameters.
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (/^(?:basic|bearer)\s+/i.test(trimmed)) return '';
  const connectionUrl = key === 'baseUrl' || key === 'frontEndUrl';
  if (trimmed && (connectionUrl || /^(?:[a-z][a-z0-9+.-]*:)?[\\/]{2}/i.test(trimmed) || /^https?:/i.test(trimmed))) {
    if (!/^https?:\/\/[^/\\\s]/i.test(trimmed)) {
      throw new Error('Expected an absolute HTTP(S) URL in Figshare configuration');
    }
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      // Node's URL error includes the raw input, which may contain credentials.
      throw new Error('Invalid URL in Figshare configuration');
    }
    if (url.username || url.password || url.search || url.hash) {
      url.username = url.password = url.search = url.hash = '';
      return url.toString();
    }
    return trimmed;
  }
  // Relative references (including query-only references) can also carry
  // signed credentials. Never carry query strings or fragments into output.
  const suffix = trimmed.search(/[?#]/);
  if (suffix !== -1) return trimmed.slice(0, suffix);
  return value;
}

function migrateTransitionParameters(input: unknown) {
  const paramMap: Record<string, string> = {};
  if (input == null) return { paramMap, omitted: 0 };
  if (typeof input !== 'object' || Array.isArray(input)) return { paramMap, omitted: 1 };

  // Only the known queue selector has a defined legacy-to-v5 mapping.
  // Arbitrary keys, nested data and unrecognized values need manual review.
  let omitted = 0;
  for (const [key, value] of Object.entries(input)) {
    if (key === 'status' && value === 'queued') {
      paramMap.status = 'queued';
    } else {
      // Preserve the converter's rejection of unsupported URL formats.
      if (typeof value === 'string') scrubCredentials('', value);
      omitted++;
    }
  }
  return { paramMap, omitted };
}

export function createMigratedFigsharePublishingConfig(
  brand: string,
  figshareApi: Record<string, unknown>,
  figshareApiEnv: Record<string, unknown> = {},
  figshareForMapping: Record<string, unknown> = {}
) {
  const overrideArtifacts = (figshareApiEnv.overrideArtifacts as Record<string, unknown> | undefined) ?? {};
  const rawMapping = {
    ...((figshareApi.mapping as Record<string, unknown> | undefined) ?? {}),
    ...((overrideArtifacts.mapping as Record<string, unknown> | undefined) ?? {})
  };
  const parsed = figshareInput.safeParse({
    brand, mapping: rawMapping, retry: figshareApi.retry, testMode: figshareApi.testMode,
    categories: figshareForMapping.FORMapping,
    baseURL: overrideArtifacts.baseURL ?? figshareApi.baseURL,
    frontEndURL: overrideArtifacts.frontEndURL ?? figshareApi.frontEndURL,
  });
  // Validation errors can include sensitive source values.
  if (!parsed.success) throw new Error('Invalid legacy Figshare field type or value');
  const { mapping, retry, categories, baseURL, frontEndURL, testMode } = parsed.data;
  const transition = mapping.figshareScheduledTransitionRecordWorkflowFromArticlePropertiesJob ?? {};
  const { paramMap, omitted } = migrateTransitionParameters(transition.paramMap);

  const config = {
    enabled: false,
    connection: {
      baseUrl: baseURL ?? '',
      frontEndUrl: frontEndURL ?? '',
      token: '',
      timeoutMs: 30000,
      operationTimeouts: {
        metadataMs: 30000,
        uploadInitMs: 30000,
        uploadPartMs: 120000,
        publishMs: 60000
      },
      retry: {
        maxAttempts: retry?.maxAttempts ?? 3,
        baseDelayMs: retry?.baseDelayMs ?? 500,
        maxDelayMs: retry?.maxDelayMs ?? 4000,
        retryOnStatusCodes: retry?.retryOnStatusCodes ?? [408, 429, 500, 502, 503, 504],
        retryOnMethods: ['get', 'put', 'delete']
      }
    },
    article: {
      itemType: mapping.figshareItemType ?? 'dataset',
      groupId: mapping.figshareItemGroupId,
      publishMode: mapping.figshareNeedsPublishAfterFileUpload ? 'afterUploadsComplete' : 'immediate',
      republishOnMetadataChange: true,
      republishOnAssetChange: true
    },
    record: {
      articleIdPath: mapping.recordFigArticleId ?? 'metadata.figshare_article_id',
      dataLocationsPath: mapping.recordDataLocations ?? 'metadata.dataLocations',
      statusPath: 'metadata.figshareStatus',
      errorPath: 'metadata.figshareError',
      syncStatePath: 'metadata.figshareSyncState',
      allFilesUploadedPath: typeof mapping.recordAllFilesUploaded === 'string' ? mapping.recordAllFilesUploaded : ''
    },
    selection: {
      attachmentMode: mapping.figshareOnlyPublishSelectedAttachmentFiles ? 'selectedOnly' : 'all',
      urlMode: mapping.figshareOnlyPublishSelectedLocationURLs ? 'selectedOnly' : 'all',
      selectedFlagPath: 'selected'
    },
    authors: {
      uniqueBy: mapping.recordAuthorUniqueBy ?? 'email',
      externalNameField: mapping.recordAuthorExternalName ?? 'text_full_name',
      maxInlineAuthors: 50,
      contributorPaths: ['metadata.contributor_ci', 'metadata.contributors'],
      lookup: []
    },
    metadata: {
      title: { kind: 'path', path: 'metadata.title' },
      description: { kind: 'path', path: 'metadata.description' },
      keywords: { kind: 'path', path: 'metadata.finalKeywords', defaultValue: [] },
      funding: { kind: 'path', path: 'metadata.funder' },
      license: { source: { kind: 'path', path: mapping.recordLicensePath ?? 'metadata.license' }, matchBy: 'urlContains', required: true },
      categories: { source: { kind: 'path', path: mapping.recordCategoryPath ?? 'metadata.forCodes', defaultValue: [] } },
      customFields: []
    },
    categories: {
      mappingTable: ((categories ?? []).map((entry) => ({
        sourceCode: String(entry.redboxCode ?? entry.sourceCode ?? ''),
        figshareCategoryId: Number(entry.figshareCategoryId ?? entry.figCode ?? 0)
      }))).filter((entry) => entry.sourceCode !== ''),
      allowUnmapped: false
    },
    assets: {
      enableHostedFiles: true,
      enableLinkFiles: true,
      staging: {
        cleanupPolicy: 'deleteAfterSuccess'
      }
    },
    embargo: {
      mode: 'recordDriven',
      forceSync: Boolean(mapping.figshareForceEmbargoUpdateAlways),
      accessRights: {
        accessRights: { kind: 'path', path: 'metadata.accessRights' },
        embargoType: { kind: 'path', path: 'metadata.embargoType', defaultValue: 'article' },
        fullEmbargoUntil: { kind: 'path', path: 'metadata.embargoUntil' },
        reason: { kind: 'path', path: 'metadata.embargoReason' }
      }
    },
    queue: {
      publishAfterUploadDelay: typeof mapping.schedulePublishAfterUploadJob === 'string' ? mapping.schedulePublishAfterUploadJob : 'in 2 minutes',
      uploadedFilesCleanupDelay: typeof mapping.scheduleUploadedFilesCleanupJob === 'string' ? mapping.scheduleUploadedFilesCleanupJob : 'in 5 minutes'
    },
    workflow: {
      transitionJob: {
        enabled: omitted === 0 && transition.enabled === true,
        namedQuery: transition.namedQuery ?? '',
        targetStep: transition.targetStep ?? '',
        paramMap,
        figshareTargetFieldKey: transition.figshareTargetFieldKey ?? '',
        figshareTargetFieldValue: transition.figshareTargetFieldValue ?? '',
        username: transition.username ?? '',
        userType: transition.userType ?? ''
      }
    },
    testing: {
      mode: testMode ? 'fixture' : 'live'
    },
    writeBack: {
      articleId: 'metadata.figshare_article_id',
      // The legacy article URL paths are write targets, so they belong to writeBack.
      articleUrls: Array.isArray(mapping.recordFigArticleURL)
        ? mapping.recordFigArticleURL
        : [typeof mapping.recordFigArticleURL === 'string' && mapping.recordFigArticleURL.trim() !== ''
          ? mapping.recordFigArticleURL
          : 'metadata.figshare_article_location'],
      extraFields: []
    },
    migrationReport: {
      brand,
      omittedTransitionParameters: omitted,
      unsupportedLegacyTemplates: collectLegacyTemplates({
        ...rawMapping,
        figshareScheduledTransitionRecordWorkflowFromArticlePropertiesJob: { ...transition, paramMap },
      })
    }
  };
  return JSON.parse(JSON.stringify(config, scrubCredentials)) as typeof config;
}

export function registerMigrateFigshareConfigCommand(program: Command): void {
  program
    .command('migrate-figshare-config')
    .description('Migrate legacy Figshare config into figsharePublishing AppConfig JSON files')
    .requiredOption('--figshare-api <path>', 'Path to the legacy figshareAPI config module')
    .option('--figshare-api-env <path>', 'Path to the legacy figshareAPIEnv config module')
    .option('--figshare-for-mapping <path>', 'Path to the legacy figshareReDBoxFORMapping config module')
    .requiredOption('-o, --output <path>', 'Directory to write migrated figsharePublishing JSON files')
    .option('-b, --brands <brands...>', 'Brands to generate config for', ['default'])
    .action(async (options) => {
      try {
        const globalOptions = program.opts();
        const outputDir = path.resolve(options.output);
        const brands: string[] = options.brands;
        const figshareApi = pickLegacyExport<Record<string, unknown>>(loadLegacyModule(options.figshareApi), 'figshareAPI');
        const figshareApiEnv = options.figshareApiEnv
          ? pickLegacyExport<Record<string, unknown>>(loadLegacyModule(options.figshareApiEnv), 'figshareAPIEnv')
          : {};
        const figshareForMapping = options.figshareForMapping
          ? pickLegacyExport<Record<string, unknown>>(loadLegacyModule(options.figshareForMapping), 'figshareReDBoxFORMapping')
          : {};

        if (!globalOptions.dryRun) {
          fs.mkdirSync(outputDir, { recursive: true });
        }

        const report = brands.map((brand) => {
          const migrated = createMigratedFigsharePublishingConfig(brand, figshareApi, figshareApiEnv, figshareForMapping);
          const outputPath = path.join(outputDir, `${brand}.figsharePublishing.json`);
          if (!globalOptions.dryRun) {
            fs.writeFileSync(outputPath, JSON.stringify(migrated, null, 2) + '\n', 'utf8');
          }
          return {
            brand,
            outputPath,
            omittedTransitionParameters: migrated.migrationReport.omittedTransitionParameters,
            unsupportedLegacyTemplates: migrated.migrationReport.unsupportedLegacyTemplates
          };
        });

        if (globalOptions.dryRun) {
          console.log('[dry-run] Migration report generated; no files written.');
        }
        console.log(JSON.stringify(report, null, 2));
      } catch {
        console.error('Figshare migration failed. Check the legacy configuration, URLs and output directory.');
        process.exit(1);
      }
    });
}
