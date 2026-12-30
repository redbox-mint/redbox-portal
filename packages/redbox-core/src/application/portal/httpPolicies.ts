import type { PoliciesConfig, ControllerPolicies } from '../../config/policies.config.js';
import { pageRoutes } from '../../http/pageRoutes.js';
import { pilotPolicyChain } from '../../http/policyConfiguration.js';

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
  config.McpController = {
    handle: true, // The resource server verifies its own per-request OAuth access token.
    status: ['noCache', 'brandingAndPortal', 'browserActor', 'browserAuthenticated', 'brandActor', 'checkAuth'],
  };
  config.DynamicAssetController = { '*': true };
  config.BrandingController = { '*': true, createPreview: [...pilotPolicyChain] };
  config.SavedGridController = ['noCache', 'brandingAndPortal', 'browserActor', 'brandActor', 'checkAuth'];
  for (const controller of [
    'GenerationController',
    'GenerationModelAdminController',
    'GenerationProfileAdminController',
  ])
    config[controller] = ['noCache', 'brandingAndPortal', 'browserActor', 'brandActor', 'checkAuth'];
  config.TranslationAdminController = ['noCache', 'brandingAndPortal', 'browserActor', 'brandActor', 'checkAuth'];
  config.TranslationController = {
    getNamespace: ['noCache', 'brandingAndPortal', 'browserActor', 'checkAuth'],
  };
  config['webservice/FigshareAdminController'] = { '*': true };
  config['webservice/RecordGraphqlController'] = {
    '*': [...pilotPolicyChain].map(name => (name === 'checkAuth' ? 'checkRecordGraphqlAuth' : name)),
  };
  config['webservice/RecordSchemaController'] = {
    '*': [...pilotPolicyChain].map(name => (name === 'checkAuth' ? 'checkRecordSchemaAuth' : name)),
  };
  return config;
}
