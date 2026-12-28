import { figshareScope, type createFigsharePageAccess } from './figsharePages';
import { browserSession } from './actors';
import { requestGrants } from './routeFormGrants';
import { apiVersion } from './responses';
import _ from 'lodash';
import { browserPage, pageOperation, type BrowserPageInput } from '../../pages/browser';
import { preparePageRendering, type PageRequest } from '../../pages/rendering';
import type { Router, RequestHandler, Request, Response } from 'express';
import type { RecordTypes } from '../../recordTypes';
import type { createHttpCsrf } from './csrf';
import type { PoliciesConfig } from '../../config/policies.config';
import { bindHttpPolicies, resolveEffectivePolicies, requestContext } from './policies';
import { httpAction } from './middleware';

import { pageRoutes } from '../pageRoutes';
export { pageRoutes } from '../pageRoutes';
export interface PagesHttpInput extends BrowserPageInput {
  emailAdmin?: RequestHandler;
  figshareAccess?: ReturnType<typeof createFigsharePageAccess>;
  recordTypes: Pick<RecordTypes, 'get'>;
  csrf: Pick<ReturnType<typeof createHttpCsrf>, 'generateToken' | 'protect'>;
  policies: Readonly<Record<string, RequestHandler>>;
  policyConfiguration: PoliciesConfig;
}

export const pageRootRoute = { method: 'all' as const, path: '/' };
export function mountPageRoot(router: Router, rootContext: string, target: string): void {
  if (!/^\/[A-Za-z0-9_/-]+$/.test(target) || target.startsWith('//') || target.includes('..'))
    throw new TypeError('Page root requires a local deployment redirect.');
  router.all(pageRootRoute.path, (_req, res) =>
    res
      .set({ 'Cache-Control': 'no-store, no-cache, must-revalidate', Pragma: 'no-cache', Expires: '0' })
      .redirect(rootContext + target)
  );
}

export async function canShowFigshare(req: Request, input: Pick<PagesHttpInput, 'settings' | 'figshareAccess'>): Promise<boolean> {
  if (input.figshareAccess) return await input.figshareAccess.status(req) === 200;
  const { brand, actor } = requestContext(req);
  if (!actor || req.headers.authorization !== undefined || !req.isAuthenticated?.() ||
      _.get(req.session, 'passport.user') !== actor.id ||
      !actor.roles.some(role => role.brandId === brand.id && role.name === 'Admin')) return false;
  return _.get(await input.settings(brand), 'figsharePublishing.administrationEnabled') === true;
}

export function mountPageRoutes(router: Router, input: PagesHttpInput): void {
  const bindings = pageRoutes.map(route => {
    const access = route.action === 'figshareSyncIndex' ? input.figshareAccess : undefined;
    const email = route.controller === 'EmailTemplateAdminController';
    const mandatory = access ? [
      'nocache', 'brandingandportal', 'figsharevisibility', 'browseractor', 'figshareadminsession', 'brandactor', 'checkauth',
    ] : [
      'nocache',
      'brandingandportal',
      'browseractor',
      ...(route.access === 'public' ? [] : ['browserauthenticated', 'brandactor']),
      'checkauth',
      ...(email ? ['emailtemplateadmin'] : []),
    ];
    return {
      route,
      policies: bindHttpPolicies(
        [...new Set([...mandatory, ...resolveEffectivePolicies(route, input.policyConfiguration)])],
        email ? {
          ...input.policies,
          emailtemplateadmin: input.emailAdmin ?? ((_req, res) => { res.status(403).end(); }),
          browserauthenticated: (req, res, next) => {
            if (!requestContext(req).actor && req.get('content-type')?.split(';', 1)[0].trim().toLowerCase() === 'application/json') return res.status(403).end();
            return input.policies.browserauthenticated(req, res, next);
          },
        } : access ? { ...input.policies, figsharevisibility: access.visibility, figshareadminsession: access.authorize } : input.policies
      ),
    };
  });
  for (const { route, policies } of bindings) {
    const { operation, mode } = pageOperation(route);
    router[route.method](
      route.path,
      ...policies,
      (req, res, next) =>
        ['GET', 'HEAD', 'OPTIONS'].includes(req.method) ? next() : input.csrf.protect(req, res, next),
      httpAction(async (req, res) => {
        if (route.action === 'figshareSyncIndex' && !input.figshareAccess) {
          res.set('Cache-Control', 'no-store');
          if (!await canShowFigshare(req, input)) {
            res.status(404).end();
            return;
          }
        }
        const result = await browserPage(
          expressPageRequest(req, res, input),
          input,
          route,
          operation,
          headers => res.set(headers),
          mode
        );
        if (result.status === 302) res.redirect(result.headers.Location);
        else {
          res.status(result.status).set(result.headers);
          if (result.body === undefined) res.end();
          else res.send(result.body);
        }
      })
    );
  }
}

