import express, { type ErrorRequestHandler, type Request, type RequestHandler, type Router } from 'express';
import type { PoliciesConfig } from '../../config/policies.config';
import { NAMED_QUERY_PREVIEW_LIMITS as limits } from '../../utilities/NamedQueryPreview';
import { httpAction } from './action';
import { browserSession } from './actors';
import { bindHttpPolicies, requestContext, resolveEffectivePolicies } from './policies';
import { assistanceHeaders, sendQueryRefusal } from './queryContext';
import { denialResponses } from './responses';
import { readAction } from './readActions';
import { explore, type ExplorerReadInput } from '../actions/editorReads';
import { queryExplorerRoutes } from '../readRoutes';
export { queryExplorerRoutes };

interface Inputs extends ExplorerReadInput {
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
        const action = route.action;
        if (action !== 'savedExplorations' && action !== 'prepareSavedExploration' && action !== 'preparePromotion')
          throw new Error('Unknown explorer operation');
        await readAction(req, res, {}, facts => explore(input, facts, route, action));
      }));
  }
}
