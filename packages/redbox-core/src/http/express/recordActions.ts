import type { Services as Identity } from '../../identity/Users';
import type { Services as Roles } from '../../identity/Roles';
import type { RequestHandler, Router } from 'express';
import type { PoliciesConfig } from '../../config/policies.config';
import { httpAction } from './middleware';
import { bindHttpPolicies, resolveEffectivePolicies } from './policies';
import { readAction } from './readActions';
import { party, partyActionFailure, related, type PartyInput, type RelatedInput } from '../actions/recordActions';
import { partyImportRoutes, relatedRoutes } from '../mutationRoutes';
export { partyImportRoutes };
export { relatedRoutes };
type Inputs = PartyInput & RelatedInput & {
  csrf: { protect: RequestHandler };
  policies: Readonly<Record<string, RequestHandler>>;
  policyConfiguration: PoliciesConfig;
};

export function partyAdministrator(
  roles: Pick<Roles.RoleOperations, 'getRoleByName'>,
  users: Pick<Identity.Users, 'hasRole'>
): Inputs['isAdmin'] {
  return (brand, user) => {
    const role = roles.getRoleByName(brand, 'Admin');
    if (!brand.id || !role?.id) return false;
    const membership = users.hasRole(user, role);
    return user.roles.some(item => item === membership && item.id === String(role.id) && item.branding?.id === brand.id);
  };
}

export function mountRecordActions(router: Router, input: Inputs): void {
  const privateResponse: RequestHandler = (_req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
  };
  for (const route of relatedRoutes) {
    const browser = route.method === 'post';
    router[route.method](route.path, privateResponse,
      ...bindHttpPolicies(resolveEffectivePolicies(route, input.policyConfiguration), input.policies),
      ...(browser ? [input.csrf.protect] : []),
      httpAction((req, res) => readAction(req, res, {}, facts => related(facts, input, route, browser))));
  }
  for (const route of partyImportRoutes) {
    router.post(route.path, privateResponse, ...bindHttpPolicies(resolveEffectivePolicies(route, input.policyConfiguration), input.policies),
      input.csrf.protect, httpAction((req, res) => readAction(req, res, {}, facts =>
        party(facts, input, route, {
          read: () => req.session.partyImport,
          store: ticket => { req.session.partyImport = ticket; },
          clear: async () => {
            delete req.session.partyImport;
            await new Promise<void>((resolve, reject) => req.session.save(error => error ? reject(error) : resolve()));
          },
        }, !!req.is('application/json')), partyActionFailure)));
  }
}
