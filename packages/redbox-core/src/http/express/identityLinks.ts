import type { Router, RequestHandler } from 'express';
import type { PoliciesConfig } from '../../config/policies.config';
import type { createHttpCsrf } from './csrf';
import { bindHttpPolicies, resolveEffectivePolicies } from './policies';
import { httpAction } from './middleware';
import { readAction } from './readActions';
import * as actions from '../actions/identityLinks';
import { identityLinkRoutes as declarations, portalIdentityLinkRoutes } from '../identityRoutes';
export { portalIdentityLinkRoutes };
export const identityLinkRoutes = declarations;
export interface IdentityLinksHttpInput extends actions.IdentityLinksInput {
  readonly composedAdminUsers?: boolean;
  readonly csrf: Pick<ReturnType<typeof createHttpCsrf>, 'protect' | 'apiProtect'>;
  readonly policyConfiguration: PoliciesConfig;
  readonly policies: Readonly<Record<string, RequestHandler>>;
}
const operations = {
  listUsers: actions.listUsers,
  getUser: actions.getUser,
  getUsers: actions.getUsers,
  searchLinkCandidates: actions.searchLinkCandidates,
  getUserLinks: actions.getUserLinks,
  getUserAudit: actions.getUserAudit,
  linkAccounts: actions.linkAccounts,
};
export function mountIdentityLinkRoutes(router: Router, input: IdentityLinksHttpInput): void {
  for (const route of input.composedAdminUsers ? portalIdentityLinkRoutes : identityLinkRoutes) {
    const action = Object.entries(operations).find(([name]) => name === route.action)?.[1];
    if (!action) throw new Error('Missing identity action');
    router[route.method](
      route.path,
      ...bindHttpPolicies(resolveEffectivePolicies(route, input.policyConfiguration), input.policies),
      ...(route.method === 'get' ? [] : [route.path.includes('/api/') ? input.csrf.apiProtect : input.csrf.protect]),
      httpAction((req, res) =>
        readAction(
          req,
          res,
          {},
          facts => action(input, facts, 'request' in route ? route : {}),
          (facts, error) => actions.identityLinkFailure(input, facts, error)
        )
      )
    );
  }
}
