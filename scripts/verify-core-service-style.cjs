const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

// Grandfather one Services namespace per listed file. Remove entries as the
// domains migrate. Any additional exception is visible in this list's diff.
const namespaces = new Set([
  'CoreService.ts',
  'branding/Branding.ts',
  'branding/BrandingLogo.ts',
  'branding/BrandingThemeCss.ts',
  'branding/BrandingTypeface.ts',
  'dashboards/DashboardConfig.ts',
  'dashboards/DashboardTypes.ts',
  'forms/DomSanitizer.ts',
  'forms/FormPayloadPrehydrate.ts',
  'identity/Roles.ts',
  'identity/Users.ts',
  'integrations/Doi.ts',
  'integrations/Email.ts',
  'integrations/Figshare.ts',
  'integrations/IntegrationNotifications.ts',
  'integrations/Oni.ts',
  'integrations/Orcid.ts',
  'integrations/Raid.ts',
  'integrations/SecurityEvents.ts',
  'integrations/SiemForwarding.ts',
  'navigation/Navigation.ts',
  'pages/Templates.ts',
  'persistence/storage/PrismaAttachments.ts',
  'progress/Asynchs.ts',
  'queries/IntegrationAudits.ts',
  'queries/NamedQueries.ts',
  'queries/Reports.ts',
  'queries/Solr.ts',
  'recordSchema/RecordSchema.ts',
  'records/HarvestRuns.ts',
  'records/Records.ts',
  'records/WorkflowTriggers.ts',
  'services/AttachmentMetadataService.ts',
  'services/CacheService.ts',
  'services/ContrastService.ts',
  'services/SassCompilerService.ts',
  'storage/StandardDatastream.ts',
  'storage/StorageManager.ts',
  'translations/Translation.ts',
  'vocabulary/FigshareVocabulary.ts',
  'vocabulary/FormVocabulary.ts',
  'vocabulary/RvaImport.ts',
  'vocabulary/Vocabulary.ts',
  'workflows/WorkflowSteps.ts',
  'workspaces/WorkspaceAsync.ts',
  'workspaces/WorkspaceTypes.ts',
  'workspaces/Workspaces.ts',
]);
const subclasses = new Set([
  'services/AttachmentMetadataService.ts',
  'services/CacheService.ts',
  'services/ContrastService.ts',
  'services/SassCompilerService.ts',
]);

const root = path.resolve('packages/redbox-core/src');
const files = fs.globSync('**/*.{ts,cts,mts,tsx,js,cjs,mjs,jsx}', { cwd: root });
const program = ts.createProgram(
  files.map(file => path.join(root, file)),
  { allowJs: true, module: ts.ModuleKind.NodeNext, skipLibCheck: true, types: [] }
);
const checker = program.getTypeChecker();
const baseFile = path.join(root, 'CoreService.ts');

function isCoreService(expression) {
  if (ts.isIdentifier(expression) && expression.text === 'CoreService') return true;
  return checker
    .getTypeAtLocation(expression)
    .getSymbol()
    ?.declarations?.some(
      declaration =>
        declaration.getSourceFile().fileName === baseFile &&
        ts.isClassDeclaration(declaration) &&
        declaration.name?.text === 'Service'
    );
}

let failures = 0;
for (const relative of files) {
  const file = relative.split(path.sep).join('/');
  const source = program.getSourceFile(path.join(root, relative));
  if (!source) throw new Error(`Could not read core source: ${file}`);
  let remainingNamespaces = Number(namespaces.has(file));
  let remainingSubclasses = Number(subclasses.has(file));
  function report(node, construct) {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
    console.error(
      `packages/redbox-core/src/${file}:${line + 1}: use plain modules with injected dependencies (${construct})`
    );
    failures++;
  }
  function visit(node) {
    if (ts.isModuleDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'Services') {
      if (remainingNamespaces-- <= 0) report(node, 'namespace Services');
    }
    if (ts.isClassLike(node)) {
      const parent = node.heritageClauses?.find(clause => clause.token === ts.SyntaxKind.ExtendsKeyword)?.types[0];
      if (parent && isCoreService(parent.expression) && remainingSubclasses-- <= 0)
        report(parent, 'extends CoreService');
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
}
if (failures) process.exitCode = 1;
else console.log('PASS core service declarations stay within the legacy allowlist');
