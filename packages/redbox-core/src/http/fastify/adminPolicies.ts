import { bindAdminFailure, malformedCaptureResponses, readFigshareBody, selectAdminBody, skipAdminBody } from './adminBodies';
import { GenerationError } from '../../model/generation/errors';
import { randomUUID } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { PathRules } from '../../authorization/PathRules';
import type { UserModel } from '../../model/storage/UserModel';
import { namedQueryEditorRoutes } from '../../api-routes/groups/named-query';
import { EMAIL_PREVIEW_CSP } from '../../integrations/EmailPreviewFrame';
import { failures } from '../../services/figshare-v2/admin-failures';
import { requestContext, type AuthenticatedActor } from '../context';
import { apiNoCacheHeaders } from '../apiResponses';
import { nativeApiVersion, sendApiErrors } from './responses';
import { nativeDenials, type createNativeCsrf } from './csrf';
import { requestPathname } from './router';
import { correlatedRefusal, httpReplySubmitted } from './errorBoundary';
import type { NativePolicy } from './policies';

export interface NativeAdminInput {
  readonly rootContext: string;
  readonly portals: readonly string[];
  readonly emailBodyParser?: unknown;
  readonly modelBytes: number;
  readonly pathRules: Pick<PathRules, 'getRulesFromPath' | 'canRead' | 'canWrite'>;
  readonly csrf: Pick<ReturnType<typeof createNativeCsrf>, 'protect' | 'apiProtect'>;
  sessionActor(request: FastifyRequest): AuthenticatedActor | undefined;
  adminId(id: string, name: string): string | undefined;
  figshareEnabled(name: string, id?: string): boolean;
  userById(id: string): Promise<UserModel | null | undefined>;
  translate(brand: string, language: string, key: string): string;
  diagnostic(correlationId: string): void;
}

const privateHeaders = { ...apiNoCacheHeaders, 'Cache-Control': 'private, no-store' };
const queryHeaders = { ...apiNoCacheHeaders, 'Cache-Control': 'no-store' };
const explorerActions = new Set(['savedExplorations', 'prepareSavedExploration', 'preparePromotion']);
const editorPaths = namedQueryEditorRoutes.map(route => ({
  method: route.method.toUpperCase(), segments: route.path.toLowerCase().split('/'), action: route.action,
}));

function queryError(request: FastifyRequest, reply: FastifyReply, code = 'auth-required', status = 403) {
  return reply.headers(queryHeaders).code(status).send(nativeApiVersion(request) === '2.0'
    ? { errors: [{ code, title: code, status: String(status) }], meta: {} }
    : { message: code });
}

function translationError(reply: FastifyReply, status = 403) {
  return reply.headers(privateHeaders).code(status).send({
    message: status === 403 ? 'Brand Admin permission required' : status === 413 ? 'Translation request too large' : 'Invalid translation request',
  });
}

function modelError(reply: FastifyReply, path: string, status = 403) {
  const code = status === 403 ? 'GENERATION_SOURCE_FORBIDDEN' : 'GENERATION_REQUEST_INVALID';
  const prefix = /^\/[^/]+\/[^/]+\/app\/ai-profiles(?:\/|$)/i.test(path)
    ? 'ai-profiles-error-' : 'ai-models-provider-error-';
  return reply.headers(privateHeaders).code(status).send({
    error: { code, retryable: false, messageKey: prefix + code.toLowerCase().replaceAll('_', '-') },
  });
}

// Match router-relative wire segments before decoding. Literal record routes
// take precedence over the provenance parameter, including case variants.
const recordPrefixes = new Set(['type', 'wfsteps', 'form', 'integrationstatus', 'metadata', 'default', 'delete', 'search']);
function generationKind(method: string, url: string) {
  if (method === 'GET') {
    if (/^\/[^/]+\/[^/]+\/generation\/runs\/[^/]+\/?$/i.test(url)) return 'run';
    const history = /^\/[^/]+\/[^/]+\/record\/([^/]+)\/generation-provenance\/?$/i.exec(url);
    if (history && !recordPrefixes.has(history[1].toLowerCase())) return 'history';
  }
  if (method === 'DELETE' && /^\/[^/]+\/[^/]+\/generation\/runs\/[^/]+\/documents\/[^/]+\/?$/i.test(url))
    return 'document';
  if (method !== 'POST') return;
  if (/^\/[^/]+\/[^/]+\/generation\/launch\/?$/i.test(url)) return 'launch';
  if (/^\/[^/]+\/[^/]+\/generation\/runs\/[^/]+\/documents\/?$/i.test(url)) return 'document';
  if (/^\/[^/]+\/[^/]+\/generation\/(?:runs\/[^/]+\/commit|provenance\/[^/]+\/review)\/?$/i.test(url)) return 'receipt';
  if (/^\/[^/]+\/[^/]+\/generation\/runs\/[^/]+\/(?:execute|cancel)\/?$/i.test(url)) return 'submission';
}

