/**
 * Policies Config Interface
 * Owned policy configuration
 *
 * Policy mapping configuration for controller actions.
 */

import { registerCoreApiRoutes, type ApiRouteDefinition } from '../api-routes';

export type PolicyName = string;
export type PolicyChain = PolicyName | PolicyName[] | boolean;

export interface ControllerPolicies {
  '*'?: PolicyChain;
  [actionName: string]: PolicyChain | undefined;
}

export interface PoliciesConfig {
  '*'?: PolicyChain;
  [controllerName: string]: ControllerPolicies | PolicyChain | undefined;
}

// Default policy chains
const defaultPolicies: PolicyName[] = [
  'brandingAndPortal',
  'checkBrandingValid',
  'setLang',
  'prepWs',
  'i18nLanguages',
  'menuResolver',
  'isWebServiceAuthenticated',
  'checkAuth',
  'contentSecurityPolicy',
];

const apiValidationPolicies: PolicyName[] = [...defaultPolicies, 'validateApiContractRequest'];
const recordSchemaApiValidationPolicies: PolicyName[] = apiValidationPolicies.map(policy =>
  policy === 'checkAuth' ? 'checkRecordSchemaAuth' : policy
);
const noCachePlusDefaultPolicies: PolicyName[] = ['noCache', ...defaultPolicies];
const noCachePlusApiValidationPolicies: PolicyName[] = ['noCache', ...apiValidationPolicies];
const doAttachmentPolicies: PolicyName[] = noCachePlusDefaultPolicies.flatMap(policy =>
  policy === 'checkAuth' ? ['companionAttachmentUploadAuth', policy] : [policy]
);
const publicTranslationPolicies: PolicyName[] = [
  'noCache',
  'brandingAndPortal',
  'checkBrandingValid',
  'setLang',
  'prepWs',
];

const noCachePlusCspNoncePolicy: PolicyName[] = ['noCache', 'contentSecurityPolicy'];

// Check browser authentication before bearer middleware assigns req.user.
const namedQueryMutationPolicies = noCachePlusApiValidationPolicies.flatMap(policy =>
  policy === 'isWebServiceAuthenticated' ? ['namedQueryMutationCsrf', policy] : [policy]
);

// These browser endpoints validate in GenerationModelService and return translated raw JSON errors.
const generationModelAdminPolicies = ['noCache', 'generationModelAdmin',
  ...defaultPolicies.filter(policy => policy !== 'isWebServiceAuthenticated')];

export function buildContractApiPolicies(
  apiRoutes: readonly ApiRouteDefinition[] = registerCoreApiRoutes()
): PoliciesConfig {
  return apiRoutes.reduce((acc, route) => {
    if (route.controller === 'webservice/FigshareAdminController') {
      // Never allow bearer authentication to promote a request to a session.
      const chain = ['noCache', 'figshareAdminSession',
        ...apiValidationPolicies.filter(policy => policy !== 'isWebServiceAuthenticated')];
      acc[route.controller] = { ...(acc[route.controller] as ControllerPolicies), '*': chain, [route.action]: chain };
      return acc;
    }
    const controllerPolicies = acc[route.controller] as ControllerPolicies | undefined;
    acc[route.controller] = {
      '*': ['GenerationModelAdminController', 'GenerationProfileAdminController'].includes(route.controller) ? generationModelAdminPolicies : noCachePlusDefaultPolicies,
      ...(controllerPolicies ?? {}),
      [route.action]:
        ['GenerationModelAdminController', 'GenerationProfileAdminController'].includes(route.controller)
          ? generationModelAdminPolicies
          : route.controller === 'webservice/RecordGraphqlController'
          ? noCachePlusApiValidationPolicies.map(policy => (policy === 'checkAuth' ? 'checkRecordGraphqlAuth' : policy))
          : route.controller === 'webservice/NamedQueryController' &&
              ['preparePromotion', 'prepareSavedExploration', 'savedExplorations'].includes(route.action)
            ? [
                ...(route.method === 'get' ? [] : (['namedQueryMutationCsrf'] as PolicyName[])),
                ...noCachePlusApiValidationPolicies.filter(policy => policy !== 'isWebServiceAuthenticated'),
              ]
            : route.controller === 'webservice/NamedQueryController' &&
                ['createQuery', 'updateQuery', 'deleteQuery'].includes(route.action)
              ? namedQueryMutationPolicies
              : route.controller === 'webservice/ReportController' &&
                  ['createConfig', 'updateConfig', 'deleteConfig'].includes(route.action)
                ? namedQueryMutationPolicies
                : noCachePlusApiValidationPolicies,
    };
    return acc;
  }, {} as PoliciesConfig);
}

