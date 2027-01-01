import { dashboardRecordsApiRoutes } from '../api-routes/groups/dashboard-records.js';
import { deletedRecordSessionListRoute } from '../api-routes/groups/deleted-records.js';
import { relatedRecordsApiRoutes } from '../api-routes/groups/related-records.js';
import { recordApiRoutes } from '../api-routes/groups/records.js';
import { downloadRecsRoute, exportJobRoutes } from '../api-routes/groups/export.js';
import { reportingApiRoutes } from '../api-routes/groups/reporting.js';
import { recordGraphqlApiRoutes } from '../api-routes/groups/record-graphql.js';
import { recordSchemaApiRoutes } from '../api-routes/groups/record-schemas.js';
import { reportsApiRoutes, executeNamedQueryRoute } from '../api-routes/groups/reports.js';
import { namedQueryApiRoutes, namedQueryEditorRoutes } from '../api-routes/groups/named-query.js';
import { harvestRunApiRoutes } from '../api-routes/groups/harvest-runs.js';
import { siemApiRoutes } from '../api-routes/groups/siem.js';
import { searchRecordsRoute } from '../api-routes/groups/search.js';
import { integrationAuditApiRoutes } from '../api-routes/groups/integration-audit.js';
export const recordSchemaReadRoutes = recordSchemaApiRoutes;
const apiReads = recordApiRoutes.filter(route =>
  [
    'listRecords',
    'listDeletedRecords',
    'getDeletedRecord',
    'getMeta',
    'getObjectMeta',
    'getPermissions',
    'getRecordAudit',
  ].includes(route.action)
);
// Literal lists precede object identifiers, as in the accepted route inventory.
apiReads.sort((a, b) => Number(!a.path.endsWith('/list')) - Number(!b.path.endsWith('/list')));
const browserReads = [
  ['/record/metadata/:oid', 'getMeta'],
  ['/record/default/:name', 'getMetaDefault'],
  ['/record/delete/:oid', 'getDeletedRecord'],
  ['/record/:oid/permissions', 'getPermissions'],
  ['/record/:oid/relatedRecords', 'getRelatedRecords'],
  ['/record/search/:type', 'search'],
].map(([path, action]) => ({
  method: 'get' as const,
  path: '/:branding/:portal' + path,
  controller: 'RecordController',
  action,
}));
const exportReads = [
  downloadRecsRoute,
  { ...downloadRecsRoute, path: downloadRecsRoute.path.replace('/api/', '/'), controller: 'ExportController' },
];
export const recordReadRoutes = [
  ...apiReads,
  // Dashboard actions parse dashboardRecordFilters after the live role checks.
  // Keep the browser route's established v1/v2 validation response envelopes.
  ...dashboardRecordsApiRoutes.map(({ method, path, controller, action }) => ({ method, path, controller, action })),
  ...relatedRecordsApiRoutes,
  deletedRecordSessionListRoute,
  ...browserReads,
  ...exportReads,
  ...recordSchemaReadRoutes,
  ...recordGraphqlApiRoutes,
  {
    method: 'all' as const,
    path: '/:branding/:portal/workspaces/list',
    controller: 'RecordController',
    action: 'listWorkspaces',
  },
];
const reportReads = reportsApiRoutes.filter(
  r =>
    r.controller === 'webservice/ReportController' &&
    r.action !== 'executeNamedQuery' &&
    (r.method === 'get' || r.action === 'previewConfig')
);
// Drafts use the read-only editor service, even when the payload is sent by POST.
export const editorReadRoutes = [
  ...namedQueryEditorRoutes,
  ...reportsApiRoutes.filter(r => r.action === 'validateConfig'),
];
export const queryReadRoutes = [
  executeNamedQueryRoute,
  ...reportReads,
  ...reportReads.map(r => ({ ...r, path: r.path.replace('/api/', '/admin/'), controller: 'ReportController' })),
  ...namedQueryApiRoutes.filter(r => r.method === 'get' && !namedQueryEditorRoutes.includes(r)),
  ...reportsApiRoutes.filter(r => r.controller === 'ReportController'),
  ...harvestRunApiRoutes,
  ...siemApiRoutes.filter(r => r.method === 'get'),
  searchRecordsRoute,
  ...integrationAuditApiRoutes,
  ...[
    ['/record/viewAudit/:oid/audit', 'RecordAuditController', 'audit'],
    ['/record/viewAudit/:oid/permissions', 'RecordAuditController', 'permissions'],
    ['/record/viewAudit/:oid/integration-audit', 'RecordAuditController', 'integrationAudit'],
    ['/record/integrationStatus/:oid', 'RecordAuditController', 'integrationStatus'],
  ].map(([path, controller, action]) => ({
    method: 'get' as const,
    path: '/:branding/:portal' + path,
    controller,
    action:
      (
        {
          audit: 'getAuditData',
          permissions: 'getPermissionsData',
          integrationAudit: 'getIntegrationAuditData',
          integrationStatus: 'getIntegrationStatusData',
        } as Record<string, string>
      )[action] ?? action,
  })),
];

export const pdfStatusRoute = {
  method: 'get',
  path: '/:branding/:portal/record/pdfStatus/:oid',
  controller: 'PdfStatusController',
  action: 'status',
} as const;

/** FM-024 selection; the FM-019 metadata GET keeps its existing action. */
export const recordQueryReadDeclarations = [
  ...reportingApiRoutes,
  ...editorReadRoutes,
  ...queryReadRoutes,
  pdfStatusRoute,
  ...recordReadRoutes,
  ...exportJobRoutes,
].filter(route => !(route.controller === 'webservice/RecordController' && route.action === 'getMeta'));
