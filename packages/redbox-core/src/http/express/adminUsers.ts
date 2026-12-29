import type { RequestHandler, Router } from 'express';
import type { PoliciesConfig } from '../../config/policies.config';
import { adminUsersApiRoutes } from '../../api-routes/groups/admin-users';
import { referenceErrors } from '../actions/reference';
import { administerUsers, type AdminUserInput } from '../actions/adminUsers';
import { readAction } from './readActions';
import { browserSession } from './actors';
import { httpAction } from './middleware';
import { bindHttpPolicies, resolveEffectivePolicies } from './policies';
import { sendApiErrors } from './responses';

export const adminUserRoutes = adminUsersApiRoutes;
interface Inputs extends AdminUserInput {
  policies: Readonly<Record<string, RequestHandler>>;
  policyConfiguration: PoliciesConfig;
  csrf: { protect: RequestHandler };
}

export function mountAdminUsers(router: Router, input: Inputs) {
  const session: RequestHandler = (req, res, next) => {
    if (req.headers.authorization !== undefined || !req.isAuthenticated?.()) {
      sendApiErrors(req, res, 401, [{ detail: 'Browser session required' }]);
      return;
    }
    next();
  };
  const mandatory = ['nocache', 'brandingandportal', 'adminusersession', 'iswebserviceauthenticated', 'brandactor', 'checkauth'];
  for (const route of adminUserRoutes) {
    const effective = resolveEffectivePolicies(route, input.policyConfiguration);
    const chain = bindHttpPolicies([...new Set([...mandatory, ...effective])], { ...input.policies, adminusersession: session });
    router[route.method](route.path, ...chain, ...(route.method === 'post' && route.csrf ? [input.csrf.protect] : []),
      httpAction((req, res) => readAction(req, res, {}, facts => administerUsers(input, facts, {
        browser: !!facts.context.actor && browserSession(req, facts.context.actor),
        branding: req.session?.branding, portal: req.session?.portal,
        roles: req.user && Reflect.get(req.user, 'roles'), path: req.path, json: !!req.is('application/json'),
      }, route, route.action, route.method === 'post' ? 'post' : 'get'),
        facts => referenceErrors(facts, 500, [{ detail: 'Administration request failed' }]))));
  }
}
