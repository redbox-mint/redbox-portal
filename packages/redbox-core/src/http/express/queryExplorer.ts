import express, { type ErrorRequestHandler, type Request, type RequestHandler, type Router } from 'express';
import { namedQueryEditorRoutes } from '../../api-routes/groups/named-query';
import { validateApiRouteRequest } from '../../api-routes/validation';
import type { PathRules } from '../../authorization/PathRules';
import type { PoliciesConfig } from '../../config/policies.config';
import { BrandingModel } from '../../model/storage/BrandingModel';
import type { createQueryExplorer } from '../../queries/QueryExplorer';
import type { SavedGridError, SavedGridListOptions } from '../../queries/savedGrid';
import { boundedJsonBytes, NAMED_QUERY_PREVIEW_LIMITS as limits, NamedQueryAssistanceError } from '../../utilities/NamedQueryPreview';
import { httpAction } from './action';
import { browserSession, userFromActor } from './actors';
import { bindHttpPolicies, requestContext, resolveEffectivePolicies } from './policies';
import { assistanceHeaders, sendQueryRefusal } from './queryContext';
import type { QueryWriteHttpInput } from './queryWrites';
import { apiVersion, denialResponses } from './responses';

export const queryExplorerRoutes = namedQueryEditorRoutes.filter(route =>
  ['savedExplorations', 'prepareSavedExploration', 'preparePromotion'].includes(route.action));

interface Inputs {
  explorer: ReturnType<typeof createQueryExplorer>;
  savedGridError: typeof SavedGridError;
  adminId(id: string, name: string): string | undefined;
  canCreate: QueryWriteHttpInput['canCreate'];
  pathRules: Pick<PathRules, 'getRulesFromPath' | 'canRead'>;
  policies: Readonly<Record<string, RequestHandler>>;
  policyConfiguration: PoliciesConfig;
  csrf: { protect: RequestHandler };
}

// The private transport runs before Passport, ordinary parsing and request logging.
export function explorerRequest(req: Request): boolean {
  const method = req.method === 'HEAD' ? 'get' : req.method.toLowerCase();
  const path = req.path.replace(/^\/[^/]+\/[^/]+\//, '/:branding/:portal/').replace(/\/$/, '').toLowerCase();
  return queryExplorerRoutes.some(route => route.method === method && route.path === path);
}

const parse = express.json({ limit: limits.inputBytes, inflate: false });
export const explorerParser: RequestHandler = (req, res, next) => {
  if (!explorerRequest(req)) return next();
  res.set(assistanceHeaders);
  const deny = () => sendQueryRefusal(req, res, 403, { code: 'auth-required' });
  denialResponses.set(req, deny);
  if (req.headers.authorization !== undefined) return deny();
  if (req.method !== 'POST') return next();
  if (!req.is('application/json')) return sendQueryRefusal(req, res, 400, { code: 'invalid-definition' });
  parse(req, res, error => {
    if (error) return sendQueryRefusal(req, res, error.status === 413 ? 413 : 400, { code: 'invalid-definition' });
    next();
  });
};

export const explorerErrors: ErrorRequestHandler = (error, req, res, next) => {
  if (!explorerRequest(req) || res.headersSent) return next(error);
  if (error instanceof URIError) return sendQueryRefusal(req, res, 400, { code: 'invalid-definition' });
  sendQueryRefusal(req, res, 500, { code: 'PROMOTION_UNAVAILABLE' });
};

export function mountQueryExplorer(router: Router, input: Inputs) {
  const exploreradmin: RequestHandler = (req, res, next) => {
    const { brand, portal, actor } = requestContext(req);
    const admin = brand.name && input.adminId(brand.id, brand.name);
    if (!admin || !actor || !browserSession(req, actor) || brand.name !== req.params.branding ||
        req.session.branding !== brand.name || portal !== req.params.portal || req.session.portal !== portal ||
        !actor.roles.some(role => role.brandId === brand.id && role.id === admin))
      return sendQueryRefusal(req, res, 403, { code: 'auth-required' });
    next();
  };
  const mandatory = ['nocache', 'brandingandportal', 'browseractor', 'exploreradmin', 'checkauth'];
  for (const route of queryExplorerRoutes) {
    const effective = resolveEffectivePolicies(route, input.policyConfiguration);
    const chain = bindHttpPolicies([...mandatory, ...effective.filter(name => !name || !mandatory.includes(name))],
      { ...input.policies, exploreradmin });
    router[route.method](route.path, ...chain, ...(route.csrf ? [input.csrf.protect] : []),
      httpAction(async (req, res) => {
        const { brand: snapshot, portal, actor } = requestContext(req);
        const brand = Object.assign(new BrandingModel(), snapshot);
        const rules = input.pathRules.getRulesFromPath(req.path, brand);
        if (!actor || !rules?.length || !input.pathRules.canRead(rules, actor.roles, brand.name))
          return sendQueryRefusal(req, res, 403, { code: 'auth-required' });
        const user = userFromActor(actor);
        const caller = { brand, portal, user: { ...user }, roles: user.roles };
        // Strict parsing keeps the saved revision numeric and rejects extra keys before projection.
        const validated = validateApiRouteRequest(req, route.method === 'post'
          ? { ...route, request: { ...route.request, strictInput: true } } : route);
        if (!validated.valid) return sendQueryRefusal(req, res, 400, { code: 'invalid-definition' });
        if (route.method === 'post' && !input.canCreate(brand, portal, caller.user))
          return sendQueryRefusal(req, res, 403, { code: 'NAMED_QUERY_CREATE_FORBIDDEN' });
        try {
          let data: unknown;
          switch (route.action) {
            case 'savedExplorations': {
              const { q, mode, after } = validated.query as SavedGridListOptions & { after?: string };
              data = await input.explorer.savedExplorations(caller, after, { q, mode });
              break;
            }
            case 'prepareSavedExploration':
              data = await input.explorer.prepareSavedExploration(validated.body, caller);
              break;
            case 'preparePromotion':
              data = await input.explorer.preparePromotion((validated.body as { exploration: unknown }).exploration, caller);
              break;
            default: throw new Error('Unknown explorer operation');
          }
          const output = apiVersion(req) === '2.0' ? { data, meta: {} } : data;
          if (boundedJsonBytes(output, limits.responseBytes) > limits.responseBytes)
            return sendQueryRefusal(req, res, 413, { code: 'RESPONSE_LIMIT' });
          res.set(assistanceHeaders).json(output);
        } catch (error) {
          if (error instanceof input.savedGridError || error instanceof NamedQueryAssistanceError)
            return sendQueryRefusal(req, res, error.status, { code: error.code });
          sendQueryRefusal(req, res, 500, { code: 'PROMOTION_UNAVAILABLE' });
        }
      }));
  }
}
