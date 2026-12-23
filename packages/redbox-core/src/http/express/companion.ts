import type { Request, Router, RequestHandler } from 'express';
import { bindHttpPolicies, pilotPolicyChain, requestContext, resolveEffectivePolicies } from './policies';
import type { PoliciesConfig } from '../../config/policies.config';
import type { createHttpCsrf } from './csrf';
import { httpAction, httpBodyParser } from './middleware';
import type { AuthenticatedActor } from './identity';
import { buildCompanionSendTokenHtml } from './companionSendToken';
/** Preserve the unbranded provider URL using trusted session/deployment brand selection. */
export function mountCompanionRoutes(
  router: Router,
  input: {
    uploads: { handle: RequestHandler };
    path: string;
    /** Canonical browser destination supplied by the application, never request headers. */
    appUrl?: string;
    context(req: Request): { branding: string; portal: string } | undefined;
    policies: Readonly<Record<string, RequestHandler>>;
    policyConfiguration: PoliciesConfig;
    csrf: Pick<ReturnType<typeof createHttpCsrf>, 'apiProtect'>;
    audit(actor: AuthenticatedActor, action: string, context: { brandId: string; method: string }): Promise<unknown>;
  }
): void {
  const policies = bindHttpPolicies(
    [
      ...pilotPolicyChain.map(name => name.toLowerCase()),
      ...resolveEffectivePolicies({ controller: 'CompanionController', action: 'handle' }, input.policyConfiguration),
    ],
    input.policies
  );
  router.all(
    [input.path, input.path + '/{*companionPath}'],
    (req, res, next) => {
      const context = input.context(req);
      if (!context) {
        res.status(403).end();
        return;
      }
      Object.assign(req.params, context);
      next();
    },
    httpBodyParser(undefined, false),
    ...policies,
    (req, res, next) => {
      if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) next();
      else input.csrf.apiProtect(req, res, next);
    },
    httpAction(async (req, res, next) => {
      if (
        req.method === 'POST' &&
        [input.path + '/url/meta', input.path + '/url/get'].includes(req.path) &&
        (!req.body || typeof req.body.url !== 'string')
      ) {
        res.status(400).json({ message: 'Invalid URL request' });
        return;
      }
      const relative = req.path.slice(input.path.length).split('/').filter(Boolean);
      if (req.method === 'GET' && input.appUrl && relative.length === 2 && relative[1] === 'send-token') {
        res
          .set({
            'Cache-Control': 'no-cache, no-store, must-revalidate',
            Pragma: 'no-cache',
            Expires: '0',
            'Content-Security-Policy':
              "default-src 'none'; script-src 'unsafe-inline'; connect-src 'none'; img-src 'none'; style-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
          })
          .type('html')
          .send(buildCompanionSendTokenHtml(input.appUrl, relative[0]!));
        return;
      }
      const { actor, brand } = requestContext(req);
      if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method))
        await input.audit(actor!, 'companion-request', { brandId: brand.id, method: req.method });
      input.uploads.handle(req, res, next);
    })
  );
}
