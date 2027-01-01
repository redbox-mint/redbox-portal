import fs from 'node:fs';
import path from 'node:path';

export type ApplicationManifestEntry = {
  id: `A${string}`;
  project: string;
  sourceRoot: string;
  outputPath: string;
  route: string;
  persona: 'anonymous' | 'admin';
  usefulSelectors: string[];
  delayedDependency: string;
  journeySpec: string;
};

const app = (
  id: ApplicationManifestEntry['id'],
  project: string,
  route: string,
  usefulSelectors: string[],
  journeySpec: string
): ApplicationManifestEntry => {
  const shortName = project.replace('@researchdatabox/', '');
  return {
    id,
    project,
    sourceRoot: `projects/researchdatabox/${shortName}/src`,
    outputPath: `assets/angular/${shortName}`,
    route,
    persona: id === 'A01' ? 'anonymous' : 'admin',
    usefulSelectors,
    delayedDependency: '/dynamic/apiClientConfig',
    journeySpec,
  };
};

export const applicationManifest: readonly ApplicationManifestEntry[] = [
  app(
    'A01',
    '@researchdatabox/local-auth',
    '/default/rdmp/user/login',
    ['#adminLogin', '#username', '#password'],
    'local-auth.spec.ts'
  ),
  app(
    'A02',
    '@researchdatabox/export',
    '/default/rdmp/export',
    ['export input#after', 'export label:has-text("JSON")'],
    'reports-and-export.spec.ts'
  ),
  app(
    'A03',
    '@researchdatabox/dashboard',
    '/default/rdmp/dashboard/rdmp',
    ['dashboard input[type="text"]', 'dashboard sort [role="button"]:has-text("Title")'],
    'dashboard-and-search.spec.ts'
  ),
  app(
    'A04',
    '@researchdatabox/report',
    '/default/rdmp/admin/report/rdmpRecords',
    ['report label:has-text("Title contains")', 'report record-table th:has-text("Title")'],
    'reports-and-export.spec.ts'
  ),
  app(
    'A05',
    '@researchdatabox/report-config',
    '/default/rdmp/admin/reports',
    ['report-config button:has-text("Create report")', 'report-config tbody tr:has-text("rdmpRecords")'],
    'reports-and-export.spec.ts'
  ),
  app(
    'A06',
    '@researchdatabox/manage-users',
    '/default/rdmp/admin/users',
    ['#manage-users-search', 'manage-users tbody tr:has-text("Local Admin")'],
    'users-and-roles.spec.ts'
  ),
  app(
    'A07',
    '@researchdatabox/record-audit',
    '/default/rdmp/record/viewAudit/e2e-playwright-audit',
    ['record-audit #rb-audit-date-from:enabled', 'record-audit tbody tr:has-text("Created")'],
    'audit-and-harvest.spec.ts'
  ),
  app(
    'A08',
    '@researchdatabox/admin-vocabulary',
    '/default/rdmp/admin/vocabulary/manager',
    ['admin-vocabulary input[type="search"]', 'admin-vocabulary button:has-text("Add vocabulary")'],
    'vocabularies.spec.ts'
  ),
  app(
    'A09',
    '@researchdatabox/admin-figshare-vocabulary',
    '/default/rdmp/admin/integrations/figshare/vocabularies',
    [
      // The empty state shows its own action and hides the matching header button.
      'admin-figshare-vocabulary button:visible:has-text("Add Figshare source")',
      'admin-figshare-vocabulary [role="tab"]:has-text("Crosswalks")',
    ],
    'vocabularies.spec.ts'
  ),
  app(
    'A10',
    '@researchdatabox/dashboard-config-editor',
    '/default/rdmp/admin/dashboard-config',
    ['dashboard-config-editor #dc-nav-filter', 'dashboard-config-editor .dc-nav-item'],
    'configuration-editors.spec.ts'
  ),
  app(
    'A11',
    '@researchdatabox/named-query-editor',
    '/default/rdmp/admin/named-query',
    ['#named-query-search', 'named-query-editor tbody tr:has-text("listRDMPRecords")'],
    'configuration-editors.spec.ts'
  ),
  app(
    'A12',
    '@researchdatabox/manage-roles',
    '/default/rdmp/admin/roles',
    ['manage-roles #role-members-filter', 'manage-roles h2:has-text("Admin")'],
    'users-and-roles.spec.ts'
  ),
  app(
    'A13',
    '@researchdatabox/form',
    '/default/rdmp/record/e2e-initialisation-modes/edit',
    ['redbox-form label:has-text("Title")', 'redbox-form label:has-text("Calculated description")'],
    'initialisation.spec.ts'
  ),
  app(
    'A14',
    '@researchdatabox/app-config',
    '/default/rdmp/admin/appconfig/edit/systemMessage',
    ['app-config input[type="text"]', 'app-config label:has-text("Message Title")'],
    'portal-settings.spec.ts'
  ),
  app(
    'A15',
    '@researchdatabox/deleted-records',
    '/default/rdmp/admin/deletedRecords',
    ['deleted-records h1:has-text("Deleted records")', 'deleted-records [role="status"]'],
    'deleted-records.spec.ts'
  ),
  app(
    'A16',
    '@researchdatabox/harvest-runs',
    '/default/rdmp/admin/harvest-runs',
    ['harvest-runs h2:has-text("Runs")', 'harvest-runs .harvest-runs-app [role="status"]'],
    'audit-and-harvest.spec.ts'
  ),
  app(
    'A17',
    '@researchdatabox/branding',
    '/default/rdmp/admin/branding',
    ['branding-admin-root .branding-hex', 'branding-admin-root button.branding-generate'],
    'portal-settings.spec.ts'
  ),
  app(
    'A18',
    '@researchdatabox/translation',
    '/default/rdmp/admin/translation',
    ['app-root #tx-search:enabled', 'app-root #lang-en'],
    'portal-settings.spec.ts'
  ),
  app(
    'A19',
    '@researchdatabox/record-search',
    '/default/rdmp/record/search',
    ['record-search #basic-search-input', 'record-search button:has-text("Search Plans")'],
    'dashboard-and-search.spec.ts'
  ),
  app(
    'A20',
    '@researchdatabox/siem-admin',
    '/default/rdmp/admin/siem',
    ['siem-admin #siem-event-category', 'siem-admin button:has-text("Save changes")'],
    'siem.spec.ts'
  ),
  app(
    'A21',
    '@researchdatabox/email-templates',
    '/default/rdmp/admin/email-templates',
    ['email-templates-root #et-catalogue-filter', 'email-templates-root [data-template-action="name"]'],
    'email-templates.spec.ts'
  ),
  app(
    'A22',
    '@researchdatabox/mcp-connect',
    '/default/rdmp/admin/mcp',
    ['mcp-connect h1', 'mcp-connect .mcp-readiness-checks, mcp-connect #mcp-choose-heading'],
    'query-tools.spec.ts'
  ),
  app(
    'A23',
    '@researchdatabox/data-grids',
    '/default/rdmp/admin/data-grids',
    ['data-grids #grid-search', 'data-grids .rb-admin-page-actions button:enabled'],
    'query-tools.spec.ts'
  ),
  app(
    'A24',
    '@researchdatabox/admin-ai-models',
    '/default/rdmp/admin/ai-models',
    ['admin-ai-models h1', 'admin-ai-models .rb-admin-page-actions button:has-text("Add provider"):enabled'],
    'ai-administration.spec.ts'
  ),
  app(
    'A25',
    '@researchdatabox/admin-ai-profiles',
    '/default/rdmp/admin/ai-profiles',
    ['admin-ai-profiles h1', 'admin-ai-profiles .rb-admin-page-actions button:has-text("Create profile"):enabled'],
    'ai-administration.spec.ts'
  ),
  app(
    'A26',
    '@researchdatabox/admin-figshare-sync',
    '/default/rdmp/admin/integrations/figshare/sync',
    ['admin-figshare-sync #figshare-sync-heading', 'admin-figshare-sync #queue-search'],
    'figshare-sync.spec.ts'
  ),
  app(
    'A27',
    '@researchdatabox/form-config-editor',
    '/default/rdmp/admin/form-config',
    ['form-config-editor #fc-form:enabled', 'form-config-editor #fc-toggle-source:enabled'],
    'form-config-editor.spec.ts'
  ),
];

