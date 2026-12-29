import { generationProfileAdminRoutes as profiles } from '../../api-routes/groups/ai-profiles';
import type { portalGenerationProfiles } from '../../application/portal/generationProfiles';
import express, { type ErrorRequestHandler, type Request, type RequestHandler, type Response, type Router } from 'express';
import { generationModelAdminRoutes as registered } from '../../api-routes/groups/ai-models';
import type { portalGenerationModels } from '../../application/portal/generationModels';
import type { PoliciesConfig } from '../../config/policies.config';
import { administerGeneration, modelFailure } from '../actions/generationModels';
import { httpAction } from './action';
import { browserSession } from './actors';
import { bindHttpPolicies, requestContext, resolveEffectivePolicies } from './policies';
import { denialResponses } from './responses';

export const generationModelAdminRoutes = registered;
export const generationProfileAdminRoutes = profiles;
interface Inputs {
  profiles?: ReturnType<typeof portalGenerationProfiles>;
  models: ReturnType<typeof portalGenerationModels>;
  adminId(id: string, name: string): string | undefined;
  policies: Readonly<Record<string, RequestHandler>>;
  policyConfiguration: PoliciesConfig;
  csrf: { protect: RequestHandler };
}

export function modelRequest(req: Request) {
  return /^\/[^/]+\/[^/]+\/app\/ai-(?:models|profiles)(?:\/|$)/i.test(req.path);
}

function errorPrefix(req: Request) {
  return /^\/[^/]+\/[^/]+\/app\/ai-profiles(?:\/|$)/i.test(req.path) ? 'ai-profiles-error-' : 'ai-models-provider-error-';
}

function failure(req: Request, res: Response, status: number) {
  const code = status === 403 ? 'GENERATION_SOURCE_FORBIDDEN' : 'GENERATION_REQUEST_INVALID';
  res.status(status).json({ error: { code, retryable: false, messageKey: errorPrefix(req) + code.toLowerCase().replaceAll('_', '-') } });
}

function report(req: Request, res: Response, error: unknown) {
  if (res.destroyed || res.writableEnded) return;
  if (res.headersSent) return void res.destroy();
  const failure = modelFailure(error, errorPrefix(req) === 'ai-profiles-error-');
  res.status(failure.status).json(failure.body);
}

export const modelErrors: ErrorRequestHandler = (error, req, res, next) => {
  if (!modelRequest(req)) return next(error);
  if (error instanceof URIError && !res.headersSent) return failure(req, res, 400);
  report(req, res, error);
};

export function modelParser(limit: number): RequestHandler {
  const parse = express.json({ strict: true, limit, inflate: false });
  return (req, res, next) => {
    if (!modelRequest(req)) return next();
    const set = res.setHeader.bind(res);
    res.setHeader = (name, value) => set(name, name.toLowerCase() === 'cache-control' ? 'private, no-store' : value);
    res.set({ 'Cache-Control': 'private, no-store', Pragma: 'no-cache', Expires: '0' });
    denialResponses.set(req, () => failure(req, res, 403));
    if (req.headers.authorization !== undefined) return failure(req, res, 403);
    if ((req.headers['transfer-encoding'] || Number(req.headers['content-length']) > 0) && !req.is('application/json'))
      return failure(req, res, 400);
    parse(req, res, error => {
      if (error) return failure(req, res, error.type === 'entity.too.large' ? 413 : 400);
      if (Array.isArray(req.body)) return failure(req, res, 400);
      next();
    });
  };
}

export function mountGenerationModels(router: Router, input: Inputs) {
  const generationmodeladmin: RequestHandler = (req, res, next) => {
    const { actor, brand, portal } = requestContext(req);
    const admin = brand.name && input.adminId(brand.id, brand.name);
    if (!admin || !actor || !browserSession(req, actor) || brand.name !== req.params.branding || portal !== req.params.portal ||
        !actor.roles.some(role => role.id === admin && role.brandId === brand.id)) return failure(req, res, 403);
    next();
  };
  const policies: Readonly<Record<string, RequestHandler>> = { ...input.policies, generationmodeladmin };
  const mandatory = ['nocache', 'brandingandportal', 'browseractor', 'generationmodeladmin', 'checkauth'];
  const routes = input.profiles ? [...generationModelAdminRoutes, ...generationProfileAdminRoutes] : generationModelAdminRoutes;
  const bindings = routes.map(route => {
    const effective = resolveEffectivePolicies(route, input.policyConfiguration);
    const names = [...mandatory, ...effective.filter(name => !name || !mandatory.includes(name))];
    for (const name of names)
      if (name !== false && !Object.hasOwn(policies, name)) throw new Error('Unbound model policy');
    return { route, chain: bindHttpPolicies(names, policies) };
  });
  for (const { route, chain } of bindings) {
    router[route.method](route.path, ...chain, ...(route.method === 'get' ? [] : [input.csrf.protect]),
      httpAction(async (req, res) => {
        if (req.aborted || res.destroyed || res.writableEnded) return;
        const controller = new AbortController();
        const abort = () => controller.abort();
        req.once('aborted', abort);
        res.once('close', abort);
        try {
          const context = requestContext(req);
          const brand = context.brand.id;
          if (!context.actor) return failure(req, res, 403);
          const result = await administerGeneration(input, route.controller, route.action, req, brand,
            context.actor.id, controller.signal, req);
          if (!controller.signal.aborted && !res.destroyed) res.status(200).json(result);
        } catch (error) {
          report(req, res, error);
        } finally {
          req.off('aborted', abort);
          res.off('close', abort);
        }
      }));
  }
}
