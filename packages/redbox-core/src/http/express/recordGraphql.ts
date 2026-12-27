import type { RequestHandler, Router } from 'express';
import type { PoliciesConfig } from '../../config/policies.config';
import { httpAction } from './middleware';
import { bindHttpPolicies, policyAuthFailures, resolveEffectivePolicies } from './policies';
import { readAction } from './readActions';
import { executeGraphql, graphqlDenial, responseHeaders, type GraphqlReadInput } from '../actions/editorReads';
import { recordGraphqlRoutes } from '../readRoutes';
export { recordGraphqlRoutes };

export function mountRecordGraphqlRoutes(router: Router, input: GraphqlReadInput & {
  policies: Readonly<Record<string, RequestHandler>>;
  policyConfiguration: PoliciesConfig;
  csrf: { apiProtect: RequestHandler };
}): void {
  for (const route of recordGraphqlRoutes) {
    const policies = bindHttpPolicies(resolveEffectivePolicies(route, input.policyConfiguration), input.policies);
    router.post(route.path, (req, res, next) => {
      policyAuthFailures.set(req, status => {
        const denial = graphqlDenial(status);
        res.set(denial.headers).status(denial.status).json(denial.body);
      });
      next();
    }, ...policies, input.csrf.apiProtect, httpAction(async (req, res) => {
      res.set(responseHeaders);
      await readAction(req, res, {}, facts => executeGraphql(input, facts, route));
    }));
  }
}
