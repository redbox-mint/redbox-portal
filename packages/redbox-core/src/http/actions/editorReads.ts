import { validateApiRouteRequest } from '../../api-routes/validation';
import type { ApiRouteDefinition } from '../../api-routes/types';
import type { PathRules } from '../../authorization/PathRules';
import { BrandingModel } from '../../model/storage/BrandingModel';
import { graphqlFailure, type Services } from '../../record-graphql/RecordGraphql';
import type { createQueryExplorer } from '../../queries/QueryExplorer';
import type { SavedGridError, SavedGridListOptions } from '../../queries/savedGrid';
import { boundedJsonBytes, NAMED_QUERY_PREVIEW_LIMITS as limits, NamedQueryAssistanceError } from '../../utilities/NamedQueryPreview';
import { userFromActor } from '../actors';
import { safeApiVersion as apiVersion, apiNoCacheHeaders } from '../apiResponses';
import { jsonResult, referenceValidationErrors, type ReferenceResult } from './reference';
import type { ReadFacts } from './readFacts';
import { refusal } from './queryReads';
import { isRecord } from '../../api-routes/helpers';

type Contract = Pick<ApiRouteDefinition, 'request'>;
interface PathInput {
  rootContext?: string;
  pathRules: Pick<PathRules, 'getRulesFromPath' | 'canRead'>;
}
export interface GraphqlReadInput extends PathInput {
  graphql: Pick<Services.RecordGraphql, 'execute'>;
}
export interface ExplorerReadInput extends PathInput {
  explorer: ReturnType<typeof createQueryExplorer>;
  savedGridError: typeof SavedGridError;
  adminId(id: string, name: string): string | undefined;
  canCreate(brand: BrandingModel, portal: string, user: Record<string, unknown>): boolean;
}
function policyPath(req: ReadFacts, input: PathInput) {
  const root = input.rootContext;
  return !req.baseUrl && root && req.path.startsWith(root + '/') ? req.path.slice(root.length) : req.path;
}

export const authFailure = (status: 401 | 403) => status === 401
  ? graphqlFailure(401, 'UNAUTHENTICATED', 'Authentication is required.')
  : graphqlFailure(403, 'FORBIDDEN', 'GraphQL route access is denied.');
export const responseHeaders = { 'Cache-Control': 'private, no-store', Vary: 'Authorization, Cookie, Accept' };


export function graphqlDenial(status: 401 | 403) {
  return jsonResult(authFailure(status).data, status, { ...responseHeaders, 'Content-Type': 'application/graphql-response+json; charset=utf-8' });
}

export async function executeGraphql(input: GraphqlReadInput, req: ReadFacts, route: Contract): Promise<ReferenceResult> {
  const { actor, brand: scope, portal } = req.context;
  const brand = Object.assign(new BrandingModel(), scope);
  const caller = actor && req.verifiedCaller(brand, portal, { ...userFromActor(actor) });
  let result = authFailure(401);
  if (caller && actor) {
    const rules = input.pathRules.getRulesFromPath(policyPath(req, input), brand);
    // GraphQL requires an explicit read rule even when the general route policy permits missing rules.
    if (!rules?.length || !input.pathRules.canRead(rules, actor.roles, brand.name)) {
      result = authFailure(403);
    } else {
      const validated = validateApiRouteRequest(req, route);
      if (!validated.valid) {
        const failure = referenceValidationErrors(req, validated.issues);
        return { ...failure, headers: { ...responseHeaders, ...failure.headers } };
      }
      try {
        result = await input.graphql.execute(caller, validated.body);
      } catch {
        result = graphqlFailure(503, 'UNAVAILABLE', 'Record GraphQL is unavailable.');
      }
    }
  }
  return jsonResult(result.data, result.status, { ...responseHeaders, 'Content-Type': 'application/graphql-response+json; charset=utf-8' });
}

export type ExplorerAction = 'savedExplorations' | 'prepareSavedExploration' | 'preparePromotion';
export async function explore(input: ExplorerReadInput, req: ReadFacts, route: Contract, action: ExplorerAction): Promise<ReferenceResult> {
  const { brand: snapshot, portal, actor } = req.context;
  const admin = snapshot.name && input.adminId(snapshot.id, snapshot.name);
  if (!actor || !admin || !req.browserSession(actor) || snapshot.name !== req.params.branding ||
      req.sessionValue('branding') !== snapshot.name || portal !== req.params.portal ||
      req.sessionValue('portal') !== portal || !actor.roles.some(role => role.brandId === snapshot.id && role.id === admin))
    return refusal(req, 403, { code: 'auth-required' });
  const post = action !== 'savedExplorations';
  const brand = Object.assign(new BrandingModel(), snapshot);
  const rules = input.pathRules.getRulesFromPath(policyPath(req, input), brand);
  if (!rules?.length || !input.pathRules.canRead(rules, actor.roles, brand.name))
    return refusal(req, 403, { code: 'auth-required' });
  const user = userFromActor(actor);
  const caller = { brand, portal, user: { ...user }, roles: user.roles };
  // Strict parsing keeps the saved revision numeric and rejects extra keys before projection.
  const validated = validateApiRouteRequest(req, post
    ? { ...route, request: { ...route.request, strictInput: true } } : route);
  if (!validated.valid) return refusal(req, 400, { code: 'invalid-definition' });
  if (post && !input.canCreate(brand, portal, caller.user))
    return refusal(req, 403, { code: 'NAMED_QUERY_CREATE_FORBIDDEN' });
  try {
    let data: unknown;
    switch (action) {
      case 'savedExplorations': {
        const { q, mode, after } = validated.query as SavedGridListOptions & { after?: string };
        data = await input.explorer.savedExplorations(caller, after, { q, mode });
        break;
      }
      case 'prepareSavedExploration':
        data = await input.explorer.prepareSavedExploration(validated.body, caller);
        break;
      case 'preparePromotion':
        if (!isRecord(validated.body)) return refusal(req, 400, { code: 'invalid-definition' });
        data = await input.explorer.preparePromotion(validated.body.exploration, caller);
        break;
      default: throw new Error('Unknown explorer operation');
    }
    const output = apiVersion(req) === '2.0' ? { data, meta: {} } : data;
    if (boundedJsonBytes(output, limits.responseBytes) > limits.responseBytes)
      return refusal(req, 413, { code: 'RESPONSE_LIMIT' });
    return jsonResult(output, 200, { ...apiNoCacheHeaders, 'Cache-Control': 'no-store' });
  } catch (error) {
    if (error instanceof input.savedGridError || error instanceof NamedQueryAssistanceError)
      return refusal(req, error.status, { code: error.code });
    return refusal(req, 500, { code: 'PROMOTION_UNAVAILABLE' });
  }
}
