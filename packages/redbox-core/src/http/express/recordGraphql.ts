import type { RequestHandler, Router } from 'express';
import type { PathRules } from '../../authorization/PathRules';
import type { PoliciesConfig } from '../../config/policies.config';
import { recordGraphqlApiRoutes } from '../../api-routes/groups/record-graphql';
import { validateApiRouteRequest } from '../../api-routes/validation';
import { BrandingModel } from '../../model/storage/BrandingModel';
import { graphqlFailure, type Services } from '../../record-graphql/RecordGraphql';
import { userFromActor } from './actors';
import { httpAction } from './middleware';
import { bindHttpPolicies, policyAuthFailures, requestContext, resolveEffectivePolicies } from './policies';
import { verifiedQueryCaller } from './queryContext';
import { sendApiValidationErrors } from './responses';

const authFailure = (status: 401 | 403) => status === 401
  ? graphqlFailure(401, 'UNAUTHENTICATED', 'Authentication is required.')
  : graphqlFailure(403, 'FORBIDDEN', 'GraphQL route access is denied.');
const responseHeaders = { 'Cache-Control': 'private, no-store', Vary: 'Authorization, Cookie, Accept' };

export const recordGraphqlRoutes = recordGraphqlApiRoutes;

export function mountRecordGraphqlRoutes(router: Router, input: {
  policies: Readonly<Record<string, RequestHandler>>;
  policyConfiguration: PoliciesConfig;
  csrf: { apiProtect: RequestHandler };
  pathRules: Pick<PathRules, 'getRulesFromPath' | 'canRead'>;
  graphql: Pick<Services.RecordGraphql, 'execute'>;
}): void {
  for (const route of recordGraphqlRoutes) {
    const policies = bindHttpPolicies(resolveEffectivePolicies(route, input.policyConfiguration), input.policies);
    router.post(route.path, (req, res, next) => {
      policyAuthFailures.set(req, status => {
        res.set(responseHeaders).status(status).type('application/graphql-response+json').json(authFailure(status).data);
      });
      next();
    }, ...policies, input.csrf.apiProtect, httpAction(async (req, res) => {
      res.set(responseHeaders);
      const { actor, brand: scope, portal } = requestContext(req);
      const brand = Object.assign(new BrandingModel(), scope);
      const caller = actor && verifiedQueryCaller(req, brand, portal, userFromActor(actor));
      let result = authFailure(401);
      if (caller && actor) {
        const rules = input.pathRules.getRulesFromPath(req.path, brand);
        // GraphQL requires an explicit read rule even when the general route policy permits missing rules.
        if (!rules?.length || !input.pathRules.canRead(rules, actor.roles, brand.name)) {
          result = authFailure(403);
        } else {
          const validated = validateApiRouteRequest(req, route);
          if (!validated.valid) {
            sendApiValidationErrors(req, res, validated.issues);
            return;
          }
          try {
            result = await input.graphql.execute(caller, validated.body);
          } catch {
            result = graphqlFailure(503, 'UNAVAILABLE', 'Record GraphQL is unavailable.');
          }
        }
      }
      res.status(result.status).type('application/graphql-response+json').json(result.data);
    }));
  }
}
