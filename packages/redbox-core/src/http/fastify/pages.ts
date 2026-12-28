import { pageRoutes } from '../pageRoutes';
import { resolveEffectivePolicies } from '../policyConfiguration';
import { verifiedBrowser } from './observedIdentity';
import { nativeFormGrants } from './formDelivery';
import { safeApiVersion } from '../apiResponses';
import type { FastifyRequest, FastifyReply } from 'fastify';
import { requestContext } from '../context';
import { requestAccepts, sendSerializedJson, sendApiErrors } from './responses';
import { preparePageRendering, type PageRenderingInput, type PageResponse, type PageRequest } from '../../pages/rendering';
import { HttpFailure, safeHttpErrorStatus, httpReplySubmitted, setPageLanguageCookie } from './errorBoundary';
import { requestPathname } from './router';

function fields(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

/** Native transport facts are read at invocation, after beforeAction hooks. */
export function nativePageRequest(request: FastifyRequest, input: PageRenderingInput, csrfToken: () => string, reply?: FastifyReply): PageRequest {
  const originalUrl = request.raw.url ?? request.url;
  // Express trims the mounted root after the raw scheme/authority, preserving
  // their spelling and the remaining path/query rather than reserializing a URL.
  const query = originalUrl.indexOf('?');
  const scheme = originalUrl.startsWith('/') ? -1 : originalUrl.slice(0, query < 0 ? undefined : query).indexOf('://');
  const authority = scheme < 0 ? '' : originalUrl.substring(0, originalUrl.indexOf('/', scheme + 3));
  const relative = originalUrl.slice(authority.length + input.rootContext.length);
  const url = authority + (authority || relative.startsWith('/') ? relative : '/' + relative);
  const context = requestContext(request);
  const browserSession = !!context.actor && verifiedBrowser(request, context.actor);
  const scoped = browserSession && !!context.brand.name && request.session.branding === context.brand.name &&
    request.session.portal === context.portal;
  return {
    context,
    params: fields(request.params) ? request.params : {},
    query: fields(request.query) ? request.query : {},
    body: fields(request.body) ? request.body : undefined,
    session: request.session,
    browserSession,
    grants: nativeFormGrants(request, input.routeForms),
    get version() { return safeApiVersion(request); },
    async showFigshare() {
      const { actor, brand, portal } = context;
      if (!scoped || !actor || !brand.name || !portal || !input.figshareVisible || !input.policyConfiguration) return false;
      const route = pageRoutes.find(item => item.action === 'figshareSyncIndex');
      if (!route || resolveEffectivePolicies(route, input.policyConfiguration).includes(false)) return false;
      const rules = input.pathRules.getRulesFromPath('/' + brand.name + '/' + portal + '/' + route.view, brand);
      if (rules && !input.pathRules.canRead(rules, actor.roles, brand.name)) return false;
      return input.figshareVisible(context, verifiedBrowser(request, actor) &&
        request.session.branding === brand.name && request.session.portal === portal);
    },
    languageCookie(language) {
      if (reply && !reply.raw.headersSent) setPageLanguageCookie(reply, language);
    },
    url,
    originalUrl,
    path: requestPathname(url) ?? '/',
    csrfToken,
    acceptsHtml: () => requestAccepts(request).types(['html', 'json']) === 'html',
  };
}
export function sendPageResponse(request: FastifyRequest, reply: FastifyReply, result: PageResponse) {
  if (httpReplySubmitted(reply) || reply.raw.headersSent || reply.raw.writableEnded) {
    if (!reply.raw.writableEnded) reply.raw.destroy();
    return reply;
  }
  // P3's freshness/HEAD boundary also owns rendered representations. ETags are
  // deliberately absent, as in the production Express host.
  return sendSerializedJson(request, reply, {
    ...result,
    json: undefined,
    bytes: result.body === undefined ? undefined : Buffer.from(result.body),
  });
}
export async function prepareNativePage(
  request: FastifyRequest,
  reply: FastifyReply,
  input: PageRenderingInput,
  csrfToken: () => string
) {
  return preparePageRendering(nativePageRequest(request, input, csrfToken, reply), input, headers => reply.headers(headers));
}
export async function sendPageError(
  request: FastifyRequest,
  reply: FastifyReply,
  input: PageRenderingInput,
  csrfToken: () => string,
  status: 403 | 404 | 500,
  data?: { message: string; detailedMessage: string }
) {
  let page;
  try {
    page = await prepareNativePage(request, reply, input, csrfToken);
  } catch (error) {
    return pagePreparationFailure(request, reply, error);
  }
  return sendPageResponse(request, reply, page.error(status, data));
}

/** Preparation errors retain Express's normal session/send boundary. Typed
 * guard errors keep their status and remain owned by the sole host writer. */
export function pagePreparationFailure(request: FastifyRequest, reply: FastifyReply, error: unknown) {
  if (error instanceof HttpFailure) throw error;
  const type = error && typeof error === 'object' ? Reflect.get(error, 'type') : undefined;
  const status =
    type === 'entity.too.large' || type === 'parameters.too.many'
      ? 413
      : type === 'entity.parse.failed'
        ? 400
        : safeHttpErrorStatus(error);
  request.log.error('HTTP_REQUEST_FAILED');
  return sendApiErrors(request, reply, status, [
    { detail: status === 500 ? 'Internal server error' : 'Invalid request' },
  ]);
}
