import type { RequestHandler, Router } from 'express';
import type { PathRules } from '../../authorization/PathRules';
import type { PoliciesConfig } from '../../config/policies.config';
import { recordGraphqlApiRoutes } from '../../api-routes/groups/record-graphql';
import { validateApiRouteRequest } from '../../api-routes/validation';
import { BrandingModel } from '../../model/storage/BrandingModel';
import { graphqlFailure, type Services } from '../../record-graphql/RecordGraphql';
import { userFromActor } from './actors';
import { httpAction } from './middleware';
import { bindHttpPolicies, requestContext, resolveEffectivePolicies } from './policies';
import { verifiedQueryCaller } from './queryContext';
import { sendApiValidationErrors } from './responses';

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
    router.post(route.path, ...policies, input.csrf.apiProtect, httpAction(async (req, res) => {
      res.set({ 'Cache-Control': 'private, no-store', Vary: 'Authorization, Cookie, Accept' });
      const { actor, brand: scope, portal } = requestContext(req);
      const brand = Object.assign(new BrandingModel(), scope);
      const caller = actor && verifiedQueryCaller(req, brand, portal, userFromActor(actor));
      let result = graphqlFailure(401, 'UNAUTHENTICATED', 'Authentication is required.');
      if (caller && actor) {
        const rules = input.pathRules.getRulesFromPath(req.path, brand);
        // GraphQL requires an explicit read rule even when the general route policy permits missing rules.
        if (!rules?.length || !input.pathRules.canRead(rules, actor.roles, brand.name)) {
          result = graphqlFailure(403, 'FORBIDDEN', 'GraphQL route access is denied.');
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
