import { cancelExportJobRoute } from '../api-routes/groups/export';
import { partyImportApiRoutes } from '../api-routes/groups/party-import';
import { relatedRecordsApiRoutes } from '../api-routes/groups/related-records';
import { bulkDeletedRecordsRoute } from '../api-routes/groups/deleted-records';
import { recordApiRoutes } from '../api-routes/groups/records';
import { resetAppConfigByIdRoute, saveAppConfigByIdRoute } from '../api-routes/groups/appconfig';
import { translationApiRoutes } from '../api-routes/groups/translation';
import { dashboardConfigApiRoutes } from '../api-routes/groups/dashboard-config';
import { namedQueryApiRoutes, namedQueryEditorRoutes } from '../api-routes/groups/named-query';
import { reportsApiRoutes } from '../api-routes/groups/reports';

const actions = new Set([
  'create',
  'updateMeta',
  'updateObjectMeta',
  'deleteRecord',
  'restoreRecord',
  'destroyDeletedRecord',
  'transitionWorkflow',
  'addUserEdit',
  'removeUserEdit',
  'addUserView',
  'removeUserView',
  'addRoleEdit',
  'removeRoleEdit',
  'addRoleView',
  'removeRoleView',
]);
const browserRoutes = [
  ['post', '/recordmeta/:recordType', 'create'],
  ['put', '/recordmeta/:oid', 'update'],
  ['delete', '/record/delete/:oid', 'delete'],
  ['put', '/record/delete/:oid', 'restoreRecord'],
  ['delete', '/record/destroy/:oid', 'destroyDeletedRecord'],
  ['post', '/record/workflow/step/:targetStep/:oid', 'stepTo'],
] as const;
export const recordMutationRoutes = [
  ...recordApiRoutes.filter(route => actions.has(route.action)),
  ...browserRoutes.map(([method, path, action]) => ({
    method,
    path: '/:branding/:portal' + path,
    controller: 'RecordController',
    action,
  })),
];

const dashboardWrites = dashboardConfigApiRoutes.filter(route => route.method !== 'get');
export const configurationWriteRoutes = [
  resetAppConfigByIdRoute,
  saveAppConfigByIdRoute,
  ...translationApiRoutes.filter(route => route.method !== 'get'),
  ...dashboardWrites,
  ...dashboardWrites
    .filter(route => route.action !== 'retiredOperation')
    .map(route => ({
      ...route,
      path: route.path.replace('/api/', '/admin/'),
      controller: 'DashboardConfigController',
    })),
  ...[
    ['/appconfig/form/:appConfigId', 'AppConfigController', 'saveAppConfig'],
    ['/app/i18n/entries/:locale/:namespace/:key*', 'TranslationController', 'setEntryApp'],
    ['/app/i18n/bundles/:locale/:namespace', 'TranslationController', 'setBundleApp'],
    ['/app/i18n/bundles/:locale/:namespace/enabled', 'webservice/TranslationController', 'updateBundleEnabled'],
  ].map(([path, controller, action]) => ({
    method: 'post' as const,
    path: '/:branding/:portal' + path,
    controller,
    action,
  })),
];

export const queryAssistanceRoutes = namedQueryEditorRoutes.filter(route => [
  'reviewUpdate', 'graphqlSchema', 'schemaTargets', 'describeFields', 'validateDraft',
  'describeDraft', 'previewDraft', 'describeSaved', 'describeQuery',
].includes(route.action));

const reportWrites = reportsApiRoutes.filter(route =>
  ['createConfig', 'updateConfig', 'deleteConfig'].includes(route.action)
);
export const queryWriteRoutes = [
  ...namedQueryApiRoutes.filter(route => ['createQuery', 'updateQuery', 'deleteQuery'].includes(route.action)),
  ...reportWrites,
  ...reportWrites.map(route => ({
    ...route,
    path: route.path.replace('/api/', '/admin/'),
    controller: 'ReportController',
  })),
];

export const harvestMutationRoutes = recordApiRoutes.filter(route =>
  ['harvest', 'legacyHarvest'].includes(route.action)
);

export const configuredActionRoutes = [
  {
    method: 'post' as const,
    path: '/:branding/:portal/action/:action',
    controller: 'ActionController',
    action: 'callService',
  },
];

export const partyImportRoutes = partyImportApiRoutes;
export const relatedRoutes = relatedRecordsApiRoutes;
export const generationLaunchRoutes = [
  { method: 'post', path: '/:branding/:portal/generation/launch', controller: 'GenerationController', action: 'launch' },
  { method: 'get', path: '/:branding/:portal/generation/runs/:id', controller: 'GenerationController', action: 'getRun' },
  { method: 'post', path: '/:branding/:portal/generation/runs/:id/documents', controller: 'GenerationController', action: 'addDocument' },
  { method: 'delete', path: '/:branding/:portal/generation/runs/:id/documents/:documentId', controller: 'GenerationController', action: 'removeDocument' },
  { method: 'post', path: '/:branding/:portal/generation/runs/:id/execute', controller: 'GenerationController', action: 'execute' },
  { method: 'post', path: '/:branding/:portal/generation/runs/:id/cancel', controller: 'GenerationController', action: 'cancel' },
  { method: 'post', path: '/:branding/:portal/generation/runs/:id/commit', controller: 'GenerationController', action: 'commit' },
  { method: 'get', path: '/:branding/:portal/record/:oid/generation-provenance', controller: 'GenerationController', action: 'getProvenance' },
  { method: 'post', path: '/:branding/:portal/generation/provenance/:id/review', controller: 'GenerationController', action: 'reviewProvenance' },
] as const;

const controller = 'ExportController';
const jobs = '/:branding/:portal/export/jobs';
export const exportJobRoutes = [
  { method: 'post', path: jobs, controller, action: 'createJob', csrf: true },
  { method: 'get', path: jobs, controller, action: 'listJobs' },
  { method: 'get', path: jobs + '/:id', controller, action: 'getJob' },
  { method: 'delete', path: jobs + '/:id', controller, action: 'deleteJob', csrf: true },
  cancelExportJobRoute,
  { method: 'get', path: jobs + '/:id/download', controller, action: 'downloadJob' },
] as const;

export const mutationDeclarations = [
  ...generationLaunchRoutes,
  ...exportJobRoutes,
  ...partyImportRoutes,
  ...relatedRoutes,
  bulkDeletedRecordsRoute,
  ...configurationWriteRoutes,
  ...queryWriteRoutes,
  ...queryAssistanceRoutes,
  ...recordMutationRoutes,
  ...harvestMutationRoutes,
  ...configuredActionRoutes,
];