function prepareGeneration(request: FastifyRequest, reply: FastifyReply,
  kind: NonNullable<ReturnType<typeof generationKind>>, limit: number, json: boolean) {
  reply.headers(privateHeaders);
  const report = (code: 'GENERATION_SOURCE_FORBIDDEN' | 'GENERATION_REQUEST_INVALID' | 'GENERATION_PROVIDER_UNAVAILABLE',
    status?: number) => {
    const error = new GenerationError(code, 'Generation failed');
    const value = error.toSafeJSON();
    return reply.code(status ?? error.status).send(nativeApiVersion(request) === '2.0'
      ? { errors: [{ code, detail: value.messageKey }], meta: {} } : { error: value });
  };
  const denied = () => report('GENERATION_SOURCE_FORBIDDEN');
  const invalid = () => report('GENERATION_REQUEST_INVALID');
  nativeDenials.set(request, denied);
  malformedCaptureResponses.set(request, invalid);
  bindAdminFailure(request, error => error instanceof URIError ? invalid() : report('GENERATION_PROVIDER_UNAVAILABLE'));
  if (request.headers.authorization !== undefined) return denied();

  const query = Object.entries(request.query as Record<string, unknown>);
  if (query.some(([key, value]) => !['apiVersion', 'apiversion'].includes(key) || typeof value !== 'string'))
    return invalid();
  const encoded = request.headers['content-encoding'] !== undefined;
  const body = request.headers['transfer-encoding'] || Number(request.headers['content-length']) > 0;
  const types = request.raw.rawHeaders.filter((name, i) => i % 2 === 0 && name.toLowerCase() === 'content-type').length;
  if (kind === 'document') {
    if (query.length > 1 || encoded || types > 1 || (request.method === 'DELETE' && body)) return invalid();
    // Authorization and CSRF precede consumption by the dedicated document reader.
    return skipAdminBody(request);
  }
  if (kind === 'history' || kind === 'receipt') {
    const version = request.headers['x-redbox-api-version'];
    if (version !== undefined && (typeof version !== 'string' || !['1.0', '2.0'].includes(version))) return invalid();
    if (query.length > 1 || encoded ||
        query.some(([, value]) => (value !== '1.0' && value !== '2.0') || (version && value !== version)))
      return invalid();
  }
  if ((kind === 'submission' || kind === 'receipt') && (query.length > 1 || encoded || types !== 1)) return invalid();
  if (request.method === 'POST' ? !json : body) return invalid();
  selectAdminBody(request, { limit, inflate: false,
    reject: status => report('GENERATION_REQUEST_INVALID', status === 413 ? 413 : 400) });
}

function emailHeaders(reply: FastifyReply, path: string) {
  reply.headers(queryHeaders);
  if (/^\/[^/]+\/[^/]+\/app\/email-templates\/preview-frame(?:\/|$)/i.test(path)) {
    reply.headers({ 'Content-Security-Policy': EMAIL_PREVIEW_CSP, 'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer' });
    reply.removeHeader('Content-Security-Policy-Report-Only');
  }
}
function emailDenied(reply: FastifyReply, path: string) {
  emailHeaders(reply, path);
  return reply.code(403).send({
    error: { code: 'FORBIDDEN', message: 'Access denied or preview record unavailable.' }, diagnostics: [],
  });
}

