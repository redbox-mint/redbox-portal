import { sessionQueryCsrf } from './queryContext';
import type { Router, RequestHandler } from 'express';
import type { PoliciesConfig } from '../../config/policies.config';
import * as actions from '../actions/queryReads';
import type { QueryReadInput } from '../actions/queryReads';
import { bindHttpPolicies, resolveEffectivePolicies } from './policies';
import { httpAction } from './middleware';
import { readAction } from './readActions';
import { queryReadRoutes as declarations } from '../readRoutes';
export const queryReadRoutes = declarations;
import type { createHttpCsrf } from './csrf';
export interface QueryReadHttpInput extends QueryReadInput {
  readonly policies: Readonly<Record<string, RequestHandler>>;
  readonly policyConfiguration: PoliciesConfig;
  readonly csrf: Pick<ReturnType<typeof createHttpCsrf>, 'protect' | 'apiProtect'>;
}
function bindQuery(input: QueryReadInput, controller: string, action: string): actions.QueryTarget {
  switch (controller) {
    case 'webservice/ReportController':
      if (action === 'executeNamedQuery' || action === 'listConfigs' || action === 'previewConfig' || action === 'getConfig' || action === 'validateConfig')
        return { controller, action, input };
      break;
    case 'ReportController':
      if (action === 'listConfigs' || action === 'previewConfig' || action === 'getConfig' || action === 'get' || action === 'getResults' || action === 'downloadCSV')
        return { controller, action, input };
      break;
    case 'webservice/NamedQueryController':
      if (action === 'listQueries' || action === 'getCollections' || action === 'getQuery')
        return { controller, action, input };
      break;
    case 'webservice/HarvestRunController':
      if (action === 'listRuns' || action === 'getRun' || action === 'listRunEvents' || action === 'getStatistics' || action === 'listRunChunks')
        return { controller, action, input };
      break;
    case 'webservice/SiemController':
      if (action === 'getConfig' || action === 'getEvents' || action === 'getDeliveryStatus')
        return { controller, action, input };
      break;
    case 'webservice/SearchController':
      if (action === 'search')
        return { controller, action, input };
      break;
    case 'webservice/IntegrationAuditController':
      if (action === 'getAuditLog')
        return { controller, action, input };
      break;
    case 'RecordAuditController':
      if (action === 'getAuditData' || action === 'getPermissionsData' || action === 'getIntegrationAuditData' || action === 'getIntegrationStatusData')
        return { controller, action, input };
      break;
  }
  throw new Error('Unbound query read: ' + controller + '.' + action);
}

export function mountQueryReadRoutes(router: Router, input: QueryReadHttpInput): void {
  for (const route of queryReadRoutes) {
    const target = bindQuery(input, route.controller, route.action);
    const policies = bindHttpPolicies(resolveEffectivePolicies(route, input.policyConfiguration), input.policies);
    router[route.method](
      route.path,
      ...policies,
      ...(route.method === 'post' ? [
        !route.path.includes('/api/') ? input.csrf.protect :
          route.action === 'previewConfig' ? sessionQueryCsrf(input.csrf) : input.csrf.apiProtect,
      ] : []),
      httpAction(async (req, res) => {
        await readAction(req, res, 'request' in route ? route : {},
          (facts, valid) => actions.queryRead(facts, valid, target),
          (facts, error) => actions.queryReadFailure(facts, error, target));
      })
    );
  }
}
