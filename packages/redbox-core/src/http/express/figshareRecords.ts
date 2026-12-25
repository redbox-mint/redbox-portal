import { randomUUID } from 'node:crypto';
import express, { type ErrorRequestHandler, type Request, type RequestHandler, type Response, type Router } from 'express';
import { figshareAdminApiRoutes, figshareAdminSnapshotInput } from '../../api-routes/groups/figshare-admin';
import { validateApiRouteRequest } from '../../api-routes/validation';
import type { PoliciesConfig } from '../../config/policies.config';
import type { createWebAdministration } from '../../integrations/figshare/web-administration';
import { FigshareAdminError } from '../../services/figshare-v2/admin-decision';
import { failures, isAdminFailure } from '../../services/figshare-v2/admin-failures';
import { inspectionSchema, outcomeSchema, queueSchema, reconciliationSchema, reviewSchema } from '../../services/figshare-v2/admin-panel';
import { httpAction } from './action';
import { browserSession } from './actors';
import { bindHttpPolicies, requestContext, resolveEffectivePolicies } from './policies';
import { denialResponses } from './responses';

export const figshareRecordRoutes = figshareAdminApiRoutes;
const headers = { 'Cache-Control': 'private, no-store' };
type Failure = keyof typeof failures;
interface BoundaryInput {
  enabled(brand: string): boolean;
  portals: readonly string[];
  csrf: { protect: RequestHandler };
  translate(brand: string, language: string, key: string): string;
  diagnostic(correlationId: string): void;
}

function missing(res: Response) {
  res.set(headers).status(404).end();
}

export function createFigshareBoundary(input: BoundaryInput) {
  const contexts = new WeakMap<Request, { brand: string; portal: string; verified?: string }>();
  const matches = (req: Request) => contexts.has(req);
  function refuse(req: Request, res: Response, code: Failure) {
    const correlationId = randomUUID();
    const [status, key] = failures[code];
    let title = 'Figshare administration unavailable';
    try {
      const brand = contexts.get(req)?.brand;
      const language = req.session && Reflect.get(req.session, 'langCode');
      if (brand) title = input.translate(brand, typeof language === 'string' ? language : 'en', key) || title;
    } catch { /* Never forward translation failures. */ }
    if (code === 'service_unavailable') {
      try { input.diagnostic(correlationId); } catch { /* Logging must not change the refusal. */ }
    }
    res.set(headers).set('X-Correlation-ID', correlationId).status(status).json({ errors: [{ code, title }], meta: { correlationId } });
  }

  // Match the raw router-relative path before any parameter decoding, logging or body parsing.
  const visibility: RequestHandler = (req, res, next) => {
    const match = /^\/([^/]+)\/([^/]+)\/api\/figshare-admin\/records(?:\/([^/]+)(?:\/(reconcile|previews|apply|outcome))?)?\/?$/i.exec(req.path);
    if (!match || !(match[4] ? req.method === 'POST' : ['GET', 'HEAD'].includes(req.method))) return next();
    res.set(headers);
    let brand: string, portal: string;
    try {
      brand = decodeURIComponent(match[1]);
      portal = decodeURIComponent(match[2]);
    } catch { return missing(res); }
    contexts.set(req, { brand, portal });
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(brand) || !input.portals.includes(portal) || !input.enabled(brand)) return missing(res);
    next();
  };

  const beforePassportSession: RequestHandler = (req, res, next) => {
    const scope = contexts.get(req);
    if (!scope) return next();
    const passport = req.session && Reflect.get(req.session, 'passport');
    const id = passport && typeof passport === 'object' && Reflect.get(passport, 'user');
    if (req.headers.authorization !== undefined || typeof id !== 'string' || !id ||
        Reflect.get(req.session, 'authenticationVersion') !== 6 || req.session.branding !== scope.brand ||
        req.session.portal !== scope.portal) return refuse(req, res, 'unauthenticated');
    const accept = () => {
      scope.verified = id;
      denialResponses.set(req, () => refuse(req, res, 'forbidden_role'));
      next();
    };
    if (req.method !== 'POST') return accept();
    denialResponses.set(req, () => refuse(req, res, 'csrf_invalid'));
    if (!req.headers.origin || !req.headers['x-csrf-token']) return refuse(req, res, 'csrf_invalid');
    input.csrf.protect(req, res, error => error ? next(error) : accept());
  };

  const errors: ErrorRequestHandler = (error, req, res, next) => {
    if (!matches(req)) return next(error);
    if (res.headersSent) return;
    refuse(req, res, error instanceof URIError ? 'invalid_input' : 'service_unavailable');
  };
  return { visibility, matches, beforePassportSession, errors, refuse, scope: (req: Request) => contexts.get(req) };
}

// JSON.parse keeps only the last occurrence. Compare decoded keys in each object before that loss.
const json = express.json({
  limit: '16kb', inflate: false,
  verify(_req, _res, buffer, encoding) {
    if (encoding !== 'utf-8') throw new Error('Invalid encoding');
    const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    const stack: Set<string>[] = [];
    for (const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}]/g)) {
      if (token === '{') stack.push(new Set());
      else if (token === '}') stack.pop();
      else if (token.endsWith(':')) {
        const keys = stack.at(-1);
        const key = JSON.parse(token.slice(0, -1));
        if (!keys || keys.has(key)) throw new Error('Invalid key');
        keys.add(key);
      }
    }
  },
});