export function createNativeAdminGuards(
  input: NativeAdminInput,
  page: { sessionMaxAgeMs?: number; noCache?: readonly string[] } = {}
) {
  if (!Number.isSafeInteger(input.modelBytes) || input.modelBytes < 1 ||
      [input.sessionActor, input.adminId, input.figshareEnabled, input.userById, input.translate, input.diagnostic,
        input.pathRules?.getRulesFromPath, input.pathRules?.canRead, input.pathRules?.canWrite,
        input.csrf?.protect, input.csrf?.apiProtect].some(port => typeof port !== 'function'))
    throw new TypeError('Native administration requires complete security bindings');
  const path = (request: FastifyRequest) =>
    (requestPathname(request.raw.url ?? '/') ?? '/').slice(input.rootContext.length) || '/';
  // The Express parser matches originalUrl, including the installation mount.
  const segments = (value: string) => value.trim().split('?')[0].toLowerCase().replace(/\/+$/, '').split('/');
  const settings = input.emailBodyParser;
  const paths = settings && typeof settings === 'object' && Reflect.get(settings, 'skipPaths');
  const skip = paths && typeof paths === 'object'
    ? Object.values(paths).filter((value): value is string => typeof value === 'string')
        .map(value => segments(value).filter(Boolean)).filter(parts => parts.length)
    : [];
  const records = new WeakMap<FastifyRequest, { brand: string; portal: string; verified?: string }>();
  const pages = new WeakSet<FastifyRequest>();
  const privateCache = new WeakSet<FastifyRequest>();
  const missing = (reply: FastifyReply) => reply.header('Cache-Control', 'private, no-store').code(404).send();
  function refuse(request: FastifyRequest, reply: FastifyReply,
    code: 'unauthenticated' | 'csrf_invalid' | 'forbidden_role' | 'service_unavailable' | 'invalid_input') {
    const correlationId = randomUUID();
    const [status, key] = failures[code];
    let title = 'Figshare administration unavailable';
    try {
      const brand = records.get(request)?.brand;
      const language = request.session?.get?.('langCode');
      if (brand) title = input.translate(brand, typeof language === 'string' ? language : 'en', key) || title;
    } catch { /* Translation cannot replace a refusal. */ }
    if (code === 'service_unavailable') {
      try { input.diagnostic(correlationId); } catch { /* Observation only. */ }
    }
    const body = correlatedRefusal({ errors: [{ code, title }], meta: { correlationId } }, correlationId);
    return reply.header('Cache-Control', 'private, no-store').code(status).send(body);
  }
  function browser(request: FastifyRequest, actor: AuthenticatedActor | undefined) {
    const user = input.sessionActor(request);
    return !!actor?.id && !!actor.username && request.headers.authorization === undefined &&
      user?.id === actor.id && user.username === actor.username &&
      request.session?.get('passport')?.user === actor.id && request.session.get('authenticationVersion') === 6;
  }
  function scoped(request: FastifyRequest) {
    const { brand, portal } = requestContext(request);
    return !!brand.name && !!portal && request.session?.get('branding') === brand.name &&
      request.session.get('portal') === portal && request.headers.authorization === undefined && !!input.sessionActor(request);
  }
  function admin(request: FastifyRequest, scope: 'route' | 'brand' | 'portal' | 'email') {
    const { brand, actor, portal } = requestContext(request);
    const params = request.params as Record<string, unknown>;
    if (!actor || !browser(request, actor) || !brand.name || brand.name !== params.branding || portal !== params.portal)
      return false;
    if (scope !== 'route' && request.session.get('branding') !== brand.name) return false;
    if (scope === 'portal' && request.session.get('portal') !== portal) return false;
    if (scope === 'email' && (!actor.id.trim() || !brand.id.trim() || !request.session.sessionId?.trim())) return false;
    const id = input.adminId(brand.id, brand.name);
    return !!id && (scope !== 'email' || !!id.trim()) && actor.roles.some(role => role.brandId === brand.id && role.id === id);
  }

  const modelPath = /^\/[^/]+\/[^/]+\/app\/ai-(?:models|profiles)(?:\/|$)/i;
  function hasJsonBody(request: FastifyRequest) {
    return request.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() === 'application/json' &&
      (request.headers['transfer-encoding'] !== undefined || request.headers['content-length'] !== undefined);
  }

  function prepareModel(request: FastifyRequest, reply: FastifyReply, url: string, json: boolean) {
    reply.headers(privateHeaders);
    nativeDenials.set(request, () => modelError(reply, url));
    if (request.headers.authorization !== undefined) return modelError(reply, url);
    if ((request.headers['transfer-encoding'] || Number(request.headers['content-length']) > 0) && !json)
      return modelError(reply, url, 400);
    selectAdminBody(request, { limit: input.modelBytes, inflate: false, objectOnly: true,
      reject: status => modelError(reply, url, status === 413 ? 413 : 400) });
  }

  // Express runs modelParser and exportJobHeaders before routing, including
  // reads of write-only paths. A method miss may still resolve to a file.
  function beforeStaticRead(request: FastifyRequest, reply: FastifyReply, url: string) {
    if (modelPath.test(url)) {
      privateCache.add(request);
      return prepareModel(request, reply, url, hasJsonBody(request));
    }
    if (/^\/[^/]+\/[^/]+\/export\/jobs\/[^/]+\/cancel\/?$/i.test(url)) {
      privateCache.add(request);
      reply.headers(privateHeaders);
    }
  }

  // Brand visibility and private parser selection precede body processing and session I/O.
  async function beforeParsing(request: FastifyRequest, reply: FastifyReply) {
    if (!(request.routeOptions.config as { redboxRoute?: unknown }).redboxRoute) return;
    const url = path(request);
    const method = request.method === 'HEAD' ? 'GET' : request.method;

    const match = /^\/([^/]+)\/([^/]+)\/api\/figshare-admin\/records(?:\/([^/]+)(?:\/(reconcile|previews|apply|outcome))?)?\/?$/i.exec(url);
    if (match && method === (match[4] ? 'POST' : 'GET')) {
      reply.header('Cache-Control', 'private, no-store');
      // Express visibility short-circuits before pageResponseHeaders on hidden paths.
      const hidden = () => {
        reply.removeHeader('Cross-Origin-Opener-Policy');
        return missing(reply);
      };
      let brand: string, portal: string;
      try { brand = decodeURIComponent(match[1]); portal = decodeURIComponent(match[2]); }
      catch { return hidden(); }
      records.set(request, { brand, portal });
      bindAdminFailure(request, error => refuse(request, reply,
        error instanceof URIError ? 'invalid_input' : 'service_unavailable'));
      try {
        if (!/^[A-Za-z0-9_-]{1,100}$/.test(brand) || !input.portals.includes(portal) || !input.figshareEnabled(brand))
          return hidden();
        // A visible route inherits page freshness headers before session and CSRF
        // checks. The later nocache policy replaces Expires with 0 on admission.
        const age = page.sessionMaxAgeMs ?? 31536000000;
        const excluded = age > 0 && page.noCache?.some(suffix => url.endsWith(suffix));
        reply.header('Pragma', 'no-cache').header('Expires',
          new Date(excluded ? 0 : Date.now() + (age > 0 ? age : 31536000000)).toUTCString());
        if (method !== 'POST') return skipAdminBody(request);
        selectAdminBody(request, {
          limit: 16384, inflate: false, deferred: true, reject: () => refuse(request, reply, 'invalid_input'),
        });
      } catch { return refuse(request, reply, 'service_unavailable'); }
      return;
    }
    const parts = url.toLowerCase().replace(/\/$/, '').split('/');
    const editor = editorPaths.find(route => route.method === method && parts.length === route.segments.length &&
      route.segments.every((segment, index) => segment.startsWith(':') ? !!parts[index] : segment === parts[index]));
    const json = hasJsonBody(request);
    const kind = generationKind(method, url);
    if (kind) {
      privateCache.add(request);
      return prepareGeneration(request, reply, kind, input.modelBytes, json);
    }
    if (/^\/[^/]+\/[^/]+\/app\/data-grids(?:\/|$)/i.test(url) || (editor && explorerActions.has(editor.action))) {
      reply.headers(queryHeaders);
      nativeDenials.set(request, () => queryError(request, reply));
      if (request.headers.authorization !== undefined) return queryError(request, reply);
      if (!['POST', 'PUT', 'DELETE'].includes(method)) return skipAdminBody(request);
      if (!json) return queryError(request, reply, 'invalid-definition', 400);
      selectAdminBody(request, { limit: 131072, inflate: false,
        reject: status => queryError(request, reply, 'invalid-definition', status === 413 ? 413 : 400) });
    } else if (editor) {
      reply.headers(queryHeaders);
      nativeDenials.set(request, () => queryError(request, reply, 'FORBIDDEN'));
      if (method !== 'POST') return skipAdminBody(request);
      selectAdminBody(request, { limit: 131072, inflate: true,
        reject: status => status === 413 ? queryError(request, reply, 'INPUT_LIMIT', 413)
          : queryError(request, reply, 'INVALID_REQUEST', 400) });
    } else if (modelPath.test(url)) {
      return prepareModel(request, reply, url, json);
    } else if (/^\/[^/]+\/[^/]+\/app\/email-templates(?:\/|$)/i.test(url)) {
      emailHeaders(reply, url);
      nativeDenials.set(request, () => emailDenied(reply, url));
      const full = segments(request.raw.url ?? '/').slice(1);
      const excluded = skip.some(pattern => pattern.length === full.length && pattern.every((part, index) =>
        part.startsWith(':') ? !!full[index] : full[index] === part));
      if (excluded) return skipAdminBody(request);
      selectAdminBody(request, { limit: 8388608, inflate: true, reject: status =>
        reply.code(status === 413 ? 413 : 400).send({
          error: status === 413 ? { code: 'LENGTH_LIMIT', message: 'Request body exceeds 8388608 bytes.' }
            : { code: 'INVALID_TEMPLATE', message: 'A valid JSON request body is required.' },
          diagnostics: [],
        }) });
    } else if (method === 'POST'
      ? /^\/[^/]+\/[^/]+\/admin\/translation\/[^/]+\/[^/]+\/(?:import\/(?:preview|apply)|display-name|revert)\/?$/i.test(url)
      : method === 'GET' && /^\/[^/]+\/[^/]+\/admin\/translation\/(?:languages|[^/]+\/[^/]+\/(?:editor|export))\/?$/i.test(url)) {
      reply.headers(privateHeaders);
      nativeDenials.set(request, () => translationError(reply));
      if (request.headers.authorization !== undefined) return translationError(reply);
      if (method !== 'POST') return skipAdminBody(request);
      if (!json) return translationError(reply, 400);
      selectAdminBody(request, { limit: /\/import\/(preview|apply)\/?$/i.test(url) ? 5242880 : 1048576,
        inflate: false, reject: status => translationError(reply, status === 413 ? 413 : 400) });
    }
  }

  // Spend the header token after session loading but before Passport identity hydration.
  async function beforeAuthentication(request: FastifyRequest, reply: FastifyReply) {
    const current = records.get(request);
    if (!current) return;
    const { brand, portal } = current;
    try {
      if ((request.session?.get('passport') || request.session?.get('user')) &&
          request.session.get('authenticationVersion') !== 6) await request.session.regenerate();
      const id = request.session?.get('passport')?.user;
      if (request.headers.authorization !== undefined || typeof id !== 'string' || !id ||
          request.session.get('authenticationVersion') !== 6 || request.session.get('branding') !== brand ||
          request.session.get('portal') !== portal) return refuse(request, reply, 'unauthenticated');
      if (request.method === 'POST') {
        nativeDenials.set(request, () => refuse(request, reply, 'csrf_invalid'));
        if (!request.headers.origin || !request.headers['x-csrf-token']) return refuse(request, reply, 'csrf_invalid');
        await input.csrf.protect(request, reply);
        if (httpReplySubmitted(reply)) return reply;
      }
      records.set(request, { brand, portal, verified: id });
      nativeDenials.set(request, () => refuse(request, reply, 'forbidden_role'));
    } catch { return refuse(request, reply, 'service_unavailable'); }
  }

  const policies: Record<string, NativePolicy> = {
    adminusersession(request, reply) {
      if (request.headers.authorization !== undefined || !input.sessionActor(request))
        return sendApiErrors(request, reply, 401, [{ detail: 'Browser session required' }]);
    },
    emailtemplateadmin(request, reply) {
      if (!admin(request, 'email')) return emailDenied(reply, path(request));
    },
    exploreradmin(request, reply) {
      if (!admin(request, 'portal')) return queryError(request, reply);
    },
    gridadmin(request, reply) {
      if (!admin(request, 'brand')) return queryError(request, reply);
    },
    namedquerymutationcsrf(request, reply) {
      if (!['GET', 'HEAD'].includes(request.method)) return input.csrf.protect(request, reply);
    },
    generationmodeladmin(request, reply) {
      if (!admin(request, 'route')) return modelError(reply, path(request));
    },
    translationadmin(request, reply) {
      if (!admin(request, 'portal')) return translationError(reply);
      const { brand, actor } = requestContext(request);
      const rules = input.pathRules.getRulesFromPath(path(request), brand);
      if (!actor || !rules?.length || !(request.method === 'POST'
        ? input.pathRules.canWrite(rules, actor.roles, brand.name!)
        : input.pathRules.canRead(rules, actor.roles, brand.name!))) return translationError(reply);
    },
    figsharevisibility(request, reply) {
      const { brand, portal } = requestContext(request);
      const params = request.params as Record<string, unknown>;
      reply.header('Cache-Control', 'private, no-store');
      try {
        if (!brand.name || brand.name !== params.branding || portal !== params.portal ||
            !input.figshareEnabled(brand.name, brand.id)) return missing(reply);
        if (!scoped(request)) return reply.code(401).send();
        pages.add(request);
      } catch { return reply.code(503).send(); }
    },
    async figshareadminsession(request, reply) {
      const { brand, actor, portal } = requestContext(request);
      if (pages.has(request)) {
        try {
          if (!actor || !scoped(request) || !browser(request, actor)) return reply.code(401).send();
          const user = await input.userById(actor.id);
          if (!user || user.id !== actor.id || user.username !== actor.username) return reply.code(401).send();
          if (!brand.name || !input.figshareEnabled(brand.name, brand.id)) return missing(reply);
          if (user.disabled || user.loginDisabled || user.effectiveLoginDisabled || user.linkedPrimaryUserId ||
              user.accountLinkState === 'linked-alias') return reply.code(403).send();
          const memberships = new Set(user.roles.filter(role => (role.branding?.id ?? role.branding) === brand.id)
            .map(role => role.id));
          if (!admin(request, 'portal') || actor.roles.some(role => role.brandId !== brand.id || !memberships.has(role.id)))
            return reply.code(403).send();
        } catch { return reply.code(503).send(); }
        return;
      }
      const params = request.params as Record<string, unknown>;
      const current = records.get(request);
      if (!current?.verified || !brand.name || brand.name !== params.branding || portal !== params.portal ||
          current.brand !== brand.name || current.portal !== portal) return missing(reply);
      if (!actor || actor.id !== current.verified || !scoped(request) || !browser(request, actor))
        return refuse(request, reply, 'unauthenticated');
      try {
        if (!admin(request, 'portal')) return refuse(request, reply, 'forbidden_role');
      } catch { return refuse(request, reply, 'service_unavailable'); }
      nativeDenials.set(request, () => refuse(request, reply, 'forbidden_role'));
    },
  };
  return {
    policies: Object.freeze(policies), beforeParsing, beforeStaticRead, beforeAuthentication,
    async onSend(request: FastifyRequest, reply: FastifyReply) {
      // Page headers and action helpers can replace the initial cache directive.
      if (privateCache.has(request)) reply.header('Cache-Control', 'private, no-store');
    },
    emailPage(request: FastifyRequest) {
      return /^\/[^/]+\/[^/]+\/admin\/email-templates\/?$/i.test(path(request));
    },
    beforePolicies(request: FastifyRequest, reply: FastifyReply) {
      const current = records.get(request);
      if (!current) return;
      if (!current.verified || request.headers.authorization !== undefined ||
          current.verified !== input.sessionActor(request)?.id) return refuse(request, reply, 'unauthenticated');
      const params = request.params as Record<string, unknown>;
      if (current.brand !== params.branding || current.portal !== params.portal) return missing(reply);
      nativeDenials.set(request, () => missing(reply));
    },
    figshare(request: FastifyRequest, reply: FastifyReply) {
      if (!records.get(request)?.verified || !requestContext(request).actor || request.method !== 'POST') return missing(reply);
      if (request.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json' ||
          !readFigshareBody(request)) return refuse(request, reply, 'invalid_input');
    },
    async query(request: FastifyRequest, reply: FastifyReply, mutation: boolean) {
      if (!input.sessionActor(request)) return input.csrf.apiProtect(request, reply);
      if (!mutation) return input.csrf.protect(request, reply);
      const previous = nativeDenials.get(request);
      nativeDenials.set(request, () => reply.code(403).send({ error: { code: 'CSRF_MISMATCH' } }));
      try { return await input.csrf.protect(request, reply); }
      finally {
        if (previous) nativeDenials.set(request, previous);
        else nativeDenials.delete(request);
      }
    },
  };
}
