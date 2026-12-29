import type { RequestHandler, Router } from 'express';
import { sessionQueryCsrf } from './queryContext';
import { readAction } from './readActions';
import { queryWriteRoutes } from '../mutationRoutes';
import { write, queryWriteFailure, type QueryWriteInput } from '../actions/queryWrites';
export { queryWriteRoutes };
import type { PoliciesConfig } from '../../config/policies.config';
import type { createHttpCsrf } from './csrf';
import { bindHttpPolicies, resolveEffectivePolicies } from './policies';
import { httpAction } from './middleware';

export interface QueryWriteHttpInput extends QueryWriteInput {
  readonly csrf: Pick<ReturnType<typeof createHttpCsrf>, 'protect' | 'apiProtect'>;
  readonly policyConfiguration: PoliciesConfig;
  readonly policies: Readonly<Record<string, RequestHandler>>;
}
/** Metadata mutations reuse the SR-033 modules and retain their tenant-qualified repository keys. */
export function mountQueryWriteRoutes(router: Router, input: QueryWriteHttpInput): void {
  for (const route of queryWriteRoutes) {
    const browser = route.controller === 'ReportController';
    router[route.method](
      route.path,
      ...bindHttpPolicies(resolveEffectivePolicies(route, input.policyConfiguration), input.policies),
      browser ? input.csrf.protect : sessionQueryCsrf(input.csrf, true),
      httpAction((req, res) => readAction(req, res, {},
        facts => write(input, facts, route, route.action),
        (facts, error) => queryWriteFailure(input, facts, error, route.controller === 'webservice/NamedQueryController')
      ))
    );
  }
}
