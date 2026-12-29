import { generationFailure, runGeneration, identifier } from '../actions/generationLaunch';
import { generationLaunchRoutes } from '../mutationRoutes';
export { generationLaunchRoutes };
import { receiveDocument } from './generationUpload';
import express, { type ErrorRequestHandler, type Request, type RequestHandler, type Response, type Router } from 'express';
import type { portalGenerationLaunch } from '../../application/portal/generationLaunch';
import type { PathRules } from '../../authorization/PathRules';
import type { PoliciesConfig } from '../../config/policies.config';
import { GenerationError } from '../../model/generation';
import { httpAction } from './action';
import { browserSession } from './actors';
import { bindHttpPolicies, requestContext, resolveEffectivePolicies } from './policies';
import { apiVersion, denialResponses, sendApiData } from './responses';

interface Services {
  generation: ReturnType<typeof portalGenerationLaunch>;
  pathRules: Pick<PathRules, 'getRulesFromPath' | 'canRead' | 'canWrite'>;
}

function documentRequest(req: Request) {
  return (req.method === 'POST' && /^\/[^/]+\/[^/]+\/generation\/runs\/[^/]+\/documents\/?$/i.test(req.path)) ||
    (req.method === 'DELETE' && /^\/[^/]+\/[^/]+\/generation\/runs\/[^/]+\/documents\/[^/]+\/?$/i.test(req.path));
}

// Express matches literals before decoding parameters. An encoded spelling of a
// literal is a distinct OID and still needs all of the private history guards.
const recordPrefixes = new Set(['type', 'wfsteps', 'form', 'integrationstatus', 'metadata', 'default', 'delete', 'search']);
function historyRequest(req: Request) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  const match = /^\/[^/]+\/[^/]+\/record\/([^/]+)\/generation-provenance\/?$/i.exec(req.path);
  return !!match && !recordPrefixes.has(match[1].toLowerCase());
}

const historyOnly: RequestHandler = (req, _res, next) => {
  if (!historyRequest(req)) return next('route');
  next();
};

function receiptRequest(req: Request) {
  return req.method === 'POST' &&
    /^\/[^/]+\/[^/]+\/generation\/(runs\/[^/]+\/commit|provenance\/[^/]+\/review)\/?$/i.test(req.path);
}

function submissionRequest(req: Request) {
  if (receiptRequest(req)) return true;
  return req.method === 'POST' && /^\/[^/]+\/[^/]+\/generation\/runs\/[^/]+\/(execute|cancel)\/?$/i.test(req.path);
}

export function generationRequest(req: Request) {
  if (historyRequest(req)) return true;
  if (documentRequest(req)) return true;
  if (submissionRequest(req)) return true;
  return req.method === 'POST'
    ? /^\/[^/]+\/[^/]+\/generation\/launch\/?$/i.test(req.path)
    : (req.method === 'GET' || req.method === 'HEAD') && /^\/[^/]+\/[^/]+\/generation\/runs\/[^/]+\/?$/i.test(req.path);
}

function report(req: Request, res: Response, error: unknown, status?: number) {
  if (res.destroyed || res.writableEnded) return;
  if (res.headersSent) return void res.destroy();
  const result = generationFailure(error, apiVersion(req) === '2.0', status);
  res.status(result.status).json(result.body);
}

export const generationErrors: ErrorRequestHandler = (error, req, res, next) => {
  if (!generationRequest(req)) return next(error);
  report(req, res, error instanceof URIError ? new GenerationError('GENERATION_REQUEST_INVALID', 'Invalid path') : error);
};

export function generationParser(limit: number): RequestHandler {
  const parse = express.json({ strict: true, limit, inflate: false });
  return (req, res, next) => {
    if (!generationRequest(req)) return next();
    const set = res.setHeader.bind(res);
    res.setHeader = (name, value) => set(name, name.toLowerCase() === 'cache-control' ? 'private, no-store' : value);
    res.set({ 'Cache-Control': 'private, no-store', Pragma: 'no-cache', Expires: '0' });
    const denied = () => report(req, res, new GenerationError('GENERATION_SOURCE_FORBIDDEN', 'Access denied'));
    denialResponses.set(req, denied);
    if (req.headers.authorization !== undefined) return denied();
    const malformed = new GenerationError('GENERATION_REQUEST_INVALID', 'Invalid request');
    if (documentRequest(req)) {
      const query = Object.keys(req.query);
      if (query.length > 1 || query.some(key => !['apiVersion', 'apiversion'].includes(key) || typeof req.query[key] !== 'string') ||
          req.headers['content-encoding'] !== undefined ||
          (req.method === 'DELETE' && (req.headers['transfer-encoding'] || Number(req.headers['content-length']) > 0)) ||
          req.rawHeaders.filter((name, index) => index % 2 === 0 && name.toLowerCase() === 'content-type').length > 1)
        return report(req, res, malformed);
      return next();
    }
    if (historyRequest(req) || receiptRequest(req)) {
      const query = Object.values(req.query);
      const version = req.get('x-redbox-api-version');
      if (query.length > 1 || req.headers['content-encoding'] !== undefined ||
          (version !== undefined && !['1.0', '2.0'].includes(version)) ||
          query.some(value => (value !== '1.0' && value !== '2.0') || (version && value !== version)))
        return report(req, res, malformed);
    }
    if (submissionRequest(req) && (Object.keys(req.query).length > 1 || req.headers['content-encoding'] !== undefined ||
        req.rawHeaders.filter((name, index) => index % 2 === 0 && name.toLowerCase() === 'content-type').length !== 1))
      return report(req, res, malformed);
    if (Object.keys(req.query).some(key => !['apiVersion', 'apiversion'].includes(key) || typeof req.query[key] !== 'string') || (req.method === 'POST' ? !req.is('application/json') :
      req.headers['transfer-encoding'] || Number(req.headers['content-length']) > 0)) return report(req, res, malformed);
    parse(req, res, error => {
      if (error) return report(req, res, malformed, error.type === 'entity.too.large' ? 413 : 400);
      next();
    });
  };
}

