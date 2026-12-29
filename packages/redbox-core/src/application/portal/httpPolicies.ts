import type { PoliciesConfig, ControllerPolicies } from '../../config/policies.config';
import { pageRoutes } from '../../http/express/pages';
import { pilotPolicyChain } from '../../http/express/policies';

/** Transport helpers now live in adapters. These chains preserve authentication and path authorization. */
export function portalHttpPolicies(): PoliciesConfig {
  const config: PoliciesConfig = { '*': [...pilotPolicyChain] };
  // Page adapters themselves add current browser authentication, brand membership,
  // path authorization and CSRF. Their public login/home routes remain public.
  for (const route of pageRoutes) {
    const controller = (config[route.controller] ?? {}) as ControllerPolicies;
    controller[route.action] = true;
    config[route.controller] = controller;
  }
  config['webservice/NamedQueryController'] = {
    savedExplorations: ['noCache', 'brandingAndPortal', 'browserActor', 'checkAuth'],
    prepareSavedExploration: ['noCache', 'brandingAndPortal', 'browserActor', 'checkAuth'],
    preparePromotion: ['noCache', 'brandingAndPortal', 'browserActor', 'checkAuth'],
  };
  config['webservice/FigshareAdminController'] = {
    '*': ['noCache', 'brandingAndPortal', 'browserActor', 'figshareAdminSession', 'checkAuth'],
  };
  config.EmailTemplateAdminController = {
    page: true, '*': ['noCache', 'brandingAndPortal', 'browserActor', 'emailTemplateAdmin', 'checkAuth'],
  };
  config.SavedGridController = {
    '*': ['noCache', 'brandingAndPortal', 'browserActor', 'namedQueryMutationCsrf', 'checkAuth'],
  };
  config.GenerationController = { '*': ['noCache', 'brandingAndPortal', 'browserActor', 'checkAuth'] };
  config.GenerationModelAdminController = {
    page: true, '*': ['noCache', 'brandingAndPortal', 'browserActor', 'generationModelAdmin', 'checkAuth'],
  };
  config.GenerationProfileAdminController = { ...config.GenerationModelAdminController };
  config.DynamicAssetController = { '*': true };
  config.BrandingController = { '*': true, createPreview: [...pilotPolicyChain] };
  config.TranslationController = {
    languageSummaries: ['noCache', 'brandingAndPortal', 'browserActor', 'checkAuth'],
    editorEntries: ['noCache', 'brandingAndPortal', 'browserActor', 'checkAuth'],
    updateDisplayName: ['noCache', 'brandingAndPortal', 'browserActor', 'checkAuth'],
    revertEntry: ['noCache', 'brandingAndPortal', 'browserActor', 'checkAuth'],
    exportBundle: ['noCache', 'brandingAndPortal', 'browserActor', 'checkAuth'],
    previewImport: ['noCache', 'brandingAndPortal', 'browserActor', 'checkAuth'],
    applyImport: ['noCache', 'brandingAndPortal', 'browserActor', 'checkAuth'],
    getNamespace: ['noCache', 'brandingAndPortal', 'browserActor', 'checkAuth'],
  };
  config['webservice/RecordSchemaController'] = {
    '*': [...pilotPolicyChain].map(name => (name === 'checkAuth' ? 'checkRecordSchemaAuth' : name)),
  };
  return config;
}
