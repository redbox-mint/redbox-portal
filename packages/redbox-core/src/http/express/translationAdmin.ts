import express, { type ErrorRequestHandler, type Request, type RequestHandler, type Response, type Router } from 'express';
import { adminTranslationApiRoutes } from '../../api-routes/groups/admin-translation';
import { translateAdministration, translationFailure, type TranslationAdminInput } from '../actions/translationAdmin';
import { readAction } from './readActions';
import type { PathRules } from '../../authorization/PathRules';
import type { PoliciesConfig } from '../../config/policies.config';
import { browserSession } from './actors';
import { httpAction } from './action';
import { bindHttpPolicies, requestContext, resolveEffectivePolicies } from './policies';
import { apiNoCacheHeaders, denialResponses } from './responses';

export const translationAdminRoutes = adminTranslationApiRoutes;
const headers = { ...apiNoCacheHeaders, 'Cache-Control': 'private, no-store' };
const ordinary = express.json({ limit: '1mb', inflate: false });
const escapedImport = express.json({ limit: '5mb', inflate: false });
const imports = /^\/[^/]+\/[^/]+\/admin\/translation\/[^/]+\/[^/]+\/import\/(preview|apply)\/?$/i;

export function translationAdminRequest(req: Request): boolean {
  if (req.method === 'POST') return imports.test(req.path) ||
    /^\/[^/]+\/[^/]+\/admin\/translation\/[^/]+\/[^/]+\/(display-name|revert)\/?$/i.test(req.path);
  return (req.method === 'GET' || req.method === 'HEAD') &&
    /^\/[^/]+\/[^/]+\/admin\/translation\/(languages|[^/]+\/[^/]+\/(editor|export))\/?$/i.test(req.path);
}

function refuse(res: Response, status: number): void {
  const result = translationFailure(status);
  res.set(headers).status(status).json(result.body);
}

export const translationAdminParser: RequestHandler = (req, res, next) => {
  if (!translationAdminRequest(req)) return next();
  res.set(headers);
  denialResponses.set(req, () => refuse(res, 403));
  if (req.headers.authorization !== undefined) return refuse(res, 403);
  if (req.method !== 'POST') return next();
  if (!req.is('application/json')) return refuse(res, 400);
  const parse = imports.test(req.path) ? escapedImport : ordinary;
  parse(req, res, error => {
    if (error) return refuse(res, error.status === 413 ? 413 : 400);
    next();
  });
};

export const translationAdminErrors: ErrorRequestHandler = (error, req, res, next) => {
  if (!translationAdminRequest(req) || res.headersSent) return next(error);
  refuse(res, error instanceof URIError ? 400 : 500);
};

interface Inputs extends TranslationAdminInput {
  adminId(id: string, name: string): string | undefined;
  pathRules: Pick<PathRules, 'getRulesFromPath' | 'canRead' | 'canWrite'>;
  policies: Readonly<Record<string, RequestHandler>>;
  policyConfiguration: PoliciesConfig;
  csrf: { protect: RequestHandler };
}

export function mountTranslationAdmin(router: Router, input: Inputs) {
  const translationadmin: RequestHandler = (req, res, next) => {
    const { brand, portal, actor } = requestContext(req);
    const admin = brand.name && input.adminId(brand.id, brand.name);
    if (!admin || !actor || !browserSession(req, actor) || brand.name !== req.params.branding ||
        req.session.branding !== brand.name || req.session.portal !== portal || portal !== req.params.portal ||
        !actor.roles.some(role => role.brandId === brand.id && role.id === admin)) return refuse(res, 403);
    const rules = input.pathRules.getRulesFromPath(req.path, brand);
    if (!rules?.length || !(req.method === 'POST' ? input.pathRules.canWrite(rules, actor.roles, brand.name)
      : input.pathRules.canRead(rules, actor.roles, brand.name))) return refuse(res, 403);
    next();
  };
  const mandatory = ['nocache', 'brandingandportal', 'browseractor', 'translationadmin', 'checkauth'];
  for (const route of translationAdminRoutes) {
    const effective = resolveEffectivePolicies(route, input.policyConfiguration);
    const chain = bindHttpPolicies([...mandatory, ...effective.filter(name => !name || !mandatory.includes(name))],
      { ...input.policies, translationadmin });
    // All seven declarations carry csrf. Browser downloads and safe reads do not submit tokens.
    router[route.method](route.path, ...chain, ...(route.method === 'post' && route.csrf ? [input.csrf.protect] : []),
      httpAction((req, res) => readAction(req, res, {}, facts => translateAdministration(input, route.action, facts),
        () => translationFailure(500))));
  }
}
