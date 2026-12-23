import { generationProfileAdminRoutes } from './groups/ai-profiles';
import { generationModelAdminRoutes } from './groups/ai-models';
import { reportingApiRoutes } from './groups/reporting';
import { updateFigshareSourceRoute } from './groups/figshare-source-update';
import { partyImportApiRoutes } from './groups/party-import';
import { dashboardRecordsApiRoutes } from './groups/dashboard-records';
import { adminTranslationApiRoutes } from './groups/admin-translation';
import { adminUsersApiRoutes } from './groups/admin-users';
import { deletedRecordsApiRoutes } from './groups/deleted-records';
import { buildApiBlueprint } from './apib';
import { buildOpenApiDocument } from './openapi';
import { buildSailsRouteConfig, resolveRouteExtensions, type AuthRuleLike, ensureUniqueApiRoutes, isRecord, toRouteMap, validateApiRouteConsistency } from './helpers';
import { ApiRouteDefinition, type ApiRouteProvider } from './types';
import { appConfigApiRoutes } from './groups/appconfig';
import { adminApiRoutes } from './groups/admin';
import { brandingApiRoutes } from './groups/branding';
import { dashboardConfigApiRoutes } from './groups/dashboard-config';
import { exportApiRoutes } from './groups/export';
import { figshareCrosswalkApiRoutes } from './groups/figshare-crosswalks';
import { figshareAdminApiRoutes } from './groups/figshare-admin';
import { figshareVocabularyApiRoutes } from './groups/figshare-vocabulary';
import { formApiRoutes } from './groups/forms';
import { harvestRunApiRoutes } from './groups/harvest-runs';
import { integrationAuditApiRoutes } from './groups/integration-audit';
import { notificationApiRoutes } from './groups/notifications';
import { relatedRecordsApiRoutes } from './groups/related-records';
import { recordApiRoutes } from './groups/records';
import { recordGraphqlApiRoutes } from './groups/record-graphql';
import { recordSchemaApiRoutes } from './groups/record-schemas';
import { recordTypeApiRoutes } from './groups/recordtypes';
import { reportsApiRoutes } from './groups/reports';
import { searchApiRoutes } from './groups/search';
import { translationApiRoutes } from './groups/translation';
import { userApiRoutes } from './groups/users';
import { vocabularyApiRoutes } from './groups/vocabulary';
import { namedQueryApiRoutes } from './groups/named-query';
import { siemApiRoutes } from './groups/siem';

const apiDocumentInfo = {
  title: 'ReDBox Portal API',
  version: '1.0.0',
  description: 'Contract-first API routes for the ReDBox Portal',
} as const;

const coreApiRouteGroups = [
  reportingApiRoutes,
  recordApiRoutes,
  relatedRecordsApiRoutes,
  generationModelAdminRoutes,
  generationProfileAdminRoutes,
  partyImportApiRoutes,
  dashboardRecordsApiRoutes,
  deletedRecordsApiRoutes,
  recordSchemaApiRoutes,
  recordGraphqlApiRoutes,
  userApiRoutes,
  adminUsersApiRoutes,
  searchApiRoutes,
  formApiRoutes,
  harvestRunApiRoutes,
  vocabularyApiRoutes,
  figshareAdminApiRoutes,
  figshareVocabularyApiRoutes,
  [updateFigshareSourceRoute],
  figshareCrosswalkApiRoutes,
  recordTypeApiRoutes,
  adminApiRoutes,
  appConfigApiRoutes,
  brandingApiRoutes,
  dashboardConfigApiRoutes,
  translationApiRoutes,
  adminTranslationApiRoutes,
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
  readonly [key: string]: unknown;
  readonly redboxSession?: { readonly name?: string };
  readonly auth?: { readonly rules?: readonly AuthRuleLike[] };
  readonly routes?: Record<string, unknown>;
  readonly apiRoutesHooks?: readonly ApiRouteProvider[];
}

function hostRouteConfig(): ApiRouteConfiguration {
  return typeof sails === 'undefined' ? {} : ((sails as unknown as { config?: Record<string, unknown> }).config ?? {});
}

export function registerHookApiRoutes(config: ApiRouteConfiguration = hostRouteConfig()): ApiRouteDefinition[] {
  const hookProviders = config.apiRoutesHooks;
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

export function getMergedApiRoutes(config: ApiRouteConfiguration = hostRouteConfig()): ApiRouteDefinition[] {
  const routes = [...ensureUniqueApiRoutes([...registerCoreApiRoutes(), ...registerHookApiRoutes(config)], 'merged API routes')];
  const runtimeRoutes = config['routes'];
  if (isRecord(runtimeRoutes)) {
    validateApiRouteConsistency(routes, runtimeRoutes, 'merged runtime route table');
  }
  const rules = config?.auth?.rules;
  if (!Array.isArray(rules)) return routes;
  return routes.map(route => ({
    ...route,
    extensions: resolveRouteExtensions(route.path, route.extensions, rules)
  }));
}

export function getCoreApiRouteMap() {
  return toRouteMap(registerCoreApiRoutes());
}

export function buildCoreApiRouteConfig() {
  return buildSailsRouteConfig(registerCoreApiRoutes());
}

export function buildMergedApiRouteConfig(configuration?: ApiRouteConfiguration) {
  return buildSailsRouteConfig(getMergedApiRoutes(configuration));
}

function buildApiOpenApiDocumentForRoutes(
  routes: readonly ApiRouteDefinition[],
  options: { branding?: string; portal?: string } = {}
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
  return buildOpenApiDocument(getMergedApiRoutes(configuration), apiDocumentInfo, options, configuration);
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
