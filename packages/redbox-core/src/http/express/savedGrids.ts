import express, { type ErrorRequestHandler, type Request, type RequestHandler, type Router } from 'express';
import type { ZodType } from 'zod';
import type { PathRules } from '../../authorization/PathRules';
import type { PoliciesConfig } from '../../config/policies.config';
import { BrandingModel } from '../../model/storage/BrandingModel';
import type { SavedGrids } from '../../queries/SavedGrids';
import { SavedGridError, savedGridId } from '../../queries/savedGrid';
import { createBody, updateBody, deleteBody, savedGridSchemaQuery, stageRecordType } from '../../queries/savedGridInputs';
import { publishedExplorations } from '../../services/named-query/owned-explorer';
import { httpAction } from './action';
import { browserSession, userFromActor } from './actors';
import { bindHttpPolicies, requestContext, resolveEffectivePolicies } from './policies';
import { assistanceHeaders, sendQueryRefusal } from './queryContext';
import { apiVersion, denialResponses } from './responses';

const base = '/:branding/:portal/app/data-grids';
export const savedGridRoutes = ([
  ['get', '', 'list'],
  ['post', '', 'create'],
  ['get', '/schema', 'schema'],
  ['get', '/scopes/:recordType', 'stages'],
  ['get', '/:gridId', 'read'],
  ['put', '/:gridId', 'update'],
  ['delete', '/:gridId', 'remove'],
] as const).map(([method, suffix, action]) => ({ method, path: base + suffix, controller: 'SavedGridController', action }));

interface Inputs {
  grids: SavedGrids;
  listForBrand: Parameters<typeof publishedExplorations>[2];
  adminId(id: string, name: string): string | undefined;
  pathRules: Pick<PathRules, 'getRulesFromPath' | 'canRead' | 'canWrite'>;
  policies: Readonly<Record<string, RequestHandler>>;
  policyConfiguration: PoliciesConfig;
  csrf: { protect: RequestHandler };
}

export function savedGridRequest(req: Request): boolean {
  return /^\/[^/]+\/[^/]+\/app\/data-grids(?:\/|$)/i.test(req.path);
}

// Keep documents and variables out of ordinary parsing, diagnostics and request logging.
const json = express.json({ limit: 131072, inflate: false });
export const savedGridParser: RequestHandler = (req, res, next) => {
  if (!savedGridRequest(req)) return next();
  res.set(assistanceHeaders);
  const deny = () => sendQueryRefusal(req, res, 403, { code: 'auth-required' });
  denialResponses.set(req, deny);
  if (req.headers.authorization !== undefined) return deny();
  if (!['POST', 'PUT', 'DELETE'].includes(req.method)) return next();
  if (!req.is('application/json')) return sendQueryRefusal(req, res, 400, { code: 'invalid-definition' });
  json(req, res, error => {
    if (error) return sendQueryRefusal(req, res, error.status === 413 ? 413 : 400, { code: 'invalid-definition' });
    next();
  });
};

export function savedGridErrors(translate: (code: string) => string): ErrorRequestHandler {
  return (error, req, res, next) => {
    if (!savedGridRequest(req) || res.headersSent) return next(error);
    if (error instanceof URIError) return sendQueryRefusal(req, res, 400, { code: 'invalid-definition' });
    const { status, code } = error instanceof SavedGridError ? error : { status: 500, code: 'persistence-failed' };
    res.status(status).set(assistanceHeaders);
    if (apiVersion(req) !== '2.0') return res.json({ message: code, details: '' });

    let title = code;
    try {
      const translated = translate(code);
      if (translated?.trim()) title = translated;
    } catch {
      // Keep the safe domain code when translation resources are unavailable.
    }
    res.json({ errors: [{ status: String(status), code, title }], meta: {} });
  };
}

function parse<T>(schema: ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new SavedGridError(400, 'invalid-definition');
  return result.data;
}

export function mountSavedGrids(router: Router, input: Inputs): void {
  const gridadmin: RequestHandler = (req, res, next) => {
    const { brand, actor, portal } = requestContext(req);
    const admin = brand.name && input.adminId(brand.id, brand.name);
    // One browser session may use several configured portals within its own brand.
    if (!actor || !admin || !browserSession(req, actor) || req.session.branding !== brand.name ||
        brand.name !== req.params.branding || portal !== req.params.portal ||
        !actor.roles.some(role => role.brandId === brand.id && role.id === admin))
      return sendQueryRefusal(req, res, 403, { code: 'auth-required' });
    next();
  };
  const namedquerymutationcsrf: RequestHandler = (req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD') return next();
    input.csrf.protect(req, res, next);
  };
  const required = ['nocache', 'brandingandportal', 'browseractor', 'gridadmin', 'namedquerymutationcsrf', 'checkauth'];
  for (const route of savedGridRoutes) {
    const effective = resolveEffectivePolicies(route, input.policyConfiguration);
    const chain = bindHttpPolicies([...required, ...effective.filter(name => !name || !required.includes(name))],
      { ...input.policies, gridadmin, namedquerymutationcsrf });
    router[route.method](route.path, ...chain, httpAction(async (req, res) => {
      const { brand: snapshot, portal, actor } = requestContext(req);
      const brand = Object.assign(new BrandingModel(), snapshot);
      const rules = input.pathRules.getRulesFromPath(req.path, brand);
      const roles = actor?.roles.filter(role => role.brandId === brand.id);
      if (!actor || !roles || !rules?.length || !(route.method === 'get'
        ? input.pathRules.canRead(rules, roles, brand.name)
        : input.pathRules.canWrite(rules, roles, brand.name)))
        return sendQueryRefusal(req, res, 403, { code: 'auth-required' });
      const scope = { brandId: brand.id, portal };
      const user = userFromActor(actor);
      const caller = { brand, portal, user: { ...user }, roles: user.roles };
      const publish = async (grid: Awaited<ReturnType<SavedGrids['read']>>) =>
        (await publishedExplorations(scope, [grid], input.listForBrand))[0];
      const grids = input.grids;
      let data: unknown;
      switch (route.action) {
        case 'list': {
          const after = req.query.after === undefined ? undefined : parse(savedGridId, req.query.after);
          const page = await grids.list(scope, after);
          data = { ...page, grids: await publishedExplorations(scope, page.grids, input.listForBrand) };
          break;
        }
        case 'schema': {
          const { recordType, workflowStage } = parse(savedGridSchemaQuery, req.query);
          if (workflowStage && !recordType) throw new SavedGridError(400, 'invalid-definition');
          data = await grids.schema(caller, recordType
            ? { recordType, ...(workflowStage ? { workflowStages: [workflowStage] } : {}) } : undefined);
          break;
        }
        case 'stages':
          data = await grids.stages(caller, parse(stageRecordType, req.params.recordType));
          break;
        case 'read':
          data = await publish(await grids.read(scope, parse(savedGridId, req.params.gridId)));
          break;
        case 'create':
          data = await publish(await grids.create(scope, parse(createBody, req.body).definition, caller));
          break;
        case 'update': {
          const body = parse(updateBody, req.body);
          data = await publish(await grids.update(scope, parse(savedGridId, req.params.gridId), body.revision, body.definition, caller));
          break;
        }
        case 'remove':
          data = await grids.remove(scope, parse(savedGridId, req.params.gridId), parse(deleteBody, req.body).revision);
          break;
      }
      res.set(assistanceHeaders).json(apiVersion(req) === '2.0' ? { data, meta: {} } : data);
    }));
  }
}