function authorizeService(req: Request, input: Services, signal: AbortSignal, id?: string) {
  const context = requestContext(req);
  const { actor, brand, portal } = context;
  const rules = input.pathRules;
  const path = '/' + brand.name + '/' + portal + '/generation/' + (id ? 'runs/' + encodeURIComponent(id) : 'launch');
  const mutation = documentRequest(req) || submissionRequest(req);
  const check = () => {
    const matched = rules.getRulesFromPath(mutation || historyRequest(req) ? req.path : path, brand);
    if (!actor || !actor.roles.length || actor.roles.some(role => role.brandId !== brand.id) || !browserSession(req, actor) ||
        !brand.name || brand.name !== req.params.branding || portal !== req.params.portal ||
        req.session.branding !== brand.name || req.session.portal !== portal || !matched?.length ||
        !(id && !mutation ? rules.canRead(matched, actor.roles, brand.name) : rules.canWrite(matched, actor.roles, brand.name)))
      throw new GenerationError('GENERATION_SOURCE_FORBIDDEN', 'Access denied');
  };
  check();
  return () => input.generation(context, signal, check);
}

export function formGeneration(req: Request, input: Services, signal: AbortSignal) {
  return {
    resolveActions: (...args: Parameters<ReturnType<Services['generation']>['resolveActions']>) =>
      authorizeService(req, input, signal)().resolveActions(...args),
    resolveCreateLaunches: (...args: Parameters<ReturnType<Services['generation']>['resolveCreateLaunches']>) =>
      authorizeService(req, input, signal)().resolveCreateLaunches(...args),
    resolveTargetSession: (...args: Parameters<ReturnType<Services['generation']>['resolveTargetSession']>) =>
      authorizeService(req, input, signal, identifier(args[1]))().resolveTargetSession(...args),
  };
}

export function mountGenerationLaunch(router: Router, input: Services & {
  policies: Readonly<Record<string, RequestHandler>>;
  policyConfiguration: PoliciesConfig;
  csrf: { protect: RequestHandler };
}) {
  const mutations = new Set<AbortController>();
  let closing = false;
  const quiesce = () => {
    closing = true;
    for (const request of mutations) request.abort();
  };
  const mandatory = ['nocache', 'brandingandportal', 'browseractor', 'checkauth'];
  for (const route of generationLaunchRoutes) {
    const effective = resolveEffectivePolicies(route, input.policyConfiguration);
    const chain = bindHttpPolicies([...mandatory, ...effective.filter(name => !name || !mandatory.includes(name))], input.policies);
    const guards = route.action === 'getProvenance' ? [historyOnly, ...chain] : chain;
    router[route.method](route.path, ...guards, ...(route.method === 'get' ? [] : [input.csrf.protect]),
      httpAction(async (req, res) => {
        if (req.aborted || res.destroyed || res.writableEnded) return;
        const controller = new AbortController();
        if (documentRequest(req) || submissionRequest(req) || historyRequest(req)) {
          if (closing) return report(req, res, new GenerationError('GENERATION_PROVIDER_UNAVAILABLE', 'Generation draining'));
          mutations.add(controller);
        }
        const abort = () => controller.abort();
        req.once('aborted', abort);
        res.once('close', abort);
        try {
          const context = requestContext(req);
          const result = await runGeneration({
            context, params: req.params, path: req.path, body: req.body,
            browser: () => !!context.actor && browserSession(req, context.actor),
            branding: () => req.session.branding, portal: () => req.session.portal,
          }, input, route.action, controller.signal, limit => receiveDocument(req, limit, controller.signal));
          if (!res.destroyed) sendApiData(req, res, result.data, result.status);
        } catch (error) {
          report(req, res, error);
        } finally {
          mutations.delete(controller);
          req.off('aborted', abort);
          res.off('close', abort);
        }
      }));
  }
  return { quiesce, close: async () => quiesce() };
}
