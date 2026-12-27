import type { Router, RequestHandler } from 'express';
import type { PoliciesConfig } from '../../config/policies.config';
import type { createHttpCsrf } from './csrf';
import { bindHttpPolicies, resolveEffectivePolicies } from './policies';
import { httpAction } from './middleware';
import { readAction } from './readActions';
import * as actions from '../actions/administration';
import { adminOperationRoutes as declarations, browserConfigRoutes } from '../identityRoutes';
export const adminOperationRoutes = declarations;
export interface AdminOperationsHttpInput extends Omit<actions.AdminOperationsInput, 'settings'> {
  readonly settings: actions.AdminOperationsInput['settings'] & actions.BrowserSettingsInput['settings'];
  readonly csrf: Pick<ReturnType<typeof createHttpCsrf>, 'apiProtect' | 'protect'>;
  readonly policies: Readonly<Record<string, RequestHandler>>;
  readonly policyConfiguration: PoliciesConfig;
}
const operations = {
  getAppConfig: actions.getAppConfig,
  refreshCachedResources: actions.refreshCachedResources,
  setAppConfig: actions.setAppConfig,
};
export function mountAdminOperationRoutes(router: Router, input: AdminOperationsHttpInput): void {
  for (const route of adminOperationRoutes) {
    const browser = browserConfigRoutes.some(candidate => candidate === route);
    const action = Object.entries(operations).find(([name]) => name === route.action)?.[1];
    router[route.method](
      route.path,
      ...bindHttpPolicies(resolveEffectivePolicies(route, input.policyConfiguration), input.policies),
      ...(route.action === 'getAppConfig' ? [] : [browser ? input.csrf.protect : input.csrf.apiProtect]),
      httpAction((req, res) =>
        readAction(
          req,
          res,
          {},
          facts => {
            if (browser) return actions.browserSettings(input, facts, route, route.action);
            if (!action) throw new Error('Unknown admin operation');
            return action(input, facts, route);
          },
          (facts, error) => actions.adminOperationFailure(input, facts, error)
        )
      )
    );
  }
}
