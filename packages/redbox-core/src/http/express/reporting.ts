import express, { type Request, type RequestHandler, type Response, type Router } from 'express';
import { reportingApiRoutes } from '../../api-routes/groups/reporting';
import { validateApiRouteRequest } from '../../api-routes/validation';
import type { PathRules } from '../../authorization/PathRules';
import type { PoliciesConfig } from '../../config/policies.config';
import type { ReportingQuery } from '../../reporting/query';
import { ReportingError, type ReportingApi, type ReportingPrincipal } from '../../reporting/types';
import { browserSession } from './actors';
import { hasVerifiedBearer } from './authentication';
import { httpAction } from './middleware';
import { bindHttpPolicies, pilotPolicyChain, requestContext, resolveEffectivePolicies } from './policies';
import { apiNoCacheHeaders, apiVersion, sendApiData, sendApiErrors, sendApiValidationErrors } from './responses';

export const reportingRoutes = reportingApiRoutes;

interface ReportingInput {
  policies: Readonly<Record<string, RequestHandler>>;
  policyConfiguration: PoliciesConfig;
  csrf: { apiProtect: RequestHandler };
  pathRules: Pick<PathRules, 'getRulesFromPath' | 'canRead'>;
  reporting: {
    resolvePrincipal(brand: string, id: string): Promise<ReportingPrincipal>;
    service: ReportingApi;
  };
  translate(key: string, brand: string, language: string): string;
}

// Keep both operations out of the ordinary request chronicle and its parser.
export function reportingRequest(req: Request): boolean {
  return req.method === 'POST'
    ? /^\/[^/]+\/[^/]+\/api\/reporting\/query\/?$/i.test(req.path)
    : (req.method === 'GET' || req.method === 'HEAD') &&
      /^\/[^/]+\/[^/]+\/api\/reporting\/schema\/[^/]+\/?$/i.test(req.path);
}

const parse = express.json({ limit: '1mb' });
export const reportingParser: RequestHandler = (req, res, next) => {
  if (!reportingRequest(req)) return next();
  res.set(apiNoCacheHeaders);
  if (req.method !== 'POST') return next();
  parse(req, res, error => {
    if (!error) return next();
    if (error.status === 413) return sendApiErrors(req, res, 413, [{ detail: 'Request too large' }]);
    sendApiValidationErrors(req, res, [{ path: 'body', message: 'Invalid JSON' }]);
  });
};

const statuses = {
  INVALID_QUERY: 400, AUTHENTICATION_REQUIRED: 401, FORBIDDEN: 403,
  NOT_FOUND: 404, LIMIT_EXCEEDED: 413, UNAVAILABLE: 503,
} satisfies Record<ReportingError['code'], number>;

function failure(req: Request, res: Response, input: ReportingInput, error: unknown) {
  const code = error instanceof ReportingError && typeof error.code === 'string' && Object.hasOwn(statuses, error.code)
    ? error.code : 'UNAVAILABLE';
  const detail = 'Reporting request could not be completed.';
  if (apiVersion(req) === '1.0') return sendApiErrors(req, res, statuses[code], [{ title: code, detail }]);
  const language = req.session && Reflect.get(req.session, 'langCode');
  let translated = detail;
  try {
    translated = input.translate(detail, String(req.params.branding), typeof language === 'string' ? language : 'en');
  } catch {
    // A translation outage must not replace the safe domain error.
  }
  sendApiErrors(req, res, statuses[code], [{ code, detail: translated }]);
}

export function mountReporting(router: Router, input: ReportingInput): void {
  const mandatory = pilotPolicyChain.map(name => name.toLowerCase());
  for (const route of reportingRoutes) {
    const effective = resolveEffectivePolicies(route, input.policyConfiguration);
    const policies = bindHttpPolicies([...new Set([...mandatory, ...effective])], input.policies);
    router[route.method](route.path, ...policies, ...(route.method === 'post' ? [input.csrf.apiProtect] : []),
      httpAction(async (req, res) => {
        const { actor, brand, portal } = requestContext(req);
        try {
          if (!actor || !actor.id || !actor.username || (req.headers.authorization === undefined
            ? !browserSession(req, actor) : !hasVerifiedBearer(req, actor.id, actor.username)) ||
            (req.user && (Reflect.get(req.user, 'id') !== actor.id || Reflect.get(req.user, 'username') !== actor.username)))
            throw new ReportingError('AUTHENTICATION_REQUIRED');
          if (!brand.name || brand.name !== req.params.branding || portal !== req.params.portal ||
              (req.session?.branding !== undefined && req.session.branding !== brand.name) ||
              (req.session?.portal !== undefined && req.session.portal !== portal))
            throw new ReportingError('FORBIDDEN');
          const rules = input.pathRules.getRulesFromPath(req.path, brand);
          if (!rules?.length || !input.pathRules.canRead(rules, actor.roles, brand.name))
            throw new ReportingError('FORBIDDEN');

          // Never echo Zod messages containing unrecognized caller keys or values.
          if (Object.keys(req.query).some(key => key !== 'apiVersion' && key !== 'apiversion'))
            return sendApiValidationErrors(req, res, [{ path: 'query', message: 'Invalid reporting parameters' }]);
          if (route.method === 'post' && !req.is('application/json'))
            return sendApiValidationErrors(req, res, [{ path: 'body', message: 'Expected JSON' }]);
          const validated = validateApiRouteRequest(req, { ...route, request: { ...route.request, strictInput: true } });
          if (!validated.valid) return sendApiValidationErrors(req, res, validated.issues.map(issue => ({
            path: issue.path, message: 'Invalid reporting request',
          })));

          const principal = await input.reporting.resolvePrincipal(brand.name, actor.id);
          if (principal.user.id !== actor.id || principal.user.username !== actor.username ||
              (actor.type !== undefined && principal.user.type !== actor.type))
            throw new ReportingError('AUTHENTICATION_REQUIRED');
          const currentRules = input.pathRules.getRulesFromPath(req.path, brand);
          if (principal.brand.id !== brand.id || principal.brand.name !== brand.name ||
              !principal.roles.length || !principal.roles.every(role => {
                const owner = typeof role.branding === 'object' ? role.branding?.id : role.branding;
                return owner === brand.id && principal.brand.roles.some(local => local.id === role.id);
              }) || !currentRules?.length || !input.pathRules.canRead(currentRules, principal.roles, brand.name))
            throw new ReportingError('FORBIDDEN');

          switch (route.action) {
            case 'schema':
              return sendApiData(req, res, await input.reporting.service.getReportingSchema(
                principal, { recordType: String(validated.params?.recordType) }, { channel: 'rest' }));
            case 'query':
              return sendApiData(req, res, await input.reporting.service.execute(
                principal, validated.body as ReportingQuery, { channel: 'rest' }));
            default:
              throw new ReportingError('UNAVAILABLE');
          }
        } catch (error) {
          failure(req, res, input, error);
        }
      }));
  }
}
