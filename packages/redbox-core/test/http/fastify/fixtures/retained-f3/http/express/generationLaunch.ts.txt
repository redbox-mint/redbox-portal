import type { GenerationExecuteRequest as Execution } from '@researchdatabox/sails-ng-common';
import { receiveDocument } from './generationUpload';
import express, { type ErrorRequestHandler, type Request, type RequestHandler, type Response, type Router } from 'express';
import type { portalGenerationLaunch } from '../../application/portal/generationLaunch';
import type { PathRules } from '../../authorization/PathRules';
import type { PoliciesConfig } from '../../config/policies.config';
import { GENERATION_ERROR_CODES, GenerationError } from '../../model/generation';
import { httpAction } from './action';
import { browserSession } from './actors';
import { bindHttpPolicies, requestContext, resolveEffectivePolicies } from './policies';
import { apiVersion, denialResponses, sendApiData } from './responses';

export const generationLaunchRoutes = [
  { method: 'post', path: '/:branding/:portal/generation/launch', controller: 'GenerationController', action: 'launch' },
  { method: 'get', path: '/:branding/:portal/generation/runs/:id', controller: 'GenerationController', action: 'getRun' },
  { method: 'post', path: '/:branding/:portal/generation/runs/:id/documents', controller: 'GenerationController', action: 'addDocument' },
  { method: 'delete', path: '/:branding/:portal/generation/runs/:id/documents/:documentId', controller: 'GenerationController', action: 'removeDocument' },
  { method: 'post', path: '/:branding/:portal/generation/runs/:id/execute', controller: 'GenerationController', action: 'execute' },
  { method: 'post', path: '/:branding/:portal/generation/runs/:id/cancel', controller: 'GenerationController', action: 'cancel' },
  { method: 'post', path: '/:branding/:portal/generation/runs/:id/commit', controller: 'GenerationController', action: 'commit' },
  { method: 'get', path: '/:branding/:portal/record/:oid/generation-provenance', controller: 'GenerationController', action: 'getProvenance' },
  { method: 'post', path: '/:branding/:portal/generation/provenance/:id/review', controller: 'GenerationController', action: 'reviewProvenance' },
] as const;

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
  const code = error instanceof GenerationError && GENERATION_ERROR_CODES.includes(error.code)
    ? error.code : 'GENERATION_PROVIDER_UNAVAILABLE';
  const safe = new GenerationError(code, 'Generation failed', error instanceof GenerationError && error.retryable === true);
  const value = safe.toSafeJSON();
  res.status(status ?? safe.status).json(apiVersion(req) === '2.0'
    ? { errors: [{ code, detail: value.messageKey }], meta: {} } : { error: value });
}

function invalid(): never {
  throw new GenerationError('GENERATION_REQUEST_INVALID', 'Invalid generation parameters');
}

function identifier(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > 200 || value.trim() !== value || /[/?#\\]/.test(value)) invalid();
  return value;
}

function shape(value: unknown, keys?: string[]): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      (keys && Object.keys(value).some(key => !keys.includes(key)))) invalid();
}

// Profile identifiers are JSON values, not URL segments. Preserve exact pinned spelling.
function profileId(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 200) invalid();
  return value;
}

