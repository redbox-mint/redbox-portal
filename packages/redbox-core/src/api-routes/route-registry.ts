import { generationModelAdminRoutes } from './groups/ai-models.js';
import { generationProfileAdminRoutes } from './groups/ai-profiles.js';
import { formConfigApiRoutes } from './groups/form-config.js';
import { buildApiBlueprint } from './apib.js';
import { buildOpenApiDocument, type OpenApiBuildOptions } from './openapi.js';
import { getRedboxRoleExtension, type AuthRuleLike, ensureUniqueApiRoutes, toRouteMap } from './helpers.js';
import type { ApiRouteDefinition, ApiRouteProvider } from './types.js';
import { appConfigApiRoutes } from './groups/appconfig.js';
import { adminUsersApiRoutes } from './groups/admin-users.js';
import { adminApiRoutes } from './groups/admin.js';
import { brandingApiRoutes } from './groups/branding.js';
import { dashboardRecordsApiRoutes } from './groups/dashboard-records.js';
import { dashboardConfigApiRoutes } from './groups/dashboard-config.js';
import { cancelExportJobRoute, exportApiRoutes } from './groups/export.js';
import { figshareCrosswalkApiRoutes } from './groups/figshare-crosswalks.js';
import { adminTranslationApiRoutes } from './groups/admin-translation.js';
import { figshareAdminApiRoutes } from './groups/figshare-admin.js';
import { partyImportApiRoutes } from './groups/party-import.js';
import { figshareVocabularyApiRoutes } from './groups/figshare-vocabulary.js';
import { formApiRoutes } from './groups/forms.js';
import { harvestRunApiRoutes } from './groups/harvest-runs.js';
import { integrationAuditApiRoutes } from './groups/integration-audit.js';
import { notificationApiRoutes } from './groups/notifications.js';
import { deletedRecordsApiRoutes } from './groups/deleted-records.js';
import { relatedRecordsApiRoutes } from './groups/related-records.js';
import { recordApiRoutes } from './groups/records.js';
import { recordGraphqlApiRoutes } from './groups/record-graphql.js';
import { recordSchemaApiRoutes } from './groups/record-schemas.js';
import { recordTypeApiRoutes } from './groups/recordtypes.js';
import { reportingApiRoutes } from './groups/reporting.js';
import { reportsApiRoutes } from './groups/reports.js';
import { searchApiRoutes } from './groups/search.js';
import { translationApiRoutes } from './groups/translation.js';
import { userApiRoutes } from './groups/users.js';
import { vocabularyApiRoutes } from './groups/vocabulary.js';
import { namedQueryApiRoutes } from './groups/named-query.js';
import { siemApiRoutes } from './groups/siem.js';

const apiDocumentInfo = {
  title: 'ReDBox Portal API',
  version: '1.0.0',
  description: 'Contract-first API routes for the ReDBox Portal',
} as const;

const coreApiRouteGroups = [
  recordApiRoutes,
  relatedRecordsApiRoutes,
  deletedRecordsApiRoutes,
  recordSchemaApiRoutes,
  recordGraphqlApiRoutes,
  userApiRoutes,
  searchApiRoutes,
  formApiRoutes,
  harvestRunApiRoutes,
  vocabularyApiRoutes,
  figshareVocabularyApiRoutes,
  figshareAdminApiRoutes,
  partyImportApiRoutes,
  figshareCrosswalkApiRoutes,
  recordTypeApiRoutes,
  adminApiRoutes,
  adminUsersApiRoutes,
  appConfigApiRoutes,
  brandingApiRoutes,
  dashboardConfigApiRoutes,
  dashboardRecordsApiRoutes,
  formConfigApiRoutes,
  translationApiRoutes,
  adminTranslationApiRoutes,
  generationModelAdminRoutes,
  generationProfileAdminRoutes,
  reportingApiRoutes,
  reportsApiRoutes,
  integrationAuditApiRoutes,
  exportApiRoutes,
  notificationApiRoutes,
  namedQueryApiRoutes,
  siemApiRoutes,
] as const;

export function registerCoreApiRoutes(): ApiRouteDefinition[] {
  return [...ensureUniqueApiRoutes(coreApiRouteGroups.flat(), 'core API routes')];
}

export interface ApiRouteConfiguration {
  readonly redboxSession?: { readonly name?: string };
  readonly auth?: { readonly rules?: readonly AuthRuleLike[] };
  readonly apiRoutesHooks?: readonly ApiRouteProvider[];
}

export function registerHookApiRoutes(configuration?: ApiRouteConfiguration): ApiRouteDefinition[] {
  const hookProviders = configuration?.apiRoutesHooks;
  if (!Array.isArray(hookProviders)) {
    return [];
  }
  const routes = hookProviders
    .flatMap(provider => {
      if (typeof provider === 'function') {
        const providedRoutes = provider();
        return Array.isArray(providedRoutes) ? providedRoutes : [];
      }
      return [];
    })
    .filter((route): route is ApiRouteDefinition => typeof route === 'object' && route !== null && 'path' in route);
  return [...ensureUniqueApiRoutes(routes, 'hook API routes')];
}

export function getMergedApiRoutes(configuration?: ApiRouteConfiguration): ApiRouteDefinition[] {
  const routes = [
    ...ensureUniqueApiRoutes(
      [...registerCoreApiRoutes(), ...registerHookApiRoutes(configuration)],
      'merged API routes'
    ),
  ];
  const rules = configuration?.auth?.rules;
  if (!rules) return routes;
  return routes.map(route => {
    // Broad path grants cannot relax the explicit Admin checks on these operations.
    if (
      route === cancelExportJobRoute ||
      deletedRecordsApiRoutes.includes(route) ||
      adminTranslationApiRoutes.includes(route) ||
      generationModelAdminRoutes.includes(route) ||
      generationProfileAdminRoutes.includes(route)
    )
      return route;
    const { ['x-redbox-roles']: _oldRoles, ...extensions } = route.extensions ?? {};
    return { ...route, extensions: { ...extensions, ...getRedboxRoleExtension(route.path, rules) } };
  });
}

export function getCoreApiRouteMap() {
  return toRouteMap(registerCoreApiRoutes());
}

function buildApiOpenApiDocumentForRoutes(
  routes: readonly ApiRouteDefinition[],
  options: OpenApiBuildOptions = {}
) {
  return buildOpenApiDocument(routes, apiDocumentInfo, options);
}

function buildApiBlueprintForRoutes(
  routes: readonly ApiRouteDefinition[],
  options: { branding?: string; portal?: string } = {}
) {
  return buildApiBlueprint(routes, options);
}

export function buildCoreApiOpenApiDocument(options: { branding?: string; portal?: string } = {}) {
  return buildApiOpenApiDocumentForRoutes(registerCoreApiRoutes(), options);
}

export function buildMergedApiOpenApiDocument(
  options: { branding?: string; portal?: string } = {},
  configuration?: ApiRouteConfiguration
) {
  return buildApiOpenApiDocumentForRoutes(getMergedApiRoutes(configuration), {
    ...options,
    sessionCookieName: configuration?.redboxSession?.name,
  });
}

export function buildCoreApiBlueprint(options: { branding?: string; portal?: string } = {}) {
  return buildApiBlueprintForRoutes(registerCoreApiRoutes(), options);
}

export function buildMergedApiBlueprint(
  options: { branding?: string; portal?: string } = {},
  configuration?: ApiRouteConfiguration
) {
  return buildApiBlueprintForRoutes(getMergedApiRoutes(configuration), options);
}
