import { recordApiRoutes } from '../api-routes/groups/records';
import { downloadRecsRoute } from '../api-routes/groups/export';
import { recordSchemaApiRoutes } from '../api-routes/groups/record-schemas';
import { reportsApiRoutes, executeNamedQueryRoute } from '../api-routes/groups/reports';
import { namedQueryApiRoutes, namedQueryEditorRoutes } from '../api-routes/groups/named-query';
import { harvestRunApiRoutes } from '../api-routes/groups/harvest-runs';
import { siemApiRoutes } from '../api-routes/groups/siem';
import { searchRecordsRoute } from '../api-routes/groups/search';
import { integrationAuditApiRoutes } from '../api-routes/groups/integration-audit';
import { dashboardRecordsApiRoutes } from '../api-routes/groups/dashboard-records';
import { deletedRecordSessionListRoute } from '../api-routes/groups/deleted-records';
import { recordGraphqlApiRoutes } from '../api-routes/groups/record-graphql';

export const recordSchemaReadRoutes = recordSchemaApiRoutes;
export const recordGraphqlRoutes = recordGraphqlApiRoutes;
export const queryExplorerRoutes = namedQueryEditorRoutes.filter(route =>
  ['savedExplorations', 'prepareSavedExploration', 'preparePromotion'].includes(route.action));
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
  ...dashboardRecordsApiRoutes,
  deletedRecordSessionListRoute,
  ...browserReads,
  ...exportReads,
  ...recordSchemaReadRoutes,
  {
    method: 'all' as const,
    path: '/:branding/:portal/workspaces/list',
    controller: 'RecordController',
    action: 'listWorkspaces',
  },
];
const reportReads = reportsApiRoutes.filter(
  r => ['listConfigs', 'getConfig', 'previewConfig', 'validateConfig', 'get', 'getResults', 'downloadCSV'].includes(r.action)
);
export const queryReadRoutes = [
  executeNamedQueryRoute,
  ...reportReads,
  ...reportReads.filter(r => r.controller !== 'ReportController' && r.action !== 'validateConfig').map(r => ({ ...r, path: r.path.replace('/api/', '/admin/'), controller: 'ReportController' })),
  ...namedQueryApiRoutes.filter(r => ['listQueries', 'getCollections', 'getQuery'].includes(r.action)),
  ...harvestRunApiRoutes.filter(r => ['listRuns', 'getRun', 'listRunEvents', 'getStatistics', 'listRunChunks'].includes(r.action)),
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

/** Full inventory, including the inherited API metadata action. */
export const allRecordQueryReadDeclarations = [
  ...queryExplorerRoutes, ...recordGraphqlRoutes, ...queryReadRoutes, ...recordReadRoutes,
];

/** Incremental FM-024 selection when composing with the existing FM-019 pilot. */
export const recordQueryReadDeclarations = allRecordQueryReadDeclarations.filter(
  route => !(route.controller === 'webservice/RecordController' && route.action === 'getMeta')
);
