import { generationProfileAdminRoutes as profiles } from '../../api-routes/groups/ai-profiles';
import type { portalGenerationProfiles } from '../../application/portal/generationProfiles';
import express, { type ErrorRequestHandler, type Request, type RequestHandler, type Response, type Router } from 'express';
import { generationModelAdminRoutes as registered } from '../../api-routes/groups/ai-models';
import type { portalGenerationModels } from '../../application/portal/generationModels';
import type { PoliciesConfig } from '../../config/policies.config';
import { GENERATION_ERROR_CODES, GenerationError } from '../../model/generation';
import { parseAdminInput, publishModelSchema } from '../../services/generation/model-admin-validation';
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
  const code = error instanceof GenerationError && GENERATION_ERROR_CODES.includes(error.code) ? error.code :
    error instanceof Error && 'code' in error && error.code === 'E_UNIQUE' ? 'GENERATION_TARGET_CONFLICT' : 'GENERATION_PROVIDER_UNAVAILABLE';
  const safe = new GenerationError(code, 'Model operation failed', error instanceof GenerationError && error.retryable === true);
  res.status(safe.status).json({ error: { code, retryable: safe.retryable,
    messageKey: errorPrefix(req) + code.toLowerCase().replaceAll('_', '-') } });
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
          const actor = context.actor!.id;
          const param = (key: string) => {
            const value = req.params[key];
            if (typeof value !== 'string' || !value || value.length > 200)
              throw new GenerationError('GENERATION_REQUEST_INVALID', 'Invalid identifier');
            return value;
          };
          const send = (value: unknown) => {
            if (!controller.signal.aborted && !res.destroyed) res.status(200).json(value);
          };
          if (route.controller === 'GenerationProfileAdminController') {
            const service = input.profiles!(brand, controller.signal, req);
            switch (route.action) {
              case 'overview': return send(await service.overview(brand));
              case 'create': return send(await service.create(brand, req.body, actor));
              case 'duplicate': return send(await service.duplicate(brand, param('key'), req.body, actor));
              case 'remove': return send(await service.remove(brand, param('key')));
              case 'save': return send(await service.save(brand, param('versionId'), req.body, actor));
              case 'publish': return send(await service.publish(brand, param('versionId'), req.body, actor));
              case 'newVersion': return send(await service.newVersion(brand, param('versionId'), actor));
              case 'retire': return send(await service.retire(brand, param('versionId'), actor));
              case 'discard': return send(await service.discard(brand, param('versionId')));
              case 'runTests': return send(await service.runTests(brand, param('versionId'), actor));
              default: throw new GenerationError('GENERATION_ACTION_NOT_AVAILABLE', 'Unknown profile action');
            }
          }
          const service = input.models(brand, controller.signal, req);
          switch (route.action) {
            case 'overview': return send(await service.adminOverview(brand));
            case 'createConnection': return send(await service.saveAdminConnection(brand, req.body, actor));
            case 'updateConnection': return send(await service.saveAdminConnection(brand, req.body, actor, param('connectionId')));
            case 'testConnection': return send(await service.testConnectionDraft(brand, actor, req.body));
            case 'createModel': return send(await service.createModel(brand, req.body, actor));
            case 'newVersion': return send(await service.newDeploymentVersion(brand, param('deploymentId'), actor));
            case 'updateDraft': return send(await service.updateDeploymentDraft(brand, param('deploymentId'), req.body));
            case 'publish': return send(await service.publishDeployment(brand, param('deploymentId'), actor,
              parseAdminInput(publishModelSchema, req.body).expectedContentHash));
            case 'retire': return send(await service.retireDeployment(brand, param('deploymentId')));
            case 'deleteConnection': return send(await service.deleteConnection(brand, param('connectionId')));
            case 'discardDraft': return send(await service.discardDeployment(brand, param('deploymentId')));
            case 'deleteModel': return send(await service.deleteModel(brand, param('key')));
            case 'tryPrompt': return send(await service.tryPrompt(brand, actor, req.body));
            default: throw new GenerationError('GENERATION_ACTION_NOT_AVAILABLE', 'Unknown model action');
          }
        } catch (error) {
          report(req, res, error);
        } finally {
          req.off('aborted', abort);
          res.off('close', abort);
        }
      }));
  }
}