interface Inputs {
  boundary: ReturnType<typeof createFigshareBoundary>;
  administration(): ReturnType<typeof createWebAdministration>;
  adminId(id: string, name: string): string | undefined;
  policies: Readonly<Record<string, RequestHandler>>;
  policyConfiguration: PoliciesConfig;
}

export function mountFigshareRecords(router: Router, input: Inputs) {
  const { refuse, scope } = input.boundary;
  const session: RequestHandler = (req, res, next) => {
    const current = scope(req);
    if (!current?.verified || !req.isAuthenticated?.() || req.headers.authorization !== undefined ||
        current.verified !== Reflect.get(req.user ?? {}, 'id')) return refuse(req, res, 'unauthenticated');
    if (current.brand !== req.params.branding || current.portal !== req.params.portal) return missing(res);
    denialResponses.set(req, () => missing(res));
    next();
  };
  const figshareadminsession: RequestHandler = (req, res, next) => {
    const { brand, actor, portal } = requestContext(req);
    if (!brand.name || brand.name !== req.params.branding || portal !== req.params.portal) return missing(res);
    if (!actor || !browserSession(req, actor) || actor.id !== scope(req)?.verified ||
        req.session.branding !== brand.name || req.session.portal !== portal) return refuse(req, res, 'unauthenticated');
    const admin = input.adminId(brand.id, brand.name);
    if (!admin || !actor.roles.some(role => role.brandId === brand.id && role.id === admin)) return refuse(req, res, 'forbidden_role');
    denialResponses.set(req, () => refuse(req, res, 'forbidden_role'));
    next();
  };
  const parse: RequestHandler = (req, res, next) => {
    if (req.method !== 'POST') return next();
    if (!req.is('application/json')) return refuse(req, res, 'invalid_input');
    json(req, res, error => error ? refuse(req, res, 'invalid_input') : next());
  };
  const mandatory = ['nocache', 'brandingandportal', 'browseractor', 'figshareadminsession', 'checkauth'];
  const bindings = figshareRecordRoutes.map(route => {
    const effective = resolveEffectivePolicies(route, input.policyConfiguration);
    const chain = bindHttpPolicies([...mandatory, ...effective.filter(name => !name || !mandatory.includes(name))],
      { ...input.policies, figshareadminsession });
    return { route, chain };
  });
  for (const { route, chain } of bindings) {
    router[route.method](route.path, session, ...chain, parse, httpAction(async (req, res) => {
      const { actor, brand } = requestContext(req);
      if (!actor || !brand.name) return refuse(req, res, 'unauthenticated');
      const principal = { brandId: brand.id, brandName: brand.name, userId: actor.id, username: actor.username };
      // Read the full query, including repeated names beyond the framework parser's key limit.
      const start = req.url.indexOf('?');
      const raw = start < 0 ? '' : req.url.slice(start); // URLSearchParams consumes the first '?' itself.
      try { decodeURIComponent(raw); } catch { return refuse(req, res, 'invalid_input'); }
      const params = new URLSearchParams(raw);
      if (params.size !== new Set(params.keys()).size) return refuse(req, res, 'invalid_input');
      const validated = validateApiRouteRequest({
        params: req.params, headers: req.headers, body: req.body, query: Object.fromEntries(params),
      }, route);
      if (!validated.valid) return refuse(req, res, 'invalid_input');
      const { body, query } = validated;
      const oid = validated.params.oid ?? '';
      if (typeof oid !== 'string') return refuse(req, res, 'invalid_input');
      try {
        const domain = input.administration();
        let data;
        switch (route.action) {
          case 'queue': data = queueSchema.parse(await domain.queue(principal, query)); break;
          case 'inspect': data = inspectionSchema.parse(await domain.inspect(principal, oid)); break;
          case 'reconcile':
            data = reconciliationSchema.parse(await domain.reconcile(principal, oid, figshareAdminSnapshotInput.parse(body).snapshot));
            break;
          case 'preview': data = reviewSchema.parse(await domain.preview(principal, oid, body)); break;
          case 'apply': {
            const result = outcomeSchema.parse(await domain.apply(principal, oid, body));
            if (result.state === 'expired') return refuse(req, res, 'preview_expired');
            if (result.state === 'rejected') return refuse(req, res, result.code);
            data = result;
            break;
          }
          case 'outcome': data = outcomeSchema.parse(await domain.outcome(principal, oid, body)); break;
          default: return refuse(req, res, 'service_unavailable');
        }
        res.set(headers).json({ data, meta: {} });
      } catch (error) {
        refuse(req, res, error instanceof FigshareAdminError && typeof error.code === 'string' && isAdminFailure(error.code)
          ? error.code : 'service_unavailable');
      }
    }));
  }
}
