'use strict';

const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

// The affected fixtures previously used Sinon to replace CommonJS module
// members. ESM namespaces are immutable. Add a test-only dispatch point at
// those same function boundaries in the emitted test tree.
const targets = {
  'application/portal/defaults.js': ['createDefaultPortalApplication', 'createDefaultPortalHost'],
  'application/portal/host.js': ['createPortalFastifyHost'],
  'configuration/portal.js': ['loadPortalConfiguration'],
  'http/fastify/authentication.js': ['createNativeAuthenticationActions', 'prepareNativeAuthentication'],
  'http/fastify/composition.js': ['createControllerHost'],
  'http/fastify/session.js': ['prepareNativeSessions'],
  'pages/rendering.js': ['preparePageRendering'],
  'persistence/branding/runtime.js': ['getBrandingRepository'],
  'persistence/cache/preflight.js': ['inspectCachePersistence'],
  'persistence/cache/runtime.js': ['getCacheEntryRepository', 'initializeCachePersistence'],
  'persistence/configuration/runtime.js': ['getConfigurationRepositories', 'initializeConfigurationPersistence'],
  'persistence/email/runtime.js': ['initializeEmailPersistence'],
  'persistence/exports/runtime.js': ['initializeExportPersistence'],
  'persistence/figshare/runtime.js': ['getFigshareSyncRepository', 'initializeFigsharePersistence'],
  'persistence/harvest/runtime.js': ['getHarvestRepositories', 'initializeHarvestPersistence'],
  'persistence/identity/runtime.js': ['getIdentityRepositories', 'initializeIdentityPersistence'],
  'persistence/indexes.js': ['ensurePersistenceIndex', 'inspectPersistenceIndex'],
  'persistence/maintenance.js': ['prepareSelectedPersistenceIndexes'],
  'persistence/migration/runtime.js': ['getMigrationLedgerRepository', 'initializeMigrationPersistence'],
  'persistence/progress/runtime.js': ['getProgressRepositories', 'initializeProgressPersistence'],
  'persistence/reference/runtime.js': ['getReferenceRepositories', 'initializeReferencePersistence'],
  'persistence/runtime.js': [
    'cleanupPersistence',
    'mongoDatabase',
    'mongoDatastoreResource',
    'mongoSessionDatabase',
    'persistenceOperation',
    'persistenceStatus',
    'prismaDatabase',
  ],
  'persistence/siem/runtime.js': ['getSiemRepository', 'initializeSiemPersistence'],
  'persistence/storage/runtime.js': ['getStorageRepositories'],
  'persistence/vocabulary/runtime.js': ['getVocabularyRepositories'],
};
const root = path.resolve(__dirname, '../dist-test/redbox-core');
const helper = path.join(root, 'test/support/native-module-stubs.js');
if (!fs.existsSync(helper)) throw new Error('Compile core tests before preparing module stubs');
for (const [file, members] of Object.entries(targets)) {
  const target = path.join(root, 'src', file);
  const source = fs.readFileSync(target, 'utf8');
  const specifier = path.relative(path.dirname(target), helper).split(path.sep).join('/');
  const marker = 'import { bindModuleMethod as redboxBindTestMethod }';
  const prelude = `${marker} from ${JSON.stringify(specifier)}; `;
  if (source.startsWith(marker)) continue;

  const parsed = ts.createSourceFile(target, source, ts.ScriptTarget.Latest);
  const pending = new Set(members);
  const edits = [];
  for (const statement of parsed.statements) {
    const exported = statement.modifiers?.find(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword);
    if (!exported) continue;
    const declaration = ts.isFunctionDeclaration(statement)
      ? statement
      : ts.isVariableStatement(statement) && statement.declarationList.declarations.length === 1
        ? statement.declarationList.declarations[0]
        : undefined;
    const name = declaration?.name?.text;
    if (!pending.delete(name)) continue;

    const start = exported.getStart(parsed);
    const end = exported.getEnd();
    const binding = `redboxTestExport_${name}`;
    edits.push(
      { start, end, text: ' '.repeat(end - start) },
      {
        start: statement.end,
        end: statement.end,
        text:
          ` let ${binding} = ${name}; export { ${binding} as ${name} };` +
          ` redboxBindTestMethod(${name}, next => { ${binding} = next; });`,
      }
    );
  }
  if (pending.size) throw new Error(`${file}: missing stub boundaries ${[...pending].join(', ')}`);
  let patched = source;
  for (const { start, end, text } of edits.reverse()) patched = patched.slice(0, start) + text + patched.slice(end);
  fs.writeFileSync(target, prelude + patched);
}