export function mergeContractApiPolicies(
  targetPolicies: PoliciesConfig,
  apiRoutes: readonly ApiRouteDefinition[]
): PoliciesConfig {
  const routePolicies = buildContractApiPolicies(apiRoutes);
  Object.entries(routePolicies).forEach(([controllerName, controllerPolicy]) => {
    if (controllerName === '*' || typeof controllerPolicy !== 'object' || Array.isArray(controllerPolicy)) {
      targetPolicies[controllerName] = controllerPolicy;
      return;
    }

    const existingPolicy = targetPolicies[controllerName];
    targetPolicies[controllerName] = {
      ...(typeof existingPolicy === 'object' && !Array.isArray(existingPolicy) ? existingPolicy : {}),
      ...controllerPolicy,
    };
  });
  return targetPolicies;
}

const contractApiPolicies = buildContractApiPolicies();
const recordSchemaControllerPolicies = contractApiPolicies['webservice/RecordSchemaController'] as ControllerPolicies;

export const policies: PoliciesConfig = {
  // Saved definitions are a browser-admin surface. Do not promote bearer credentials
  // after the CSRF policy has decided whether this is a session mutation.
  SavedGridController: {
    '*': [
      'noCache',
      'namedQueryMutationCsrf',
      ...defaultPolicies.filter(policy => policy !== 'isWebServiceAuthenticated'),
    ],
  },
  EmailTemplateAdminController: {
    '*': ['noCache', 'emailTemplateAdmin', ...defaultPolicies],
    // The page follows the portal's normal sign-in flow (checkAuth redirects to login);
    // the Admin check still runs afterwards. JSON endpoints keep the early typed 403.
    page: ['noCache', ...defaultPolicies, 'emailTemplateAdmin'],
  },
  UserController: {
    '*': noCachePlusDefaultPolicies,
    localLogin: noCachePlusCspNoncePolicy,
    aafLogin: noCachePlusCspNoncePolicy,
    openidConnectLogin: noCachePlusCspNoncePolicy,
    beginOidc: noCachePlusCspNoncePolicy,
    info: ['noCache', 'isAuthenticated', 'contentSecurityPolicy'],
  },
  RenderViewController: {
    render: noCachePlusDefaultPolicies,
  },
  GenerationController: {
    '*': noCachePlusDefaultPolicies,
  },
  'webservice/RecordController': {
    '*': noCachePlusDefaultPolicies,
  },
  'webservice/BrandingController': {
    '*': noCachePlusDefaultPolicies,
  },
  BrandingController: {
    // Public immutable font delivery is portal-independent and sessionless:
    // brand-scoped policies (brandingAndPortal, checkBrandingValid) assume
    // /:branding/:portal/... URLs and must not run for /fonts/branding/...,
    // and no authentication may be required.
    renderFont: ['contentSecurityPolicy'],
  },
  ...contractApiPolicies,
  AdminController: {
    ...(contractApiPolicies.AdminController as ControllerPolicies),
    figshareSyncIndex: ['noCache', 'figshareAdminSession',
      ...defaultPolicies.filter(policy => policy !== 'isWebServiceAuthenticated')],
  },
  GenerationProfileAdminController: {
    ...(contractApiPolicies.GenerationProfileAdminController as ControllerPolicies),
    page: ['noCache', ...defaultPolicies.filter(policy => policy !== 'isWebServiceAuthenticated'), 'generationModelAdmin'],
  },
  GenerationModelAdminController: {
    ...(contractApiPolicies.GenerationModelAdminController as ControllerPolicies),
    page: ['noCache', ...defaultPolicies.filter(policy => policy !== 'isWebServiceAuthenticated'), 'generationModelAdmin'],
  },
  // Preserve the route-scoped Companion guard alongside generated record policies.
  RecordController: {
    ...(contractApiPolicies.RecordController as ControllerPolicies),
    '*': noCachePlusDefaultPolicies,
    doAttachment: doAttachmentPolicies,
  },
  'webservice/RecordSchemaController': {
    ...recordSchemaControllerPolicies,
    create: recordSchemaApiValidationPolicies,
    update: recordSchemaApiValidationPolicies,
    immutable: recordSchemaApiValidationPolicies,
  },
  DynamicAssetController: {
    '*': noCachePlusDefaultPolicies,
  },
  TranslationController: {
    ...(contractApiPolicies.TranslationController as ControllerPolicies),
    '*': noCachePlusDefaultPolicies,
    getNamespace: publicTranslationPolicies,
  },
  '*': defaultPolicies,
};
