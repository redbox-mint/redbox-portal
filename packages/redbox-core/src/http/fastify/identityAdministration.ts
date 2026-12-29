import { adminUsersApiRoutes } from '../../api-routes/groups/admin-users';
import { adminTranslationApiRoutes } from '../../api-routes/groups/admin-translation';
import type { FastifyRequest, FastifyReply } from 'fastify';
import { readRequest, readAction } from './readActions';
import { identityAdministrationPrelude, identityAdministrationFailure } from '../actions/identityAdministration';
import { identityLinkPrelude } from '../actions/identityLinks';
import { administrationPrelude } from '../actions/administration';
import { coreRouteName, type ResolvedHttpRoute, type RouteBinding } from './routes';
import type { ControllerComposition } from './registration';
import { identityActionValidationRoutes } from '../identityRoutes';
import {
  adminIdentityController, translationAdminController, generationModelAdminController,
  generationProfileAdminController, browserSettingsController,
} from '../controllers/IdentityAdministrationControllers';
import {
  adminIdentityBrowserController, appConfigMutationBrowserController,
  generationModelBrowserController, generationProfileBrowserController,
} from '../controllers/BrowserControllers';

const privateControllers = [
  adminIdentityBrowserController, appConfigMutationBrowserController,
  generationModelBrowserController, generationProfileBrowserController,
  adminIdentityController, translationAdminController, generationModelAdminController,
  generationProfileAdminController, browserSettingsController,
];

/** Only the original browser actions own the endpoint-specific validation response.
 * The plan has already checked that each selected descriptor has exactly one binding. */
export function ownsIdentityValidation(route: ResolvedHttpRoute, controllers: ControllerComposition['controllers']) {
  const target = route.declaration;
  if (route.provider !== '@researchdatabox/redbox-core' || route.replaced || route.aliasOf ||
      target.replaces || route.effectivePolicies.includes(false)) return false;
  const source = identityActionValidationRoutes.find(candidate => candidate === target.api);
  if (!source || target.name !== coreRouteName(source.method, source.path) ||
      target.method !== source.method || target.path !== source.path ||
      target.controller !== source.controller || target.action !== source.action) return false;
  const selected = controllers.find(entry => entry.declaration.name === source.controller);
  return selected?.provider === 'core' && !selected.declaration.replaces &&
    selected.declaration.actions.includes(source.action) &&
    privateControllers.some(factory => factory === selected.declaration);
}

const linkActions = new Set([
  'listUsers',
  'getUser',
  'getUsers',
  'searchLinkCandidates',
  'getUserLinks',
  'getUserAudit',
  'linkAccounts',
]);
/** Only pre-validation guards live here. Every guard is also called by the shared
 * action; complete route replacements keep host-owned validation and preludes. */
export async function identityAdministrationGuard(binding: RouteBinding, request: FastifyRequest, reply: FastifyReply) {
  const { controller, action } = binding.route.declaration;
  const facts = readRequest(request);
  let result;
  try {
    // These routes require the native mandatory session and admin policy chain.
    // They do not use the legacy name-based Admin prelude.
    if (controller === 'GenerationModelAdminController' || controller === 'GenerationProfileAdminController' ||
        adminUsersApiRoutes.some(route => route.controller === controller && route.action === action) ||
        adminTranslationApiRoutes.some(route => route.controller === controller && route.action === action)) return;
    if (controller === 'webservice/AdminController' || controller === 'AppConfigController') result = administrationPrelude(facts, true);
    else if (controller === 'webservice/SiemController') result = administrationPrelude(facts);
    else if (linkActions.has(action)) result = identityLinkPrelude(facts);
    else result = identityAdministrationPrelude(facts, controller === 'UserController');
  } catch (error) {
    result = identityAdministrationFailure(
      { log: { error: () => request.log.error('USER_ADMINISTRATION_FAILED') } },
      facts,
      error,
      controller === 'UserController' && action === 'update'
    );
  }
  if (result) return readAction(request, reply, async () => result, undefined, true);
}
