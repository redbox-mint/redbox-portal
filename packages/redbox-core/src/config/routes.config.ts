/**
 * Routes Config Interface
 * (sails.config.routes)
 *
 * URL to controller/action mapping configuration.
 */

import { buildMergedApiRouteConfig } from '../api-routes';

export interface RouteTargetObject {
  controller?: string;
  action?: string;
  policy?: string | string[];
  csrf?: boolean;
  skipAssets?: boolean;
  locals?: Record<string, unknown> & {
    pageTitleKey?: string;
    pageTitle?: string;
  };
  view?: string;
}

export type RouteTarget = string | RouteTargetObject | ((req: Sails.Req, res: Sails.Res) => unknown);

export interface RoutesConfig {
  [routePattern: string]: RouteTarget;
}

export const routes: RoutesConfig = {
  // CSRF Token
  // Sails only initializes route-scoped CSRF on methodless token routes.
  '/csrfToken': { action: 'security/grant-csrf-token', csrf: true },

  // Home routes (demo hook overrides to /default/rdmp/home)
  '/:branding/:portal/home': {
    controller: 'RenderViewController',
    action: 'render',
    locals: { view: 'homepage', pageTitleKey: 'welcome-title' },
  },
  '/:branding/:portal/researcher/home': {
    controller: 'RenderViewController',
    action: 'render',
    locals: { view: 'researcher/home', pageTitleKey: 'welcome-title' },
  },

  // Record view routes
  '/:branding/:portal/record/view/:oid': {
    controller: 'RecordController',
    action: 'view',
  },
  '/:branding/:portal/record/search': {
    controller: 'RenderViewController',
    action: 'render',
    locals: { view: 'record/search', pageTitleKey: 'record-search-heading' },
  },
  '/:branding/:portal/record/view-orig/:oid': {
    controller: 'RecordController',
    action: 'view',
    locals: { view: 'record/view-orig' },
  },

  // Branding/styling routes
  'get /:branding/:portal/styles/theme.css': {
    controller: 'BrandingController',
    action: 'renderCss',
  },
  'get /:branding/:portal/preview/:token([a-z0-9]+).css': {
    controller: 'BrandingController',
    action: 'renderPreviewCss',
    skipAssets: false,
  },
  'get /:branding/:portal/preview/:token.css': {
    controller: 'BrandingController',
    action: 'renderPreviewCss',
    skipAssets: false,
  },
  'post /:branding/:portal/preview': {
    controller: 'BrandingController',
    action: 'createPreview',
  },
  '/:branding/:portal/images/logo': {
    controller: 'BrandingController',
    action: 'renderImage',
  },
  '/:branding/:portal/images/favicon': {
    controller: 'BrandingController',
    action: 'renderFavicon',
  },

  // Public Brand Typeface delivery (portal-independent, sessionless, immutable).
  // skipAssets must be false: Sails skips asset-extension URLs by default and
  // .woff2 would otherwise never reach the action (cf. the preview .css routes).
  'get /fonts/branding/:branding/:sha256.woff2': {
    controller: 'BrandingController',
    action: 'renderFont',
    skipAssets: false,
  },

  // Admin routes
  '/:branding/:portal/admin': {
    controller: 'RenderViewController',
    action: 'render',
    locals: { view: 'admin/home' },
  },
  '/:branding/:portal/admin/translation': {
    controller: 'RenderViewController',
    action: 'render',
    locals: { view: 'admin/translation' },
  },
  '/:branding/:portal/admin/siem': {
    controller: 'RenderViewController',
    action: 'render',
    locals: { view: 'admin/siem', pageTitleKey: 'menu-siemconfiguration' },
  },
  '/:branding/:portal/admin/harvest-runs': {
    controller: 'AdminController',
    action: 'harvestRunsIndex',
  },
  'get /:branding/:portal/admin/dashboard-config': {
    controller: 'DashboardConfigController',
    action: 'editor',
  },
  // Session routes for the dashboard configuration editor (CSRF protected).
  'get /:branding/:portal/admin/dashboard-config/targets': { controller: 'DashboardConfigController', action: 'listTargets' },
  'get /:branding/:portal/admin/dashboard-config/workflows/:recordType/:stage': { controller: 'DashboardConfigController', action: 'getWorkflowTarget' },
  'put /:branding/:portal/admin/dashboard-config/workflows/:recordType/:stage': { controller: 'DashboardConfigController', action: 'saveWorkflowTarget' },
  'get /:branding/:portal/admin/dashboard-config/views/:view/:step': { controller: 'DashboardConfigController', action: 'getViewTarget' },
  'put /:branding/:portal/admin/dashboard-config/views/:view/:step': { controller: 'DashboardConfigController', action: 'saveViewTarget' },
  'post /:branding/:portal/admin/dashboard-config/validate': { controller: 'DashboardConfigController', action: 'validateSettings' },
  'post /:branding/:portal/admin/dashboard-config/copy/preview': { controller: 'DashboardConfigController', action: 'previewCopy' },
  'post /:branding/:portal/admin/dashboard-config/copy/apply': { controller: 'DashboardConfigController', action: 'applyCopy' },
  'get /:branding/:portal/admin/dashboard-config/workflows/:recordType/:stage/fields': { controller: 'DashboardConfigController', action: 'getWorkflowFields' },
  'get /:branding/:portal/admin/dashboard-config/views/:view/:step/fields': { controller: 'DashboardConfigController', action: 'getViewFields' },
  '/:branding/:portal/admin/roles': {
    controller: 'AdminController',
    action: 'rolesIndex',
    skipAssets: true,
  },
  '/:branding/:portal/admin/users': {
    controller: 'AdminController',
    action: 'usersIndex',
    skipAssets: true,
  },
  'get /:branding/:portal/admin/vocabulary/manager': {
    controller: 'VocabularyController',
    action: 'manager',
  },
  'get /:branding/:portal/admin/integrations/figshare/vocabularies': {
    controller: 'RenderViewController',
    action: 'render',
    locals: { view: 'admin/integrations/figshare/vocabularies', pageTitleKey: 'figshare-vocab-title' },
  },
  'get /:branding/:portal/admin/integrations/figshare/sync': {
    controller: 'AdminController',
    action: 'figshareSyncIndex',
  },
  'get /:branding/:portal/admin/vocabulary': {
    controller: 'VocabularyController',
    action: 'list',
  },
  'post /:branding/:portal/admin/vocabulary/import': {
    controller: 'VocabularyController',
    action: 'import',
  },
  'get /:branding/:portal/admin/vocabulary/:id': {
    controller: 'VocabularyController',
    action: 'get',
  },
  'post /:branding/:portal/admin/vocabulary': {
    controller: 'VocabularyController',
    action: 'create',
  },
  'put /:branding/:portal/admin/vocabulary/:id': {
    controller: 'VocabularyController',
    action: 'update',
  },
  'delete /:branding/:portal/admin/vocabulary/:id': {
    controller: 'VocabularyController',
    action: 'delete',
  },
  'post /:branding/:portal/admin/vocabulary/:id/sync': {
    controller: 'VocabularyController',
    action: 'sync',
  },

  // User routes
  '/:branding/:portal/user/profile': {
    controller: 'UserController',
    action: 'profile',
    skipAssets: true,
  },

  // Other view routes
  '/:branding/:portal/availableServicesList': {
    controller: 'RenderViewController',
    action: 'render',
    locals: { view: 'availableServicesList', pageTitle: 'List of available services' },
  },
  '/:branding/:portal/workspaces/list': {
    controller: 'RecordController',
    action: 'listWorkspaces',
  },
  '/:branding/:portal/getAdvice': {
    controller: 'RenderViewController',
    action: 'render',
    locals: { view: 'getAdvice', pageTitle: 'Get advice' },
  },

  // Dynamic asset routes
  'get /dynamic/:asset': 'DynamicAssetController.get',
  'get /:branding/:portal/dynamic/:asset': 'DynamicAssetController.get',
  'get /:branding/:portal/dynamicAsset/formCompiledItems/:recordType/:oid?':
    'DynamicAssetController.getFormCompiledItems',
  'get /:branding/:portal/dynamicAsset/adminReportTemplates/:reportName':
    'DynamicAssetController.getAdminReportTemplates',
  'get /:branding/:portal/dynamicAsset/recordDashboardTemplates/:recordType/:workflowStage':
    'DynamicAssetController.getRecordDashboardTemplates',
  'get /:branding/:portal/dynamicAsset/dashboardViewTemplates/:dashboardView/:stepName':
    'DynamicAssetController.getDashboardViewTemplates',

  // Auth routes
  'post /user/login_local': 'UserController.localLogin',
  'post /user/login_aaf': { controller: 'UserController', action: 'aafLogin', csrf: false },
  'get /user/login_oidc': { controller: 'UserController', action: 'openIdConnectLogin', csrf: false },
  'HEAD /user/begin_oidc': { policy: 'disallowedHeadRequestHandler' },
  'get /user/begin_oidc': { controller: 'UserController', action: 'beginOidc', csrf: false },
  'get /user/info': 'UserController.info',
  'get /:branding/:portal/user/info': 'UserController.info',
  'get /:branding/:portal/user/login': 'UserController.login',
  'get /:branding/:portal/user/logout': 'UserController.logout',
  'get /:branding/:portal/user/find': 'UserController.find',

  // App Branding routes
  'get /:branding/:portal/app/branding/config': { controller: 'BrandingAppController', action: 'config' },
  'post /:branding/:portal/app/branding/draft': { controller: 'BrandingAppController', action: 'draft' },
  'put /:branding/:portal/app/branding/draft/typeface/faces/:slot': {
    controller: 'BrandingAppController',
    action: 'uploadFace',
  },
  'delete /:branding/:portal/app/branding/draft/typeface/faces/:slot': {
    controller: 'BrandingAppController',
    action: 'deleteFace',
  },
  'post /:branding/:portal/app/branding/draft/typeface/use-default': {
    controller: 'BrandingAppController',
    action: 'useDefault',
  },
  'post /:branding/:portal/app/branding/draft/typeface/revert': {
    controller: 'BrandingAppController',
    action: 'revert',
  },
  'post /:branding/:portal/app/branding/preview': { controller: 'BrandingAppController', action: 'preview' },
  'get /:branding/:portal/app/branding/versions': { controller: 'BrandingAppController', action: 'versions' },
  'post /:branding/:portal/app/branding/versions/:versionId/preview': {
    controller: 'BrandingAppController',
    action: 'versionPreview',
  },
  'post /:branding/:portal/app/branding/publish': { controller: 'BrandingAppController', action: 'publish' },
  'post /:branding/:portal/app/branding/restore/:versionId': { controller: 'BrandingAppController', action: 'restore' },
  'post /:branding/:portal/app/branding/rollback/:versionId': {
    controller: 'BrandingAppController',
    action: 'rollback',
  },
  'post /:branding/:portal/app/branding/logo': { controller: 'BrandingAppController', action: 'logo' },
  'post /:branding/:portal/app/branding/favicon': { controller: 'BrandingAppController', action: 'favicon' },

  // Admin user management routes
  'post /:branding/:portal/admin/users/update': 'AdminController.updateUserDetails',
  'post /:branding/:portal/admin/users/genKey': 'AdminController.generateUserKey',
  'post /:branding/:portal/admin/users/revokeKey': 'AdminController.revokeUserKey',
  'post /:branding/:portal/admin/users/newUser': 'AdminController.addLocalUser',
  'get /:branding/:portal/admin/users/link/candidates': 'AdminController.searchLinkCandidates',
  'get /:branding/:portal/admin/users/:id/links': 'AdminController.getUserLinks',
  'get /:branding/:portal/admin/users/:id/audit': 'AdminController.getUserAudit',
  'post /:branding/:portal/admin/users/link': 'AdminController.linkAccounts',
  'post /:branding/:portal/admin/users/:id/disable': 'AdminController.disableUser',
  'post /:branding/:portal/admin/users/:id/enable': 'AdminController.enableUser',

  // Record routes
  'get /:branding/:portal/record/default/:name': 'RecordController.getMetaDefault',
  // The relatedMetadata refresh POST is registered by the contract route group (CSRF enabled).
  'get /:branding/:portal/record/metadata/:oid': 'RecordController.getMeta',
  'get /:branding/:portal/record/form/:name': 'RecordController.getForm',
  'get /:branding/:portal/record/form/:name/:oid': 'RecordController.getForm',
  'post /:branding/:portal/generation/launch': 'GenerationController.launch',
  'get /:branding/:portal/generation/runs/:id': 'GenerationController.getRun',
  'post /:branding/:portal/generation/runs/:id/documents': 'GenerationController.addDocument',
  'delete /:branding/:portal/generation/runs/:id/documents/:documentId': 'GenerationController.removeDocument',
  'post /:branding/:portal/generation/runs/:id/execute': 'GenerationController.execute',
  'post /:branding/:portal/generation/runs/:id/cancel': 'GenerationController.cancel',
  'post /:branding/:portal/generation/runs/:id/commit': 'GenerationController.commit',
  'get /:branding/:portal/record/:oid/generation-provenance': 'GenerationController.getProvenance',
  'post /:branding/:portal/generation/provenance/:id/review': 'GenerationController.reviewProvenance',
  'get /:branding/:portal/record/search/:type': 'RecordController.search',
  'get /:branding/:portal/record/type': 'RecordController.getAllTypes',
  'get /:branding/:portal/dashboard/type/:dashboardType': 'RecordController.getDashboardType',
  'get /:branding/:portal/dashboard/type': 'RecordController.getAllDashboardTypes',
  'get /:branding/:portal/dashboard/view/:dashboardView': 'RecordController.getDashboardView',
  'get /:branding/:portal/dashboard/settings/workflow/:recordType': 'RecordController.getDashboardWorkflowSettings',
  'get /:branding/:portal/dashboard/settings/view/:dashboardView': 'RecordController.getDashboardViewSettings',
  'get /:branding/:portal/record/type/:recordType': 'RecordController.getType',
  'get /:branding/:portal/record/:recordType/edit': 'RecordController.edit',
  'get /:branding/:portal/record/edit/:oid': 'RecordController.edit',
  'get /:branding/:portal/record/viewAudit/:oid': 'RecordAuditController.render',
  'get /:branding/:portal/record/viewAudit/:oid/audit': 'RecordAuditController.getAuditData',
  'get /:branding/:portal/record/viewAudit/:oid/permissions': 'RecordAuditController.getPermissionsData',
  'get /:branding/:portal/record/viewAudit/:oid/integration-audit': 'RecordAuditController.getIntegrationAuditData',
  'get /:branding/:portal/record/integrationStatus/:oid': 'RecordAuditController.getIntegrationStatusData',
  'get /:branding/:portal/record/finalise/:recordType/edit/:oid': {
    controller: 'RecordController',
    action: 'edit',
    locals: { localFormName: 'default-1.0-draft' },
  },
  'delete /:branding/:portal/record/delete/:oid': 'RecordController.delete',
  'get /:branding/:portal/record/delete/:oid': 'RecordController.getDeletedRecord',
  'put /:branding/:portal/record/delete/:oid': 'RecordController.restoreRecord',
  'delete /:branding/:portal/record/destroy/:oid': 'RecordController.destroyDeletedRecord',
  '/:branding/:portal/record/:oid/attach': { controller: 'RecordController', action: 'doAttachment', csrf: true },
  '/:branding/:portal/record/:oid/attach/:attachId': {
    controller: 'RecordController',
    action: 'doAttachment',
    csrf: true,
  },
  '/:branding/:portal/companion/record/:oid/attach': {
    controller: 'RecordController',
    action: 'doAttachment',
    policy: 'companionAttachmentUploadAuth',
    csrf: false,
  },
  '/:branding/:portal/companion/record/:oid/attach/:attachId': {
    controller: 'RecordController',
    action: 'doAttachment',
    policy: 'companionAttachmentUploadAuth',
    csrf: false,
  },
  'get /:branding/:portal/record/:oid/datastream*': {
    controller: 'RecordController',
    action: 'getDataStream',
    skipAssets: false,
  },
  'get /:branding/:portal/record/:oid/attachments': 'RecordController.getAttachments',
  'get /:branding/:portal/record/:oid/permissions': 'RecordController.getPermissions',
  'get /:branding/:portal/record/:oid/relatedRecords': 'RecordController.getRelatedRecords',
  'get /:branding/:portal/record/wfSteps/:recordType': 'RecordController.getWorkflowSteps',
  'post /:branding/:portal/recordmeta/:recordType': 'RecordController.create',
  'put /:branding/:portal/recordmeta/:oid': 'RecordController.update',
  'post /:branding/:portal/record/workflow/step/:targetStep/:oid': 'RecordController.stepTo',
  'get /:branding/:portal/dashboard/consolidated': 'RecordController.redirectLegacyConsolidatedDashboard',
  'get /:branding/:portal/admin/parties': 'RecordController.renderParties',
  'get /:branding/:portal/dashboard/:recordType': 'RecordController.render',
  'get /:branding/:portal/dashboard-view/:dashboardView': 'RecordController.renderDashboardView',

  // Vocab routes
  'get /:branding/:portal/vocab/:vocabIdOrSlug': {
    controller: 'FormVocabularyController',
    action: 'get',
  },
  'get /:branding/:portal/vocab/:vocabIdOrSlug/expandPath': {
    controller: 'FormVocabularyController',
    action: 'expandPath',
  },
  'get /:branding/:portal/vocab/:vocabIdOrSlug/entries': {
    controller: 'FormVocabularyController',
    action: 'entries',
  },
  'get /:branding/:portal/vocab/:vocabIdOrSlug/children': {
    controller: 'FormVocabularyController',
    action: 'children',
  },
  'get /:branding/:portal/query/vocab/:queryId': {
    controller: 'FormVocabularyController',
    action: 'getRecords',
  },
  'post /:branding/:portal/service/vocab/:serviceId': {
    controller: 'FormVocabularyController',
    action: 'serviceEntries',
  },
  'post /:branding/:portal/external/vocab/:provider': {
    controller: 'FormVocabularyController',
    action: 'externalEntries',
  },

  // Export routes
  'get /:branding/:portal/export': 'ExportController.index',
  'get /:branding/:portal/admin/export': 'ExportController.index',
  'get /:branding/:portal/export/record/download/:format': 'ExportController.downloadRecs',
  'post /:branding/:portal/export/jobs': 'ExportController.createJob',
  'get /:branding/:portal/export/jobs': 'ExportController.listJobs',
  'get /:branding/:portal/export/jobs/:id': 'ExportController.getJob',
  'delete /:branding/:portal/export/jobs/:id': 'ExportController.deleteJob',
  'get /:branding/:portal/export/jobs/:id/download': 'ExportController.downloadJob',

  // Async routes
  'post /:branding/:portal/asynch': 'AsynchController.start',
  'delete /:branding/:portal/asynch': 'AsynchController.stop',
  'put /:branding/:portal/asynch': 'AsynchController.update',
  'get /:branding/:portal/asynch': 'AsynchController.progress',
  'get /:branding/:portal/asynch/subscribe/:roomId': 'AsynchController.subscribe',
  'delete /:branding/:portal/asynch/subscribe/:roomId': 'AsynchController.unsubscribe',

  // Report routes
  'get /:branding/:portal/admin/reports': 'ReportsController.render',
  'get /:branding/:portal/admin/report/:name': 'ReportController.render',
  'get /:branding/:portal/admin/report-config': 'ReportController.listConfigs',
  'post /:branding/:portal/admin/report-config/preview': { controller: 'ReportController', action: 'previewConfig', csrf: true },
  'get /:branding/:portal/admin/report-config/:name': 'ReportController.getConfig',
  'post /:branding/:portal/admin/report-config': 'ReportController.createConfig',
  'put /:branding/:portal/admin/report-config/:name': 'ReportController.updateConfig',
  'delete /:branding/:portal/admin/report-config/:name': 'ReportController.deleteConfig',

  // API docs
  'get /:branding/:portal/api-docs.apib': 'BrandingController.renderApiB',
  'get /:branding/:portal/api-docs.json': 'BrandingController.renderSwaggerJSON',
  'get /:branding/:portal/api-docs.yaml': 'BrandingController.renderSwaggerYAML',
  'get /:branding/:portal/admin/api-docs': {
    controller: 'RenderViewController',
    action: 'render',
    locals: { view: 'admin/api-docs' },
  },
  'get /:branding/:portal/admin/api-docs/reference': {
    controller: 'RenderViewController',
    action: 'render',
    locals: { view: 'admin/api-docs-reference', layout: false },
  },
  'get /:branding/:portal/admin/api-docs/openapi.json': 'BrandingController.renderSwaggerJSON',

  // User key management
  'post /:branding/:portal/user/genKey': 'UserController.generateUserKey',
  'post /:branding/:portal/user/revokeKey': 'UserController.revokeUserKey',
  'post /:branding/:portal/user/update': 'UserController.update',

  // Action routes
  'post /:branding/:portal/action/:action': 'ActionController.callService',

  // Email template administration: session/cookie authentication and default CSRF protection.
  'get /:branding/:portal/app/email-templates/schema-targets': { controller: 'EmailTemplateAdminController', action: 'schemaTargets' },
  'get /:branding/:portal/app/email-templates/context-schema': { controller: 'EmailTemplateAdminController', action: 'contextSchema' },
  'get /:branding/:portal/app/email-templates/preview-frame/:token': { controller: 'EmailTemplateAdminController', action: 'previewFrame' },
  'get /:branding/:portal/app/email-templates/catalogue': { controller: 'EmailTemplateAdminController', action: 'catalogue' },
  'get /:branding/:portal/app/email-templates/templates/:templateId': { controller: 'EmailTemplateAdminController', action: 'editor' },
  'put /:branding/:portal/app/email-templates/templates/:templateId/draft': { controller: 'EmailTemplateAdminController', action: 'saveDraft' },
  'delete /:branding/:portal/app/email-templates/templates/:templateId/draft': { controller: 'EmailTemplateAdminController', action: 'discardDraft' },
  'post /:branding/:portal/app/email-templates/templates/:templateId/draft/from-default': { controller: 'EmailTemplateAdminController', action: 'fromDefault' },
  'post /:branding/:portal/app/email-templates/templates/:templateId/validate': { controller: 'EmailTemplateAdminController', action: 'validate' },
  'post /:branding/:portal/app/email-templates/templates/:templateId/preview': { controller: 'EmailTemplateAdminController', action: 'preview' },
  'get /:branding/:portal/app/email-templates/preview-records': { controller: 'EmailTemplateAdminController', action: 'searchRecords' },
  'get /:branding/:portal/app/email-templates/preview-records/:oid/context': { controller: 'EmailTemplateAdminController', action: 'recordContext' },
  'post /:branding/:portal/app/email-templates/templates/:templateId/publish': { controller: 'EmailTemplateAdminController', action: 'publish' },
  'post /:branding/:portal/app/email-templates/templates/:templateId/reset': { controller: 'EmailTemplateAdminController', action: 'reset' },
  'get /:branding/:portal/app/email-templates/templates/:templateId/history': { controller: 'EmailTemplateAdminController', action: 'history' },
  'get /:branding/:portal/app/email-templates/templates/:templateId/history/:version': { controller: 'EmailTemplateAdminController', action: 'historyVersion' },
  'post /:branding/:portal/app/email-templates/templates/:templateId/history/:version/restore': { controller: 'EmailTemplateAdminController', action: 'restore' },
  'get /:branding/:portal/admin/ai-profiles': { controller: 'GenerationProfileAdminController', action: 'page', locals: { pageTitleKey: 'ai-profiles-title' } },
  'get /:branding/:portal/admin/ai-models': { controller: 'GenerationModelAdminController', action: 'page', locals: { pageTitleKey: 'ai-models-title' } },
  'get /:branding/:portal/admin/email-templates': { controller: 'EmailTemplateAdminController', action: 'page' },

  // App config routes
  'get /:branding/:portal/appconfig/form/:appConfigId': 'AppConfigController.getAppConfigForm',
  'post /:branding/:portal/appconfig/form/:appConfigId': 'AppConfigController.saveAppConfig',
  'get /:branding/:portal/admin/appconfig/edit/:appConfigId': {
    controller: 'AppConfigController',
    action: 'editAppConfig',
  },
  'get /:branding/:portal/admin/deletedRecords': 'RecordController.renderDeletedRecords',
  'get /:branding/:portal/admin/branding': {
    controller: 'RenderViewController',
    action: 'render',
    locals: { view: 'admin/branding' },
  },
  'get /:branding/:portal/app/data-grids': { controller: 'SavedGridController', action: 'list' },
  'post /:branding/:portal/app/data-grids': { controller: 'SavedGridController', action: 'create' },
  'get /:branding/:portal/app/data-grids/schema': { controller: 'SavedGridController', action: 'schema' },
  'get /:branding/:portal/app/data-grids/scopes/:recordType': { controller: 'SavedGridController', action: 'stages' },
  'get /:branding/:portal/app/data-grids/:gridId': { controller: 'SavedGridController', action: 'read' },
  'put /:branding/:portal/app/data-grids/:gridId': { controller: 'SavedGridController', action: 'update' },
  'delete /:branding/:portal/app/data-grids/:gridId': { controller: 'SavedGridController', action: 'remove' },
  'get /:branding/:portal/admin/data-grids': {
    controller: 'RenderViewController',
    action: 'render',
    locals: { view: 'admin/data-grids', pageTitleKey: 'data-grids-title' },
  },
  'get /:branding/:portal/admin/named-query': {
    controller: 'NamedQueryController',
    action: 'editor',
  },

  ...buildMergedApiRouteConfig(),

  // Translation routes
  'get /:branding/:portal/locales/:lng/:ns.json': {
    controller: 'TranslationController',
    action: 'getNamespace',
    csrf: false,
  },
  'get /:branding/:portal/locales/:lng/translation.json': {
    controller: 'TranslationController',
    action: 'getNamespace',
    csrf: false,
  },
  'get /:branding/:portal/locales': { controller: 'TranslationController', action: 'getLanguages', csrf: false },

  // Workspace routes
  'get /:branding/:portal/workspaces/types/:name': 'WorkspaceTypesController.getOne',
  'get /:branding/:portal/workspaces/types': 'WorkspaceTypesController.get',

  // App i18n routes (CSRF enabled)
  'get /:branding/:portal/app/i18n/entries': { controller: 'TranslationController', action: 'listEntriesApp' },
  'post /:branding/:portal/app/i18n/entries/:locale/:namespace/:key*': {
    controller: 'TranslationController',
    action: 'setEntryApp',
  },
  'get /:branding/:portal/app/i18n/bundles/:locale/:namespace': {
    controller: 'TranslationController',
    action: 'getBundleApp',
  },
  'post /:branding/:portal/app/i18n/bundles/:locale/:namespace': {
    controller: 'TranslationController',
    action: 'setBundleApp',
  },
  'post /:branding/:portal/app/i18n/bundles/:locale/:namespace/enabled': {
    controller: 'webservice/TranslationController',
    action: 'updateBundleEnabled',
  },
};