export function workspaceApplications(workspacePath = path.resolve('angular/angular.json')): string[] {
  const workspace = JSON.parse(fs.readFileSync(workspacePath, 'utf8')) as {
    projects?: Record<string, { projectType?: string }>;
  };
  return Object.entries(workspace.projects ?? {})
    .filter(([, project]) => project.projectType === 'application')
    .map(([name]) => name)
    .sort();
}

export function validateApplicationManifest(projects = workspaceApplications()): void {
  const manifestProjects = applicationManifest.map(entry => entry.project);
  const manifestIds = applicationManifest.map(entry => entry.id);
  const duplicates = manifestProjects.filter((project, index) => manifestProjects.indexOf(project) !== index);
  const duplicateIds = manifestIds.filter((id, index) => manifestIds.indexOf(id) !== index);
  const missing = projects.filter(project => !manifestProjects.includes(project));
  const unknown = manifestProjects.filter(project => !projects.includes(project));
  const invalidEntries = applicationManifest
    .filter(
      entry =>
        !/^A(?:0[1-9]|[1-9][0-9]+)$/.test(entry.id) ||
        !entry.route.startsWith('/') ||
        entry.usefulSelectors.length < 2 ||
        !entry.delayedDependency.startsWith('/') ||
        !entry.journeySpec.endsWith('.spec.ts')
    )
    .map(entry => entry.id);
  const workspacePath = path.resolve('angular/angular.json');
  const workspace = JSON.parse(fs.readFileSync(workspacePath, 'utf8')) as {
    projects?: Record<
      string,
      {
        projectType?: string;
        sourceRoot?: string;
        root?: string;
        architect?: { build?: { options?: { outputPath?: string | { base?: string } } } };
      }
    >;
  };
  const invalidPaths = applicationManifest
    .filter(entry => {
      const project = workspace.projects?.[entry.project];
      const outputPath = project?.architect?.build?.options?.outputPath;
      const base = typeof outputPath === 'string' ? outputPath : outputPath?.base;
      return !project || project.sourceRoot !== entry.sourceRoot || base !== `../${entry.outputPath}`;
    })
    .map(entry => entry.project);
  if (
    duplicates.length ||
    duplicateIds.length ||
    missing.length ||
    unknown.length ||
    invalidEntries.length ||
    invalidPaths.length ||
    applicationManifest.length !== projects.length
  ) {
    throw new Error(
      `Playwright application manifest mismatch (duplicates=${duplicates.join(',')}; duplicateIds=${duplicateIds.join(',')}; missing=${missing.join(',')}; unknown=${unknown.join(',')}; invalidEntries=${invalidEntries.join(',')}; invalidPaths=${invalidPaths.join(',')}; count=${applicationManifest.length}).`
    );
  }
}