function execution(body: unknown): Execution {
  shape(body, ['answers', 'sourceOid', 'targetForm', 'targetDraft', 'documentIds', 'documentsReviewed', 'documentNotes']);
  shape(body.targetForm, ['recordType', 'formName', 'mode']);
  shape(body.targetDraft);
  const { targetForm, answers, sourceOid, documentIds, documentsReviewed, documentNotes } = body;
  if (targetForm.mode !== 'create' || !Array.isArray(answers) ||
      (documentsReviewed !== undefined && typeof documentsReviewed !== 'boolean') ||
      (documentNotes !== undefined && (typeof documentNotes !== 'string' || documentNotes.length > 2000)) ||
      (documentIds !== undefined && (!Array.isArray(documentIds) || new Set(documentIds).size !== documentIds.length))) invalid();
  const reviewed = answers.map(answer => {
    shape(answer, ['id', 'value']);
    const { value } = answer;
    if (value != null && typeof value !== 'string' && typeof value !== 'boolean' &&
        !(Array.isArray(value) && value.every(item => typeof item === 'string'))) invalid();
    return { id: profileId(answer.id), value: value === undefined ? null : value };
  });
  if (new Set(reviewed.map(answer => answer.id)).size !== reviewed.length) invalid();
  return {
    answers: reviewed, targetDraft: body.targetDraft,
    targetForm: { recordType: profileId(targetForm.recordType), mode: 'create',
      ...(targetForm.formName === undefined ? {} : { formName: profileId(targetForm.formName) }) },
    sourceOid: sourceOid == null ? sourceOid : identifier(sourceOid),
    documentIds: documentIds?.map(identifier), documentsReviewed, documentNotes,
  };
}

function receipt(body: unknown) {
  shape(body, ['targetOid', 'candidateDigest', 'appliedFieldIds', 'reviewedFieldIds']);
  const { targetOid, candidateDigest, appliedFieldIds, reviewedFieldIds } = body;
  if (typeof candidateDigest !== 'string' || !/^[a-f0-9]{64}$/.test(candidateDigest) ||
      !Array.isArray(appliedFieldIds) || appliedFieldIds.length > 100 ||
      !Array.isArray(reviewedFieldIds) || reviewedFieldIds.length > 100) invalid();
  const applied = appliedFieldIds.map(profileId);
  const reviewed = reviewedFieldIds.map(profileId);
  const ids = new Set(applied);
  if (ids.size !== applied.length || new Set(reviewed).size !== reviewed.length ||
      reviewed.some(id => !ids.has(id))) invalid();
  return { targetOid: identifier(targetOid), candidateDigest, appliedFieldIds: applied, reviewedFieldIds: reviewed };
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
          const send = (data: unknown, status = 200) => {
            if (controller.signal.aborted) return report(req, res, new GenerationError('GENERATION_PROVIDER_UNAVAILABLE', 'Operation interrupted'));
            if (!res.destroyed) sendApiData(req, res, data, status);
          };
          const id = route.action === 'launch' ? undefined : identifier(route.action === 'getProvenance' ? req.params.oid : req.params.id);
          const documentId = route.action === 'removeDocument' ? identifier(req.params.documentId) : undefined;
          if ((documentRequest(req) || submissionRequest(req)) && (!/^[a-z0-9_-]+$/i.test(id!) || (documentId && !/^[a-z0-9_-]+$/i.test(documentId)))) invalid();
          const createService = authorizeService(req, input, controller.signal, id);
          const body = req.body;
          if (!id && (!body || Array.isArray(body) || Object.keys(body).some(key => !['bindingKey', 'sourceOid'].includes(key)))) invalid();
          if (!id && (typeof body.bindingKey !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(body.bindingKey))) invalid();
          const key = !id ? identifier(body.bindingKey) : undefined;
          const source = !id && body.sourceOid !== undefined ? identifier(body.sourceOid) : undefined;
          const executeInput = route.action === 'execute' ? execution(body) : undefined;
          const commitInput = route.action === 'commit' ? receipt(body) : undefined;
          if (route.action === 'cancel' || route.action === 'reviewProvenance') shape(body, []);
          const service = createService();
          switch (route.action) {
            case 'launch': return send(await service.launch(key!, source), 201);
            case 'addDocument': return send(await service.addDocument(id!, limit => receiveDocument(req, limit, controller.signal)), 201);
            case 'removeDocument': return send(await service.removeDocument(id!, documentId!));
            case 'execute': return send(await service.execute(id!, executeInput!), 202);
            case 'cancel': return send(await service.cancel(id!));
            case 'commit': return send(await service.commit(id!, commitInput!));
            case 'getProvenance': return send(await service.getProvenance(id!));
            case 'reviewProvenance': return send(await service.reviewProvenance(id!));
            case 'getRun': return send(await service.getRun(id!));
          }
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