function expressPageRequest(req: Request, res: Response, input: PagesHttpInput): PageRequest {
  const context = requestContext(req);
  const { brand, actor, portal } = context;
  const originalScope = !input.figshareAccess || figshareScope(req);
  return {
    context,
    params: req.params,
    query: req.query,
    body: req.body,
    session: req.session,
    browserSession: !!actor && browserSession(req, actor),
    grants: requestGrants(req, input.routeForms),
    get version() { return apiVersion(req); },
    languageCookie(language) { if (!res.headersSent) res.cookie?.('lng', language); },
    showFigshare: async () => {
      if (!originalScope) return false;
      try {
        if (input.figshareAccess) {
          const route = pageRoutes.find(item => item.action === 'figshareSyncIndex');
          if (!route || !actor || resolveEffectivePolicies(route, input.policyConfiguration).includes(false)) return false;
          const path = '/' + brand.name + '/' + portal + '/' + route.view;
          const rules = input.pathRules.getRulesFromPath(path, brand);
          if (rules && !input.pathRules.canRead(rules, actor.roles, brand.name ?? '')) return false;
        }
        return await canShowFigshare(req, input);
      } catch {
        return false;
      }
    },
    url: req.url,
    originalUrl: req.originalUrl,
    path: req.path,
    csrfToken: () => input.csrf.generateToken(req),
    acceptsHtml: () => req.accepts(['html', 'json']) === 'html',
  };
}

/** Express transport boundary for the shared page renderer. */
export async function preparePage(req: Request, res: Response, input: PagesHttpInput) {
  const page = await preparePageRendering(
    expressPageRequest(req, res, input),
    input,
    headers => res.set(headers)
  );
  return {
    ...page,
    error(status: 403 | 404 | 500, data?: { message: string; detailedMessage: string }): void {
      if (res.headersSent || res.writableEnded) {
        res.destroy();
        return;
      }
      const result = page.error(status, data);
      res.status(result.status).set(result.headers);
      if (result.body === undefined) res.json();
      else res.type(result.headers['Content-Type'].split(';')[0]).send(result.body);
    },
  };
}

/** Mount after dynamic and static delivery so only unmatched branded pages reach it. */
export function mountPageNotFound(router: Router, input: PagesHttpInput): void {
  router.all(
    '/:branding/:portal{/*pageNotFound}',
    // Leave OPTIONS to Express's accumulated method response before page policies
    // or rendering can turn an otherwise matched API path into a 404/redirect.
    (req, _res, next) => next(req.method === 'OPTIONS' ? 'route' : undefined),
    ...bindHttpPolicies(['nocache', 'brandingandportal', 'browseractor', 'checkauth'], input.policies),
    (req, res, next) => (['GET', 'HEAD', 'OPTIONS'].includes(req.method) ? next() : input.csrf.protect(req, res, next)),
    httpAction(async (req, res) => {
      const { brand, actor } = requestContext(req);
      if (actor && !actor.roles.some(role => role.brandId === brand.id)) {
        res.status(403).end();
        return;
      }
      if (Object.values(req.query).some(value => typeof value !== 'string')) {
        res.status(400).end();
        return;
      }
      (await preparePage(req, res, input)).error(404);
    })
  );
}

/** Authentication callbacks use the same branded, CSP-protected error artifacts as pages. */
export async function sendPageAuthenticationFailure(
  req: Request,
  res: Response,
  input: PagesHttpInput,
  reason: 'authorized-email-denied' | 'authentication-rejected'
): Promise<void> {
  (await preparePage(req, res, input)).error(403, {
    message: 'error-auth',
    detailedMessage:
      reason === 'authorized-email-denied'
        ? reason
        : 'There was an issue with your user credentials, please try again.',
  });
}
