import { generationRoutes } from './generationRoutes.js';
import { generationModelAdminRoutes } from '../api-routes/groups/ai-models.js';
import { generationProfileAdminRoutes } from '../api-routes/groups/ai-profiles.js';
import type { ApiRouteDefinition } from '../api-routes/types.js';
import type { BrandingOperationsInput } from './actions/brandingOperations.js';
import type { ReferenceRequest, ReferenceResult } from './actions/reference.js';
import type { RequestPreparation } from './actions/requestPreparation.js';
import { brandingPreviewPreparation, brandingOperationFailure } from './actions/brandingOperations.js';
import { optionalSyncBodyPreparation, vocabularyIntegrationFailure } from './actions/vocabularyIntegrations.js';
import { vocabularyApiRoutes } from '../api-routes/groups/vocabulary.js';
import { importVocabularyRoute, syncVocabularyRoute } from '../api-routes/groups/vocabulary.js';
import { brandingApiRoutes, brandingPreviewRoute } from '../api-routes/groups/branding.js';
import { figshareCrosswalkApiRoutes } from '../api-routes/groups/figshare-crosswalks.js';
import { adminTranslationApiRoutes } from '../api-routes/groups/admin-translation.js';
import { figshareAdminApiRoutes } from '../api-routes/groups/figshare-admin.js';
import { partyImportApiRoutes } from '../api-routes/groups/party-import.js';
import { figshareVocabularyApiRoutes } from '../api-routes/groups/figshare-vocabulary.js';
import { indexRecordRoute, indexAllRecordsRoute, removeAllIndexedRoute } from '../api-routes/groups/search.js';
import { sendNotificationRoute } from '../api-routes/groups/notifications.js';
import { emailTemplateDeclarations } from './emailRoutes.js';
const apiRoutes = vocabularyApiRoutes.filter(r => !['import', 'sync'].includes(r.action));
export const vocabularyAdministrationRoutes = [
  ...apiRoutes,
  ...apiRoutes
    .filter(r => r.action !== 'reorder')
    .map(r => ({ ...r, path: r.path.replace('/api/', '/admin/'), controller: 'VocabularyController' })),
];

export const vocabularyIntegrationRoutes = [
  importVocabularyRoute,
  syncVocabularyRoute,
  ...[importVocabularyRoute, syncVocabularyRoute].map(route => ({
    ...route,
    path: route.path.replace('/api/', '/admin/'),
    controller: 'VocabularyController',
    ...(route === syncVocabularyRoute
      ? { preparation: { request: optionalSyncBodyPreparation, failure: vocabularyIntegrationFailure } }
      : {}),
  })),
];

const api = brandingApiRoutes.filter(r => !['uploadFace', 'logo', 'favicon'].includes(r.action));
export const brandingOperationRoutes = [
  ...api,
  ...api
    .filter(r => r.action !== 'history' && r.path.includes('/api/branding/'))
    .map(r => ({
      ...r,
      path: r.path.replace('/api/branding/', '/app/branding/'),
      controller: 'BrandingAppController',
    })),
  {
    ...brandingPreviewRoute,
    path: '/:branding/:portal/preview',
    controller: 'BrandingController',
    action: 'createPreview',
    preparation: { request: brandingPreviewPreparation, failure: brandingOperationFailure },
  },
];

export const figshareAdministrationRoutes = [...figshareCrosswalkApiRoutes, ...figshareVocabularyApiRoutes];

export const integrationOperationRoutes = [
  indexRecordRoute,
  indexAllRecordsRoute,
  removeAllIndexedRoute,
  sendNotificationRoute,
];

const definitions = [
  ['get', '/vocab/:vocabIdOrSlug', 'get'],
  ['get', '/vocab/:vocabIdOrSlug/entries', 'entries'],
  ['get', '/vocab/:vocabIdOrSlug/children', 'children'],
  ['get', '/vocab/:vocabIdOrSlug/expandPath', 'expandPath'],
  ['get', '/query/vocab/:queryId', 'getRecords'],
  ['post', '/external/vocab/:provider', 'externalEntries'],
  ['post', '/service/vocab/:serviceId', 'serviceEntries'],
] as const;
export const formVocabularyRoutes = [
  ...definitions.map(([method, path, action]) => ({
    method,
    path: '/:branding/:portal' + path,
    controller: 'FormVocabularyController',
    action,
  })),
  { method: 'get' as const, path: '/:branding/:portal/user/find', controller: 'UserController', action: 'find' },
];
const savedGridRoutes = [
  ['get', '', 'list'],
  ['post', '', 'create'],
  ['get', '/schema', 'schema'],
  ['get', '/scopes/:recordType', 'stages'],
  ['get', '/:gridId', 'read'],
  ['put', '/:gridId', 'update'],
  ['delete', '/:gridId', 'remove'],
] as const;
export const savedGridDeclarations = savedGridRoutes.map(([method, suffix, action]) => ({
  method,
  path: '/:branding/:portal/app/data-grids' + suffix,
  controller: 'SavedGridController',
  action,
}));
export interface IntegrationPreparation {
  readonly request: RequestPreparation<BrandingOperationsInput>;
  failure(input: BrandingOperationsInput, request: ReferenceRequest, error: unknown): ReferenceResult;
}
export const integrationDeclarations: readonly (ApiRouteDefinition & {
  readonly preparation?: IntegrationPreparation;
})[] = [
  ...vocabularyAdministrationRoutes,
  ...vocabularyIntegrationRoutes,
  ...brandingOperationRoutes,
  ...figshareAdministrationRoutes,
  ...figshareAdminApiRoutes,
  ...partyImportApiRoutes,
  ...generationRoutes,
  ...adminTranslationApiRoutes,
  ...generationModelAdminRoutes,
  ...generationProfileAdminRoutes,
  ...integrationOperationRoutes,
  ...savedGridDeclarations,
  ...emailTemplateDeclarations,
  ...formVocabularyRoutes,
];
