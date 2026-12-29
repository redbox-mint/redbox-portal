import type { FastifyRequest, FastifyReply } from 'fastify';
import { EMAIL_PREVIEW_CSP } from '../../integrations/EmailPreviewFrame';
import { EmailTemplateError } from '../../integrations/EmailTemplates';
import { mapEmailTemplateAdminError } from '../../integrations/EmailTemplateAdminError';
import { SavedGridError } from '../../queries/savedGrid';
import { apiNoCacheHeaders } from '../apiResponses';
import { nativeDenials } from './csrf';
import { bindAdminFailure, malformedCaptureResponses, selectAdminBody, skipAdminBody } from './adminBodies';
import { nativeApiVersion, sendSerializedJson } from './responses';
import { requestPathname } from './router';

export type Editor = 'grid' | 'email' | 'frame';
const headers = { ...apiNoCacheHeaders, 'Cache-Control': 'no-store' };
const frameHeaders = {
  ...headers,
  'Content-Security-Policy': EMAIL_PREVIEW_CSP,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

function fields(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
export function editorFields(value: unknown): Record<string, unknown> {
  return fields(value) ? value : {};
}

export function editorJson(request: FastifyRequest, reply: FastifyReply, data: unknown, status = 200) {
  return sendSerializedJson(request, reply, { status, headers, json: JSON.stringify(data) });
}
export function editorFrame(request: FastifyRequest, reply: FastifyReply, html: string) {
  reply.removeHeader('Content-Security-Policy-Report-Only');
  return sendSerializedJson(request, reply, {
    status: 200,
    headers: { ...frameHeaders, 'Content-Type': 'text/html; charset=utf-8' },
    json: undefined,
    bytes: Buffer.from(html),
  });
}

function gridRefusal(request: FastifyRequest, reply: FastifyReply, code: string, status: number) {
  return editorJson(request, reply, nativeApiVersion(request) === '2.0'
    ? { errors: [{ code, title: code, status: String(status) }], meta: {} }
    : { message: code }, status);
}
export function editorDenied(request: FastifyRequest, reply: FastifyReply, kind: Editor) {
  return kind === 'grid' ? gridRefusal(request, reply, 'auth-required', 403)
    : editorFailure(request, reply, kind, new EmailTemplateError('FORBIDDEN', 'Access denied.'));
}

export function editorFailure(request: FastifyRequest, reply: FastifyReply, kind: Editor, error: unknown,
  translate?: (code: string) => string) {
  if (reply.raw.headersSent || reply.raw.writableEnded) {
    if (!reply.raw.writableEnded) reply.raw.destroy();
    return reply;
  }
  if (kind !== 'grid') {
    if (kind === 'frame') reply.headers(frameHeaders).removeHeader('Content-Security-Policy-Report-Only');
    const malformed = error instanceof URIError && Reflect.get(error, 'status') === 400;
    const mapped = mapEmailTemplateAdminError(malformed
      ? new EmailTemplateError(kind === 'frame' ? 'PREVIEW_FRAME_UNAVAILABLE' : 'INVALID_TEMPLATE', 'Invalid path.')
      : error);
    return editorJson(request, reply, mapped.body, mapped.status);
  }
  if (error instanceof URIError) return gridRefusal(request, reply, 'invalid-definition', 400);
  const { code, status } = error instanceof SavedGridError ? error : { code: 'persistence-failed', status: 500 };
  if (nativeApiVersion(request) !== '2.0') return editorJson(request, reply, { message: code, details: '' }, status);
  let title = code;
  try {
    const translated = translate?.(code);
    if (translated?.trim()) title = translated;
  } catch {
    // Translation failures must not replace the original safe error.
  }
  return editorJson(request, reply, { errors: [{ status: String(status), code, title }], meta: {} }, status);
}

function editorKind(request: FastifyRequest, rootContext: string): Editor | undefined {
  const path = requestPathname(request.raw.url ?? '/');
  if (!path || !path.toLowerCase().startsWith(rootContext.toLowerCase() + '/')) return;
  const relative = path.slice(rootContext.length);
  if (/^\/[^/]+\/[^/]+\/app\/data-grids(?:\/|$)/i.test(relative)) return 'grid';
  if (/^\/[^/]+\/[^/]+\/app\/email-templates(?:\/|$)/i.test(relative))
    return /^\/[^/]+\/[^/]+\/app\/email-templates\/preview-frame(?:\/|$)/i.test(relative) ? 'frame' : 'email';
}

// Express's terminal email middleware runs before automatic OPTIONS.
const terminalEmail = new WeakMap<FastifyRequest, 'email' | 'frame'>();
export function emailFallback(request: FastifyRequest, reply: FastifyReply) {
  const kind = terminalEmail.get(request);
  if (kind === 'frame') return editorFailure(request, reply, kind,
    new EmailTemplateError('PREVIEW_FRAME_UNAVAILABLE', 'Invalid frame.'));
  if (kind === 'email') return reply.headers(headers).code(404).send();
}

function segments(value: string) {
  return value.trim().split('?')[0].toLowerCase().replace(/\/+$/, '').split('/');
}

/** F4 only selects its admin parser on matched routes. The browser installation
 * also owns private misses, malformed captures and method mismatches.
 */
export function editorBoundary(rootContext: string, translate: (code: string) => string, settings?: unknown) {
  const paths = editorFields(settings).skipPaths;
  const skip = paths && typeof paths === 'object'
    ? Object.values(paths).filter((value): value is string => typeof value === 'string')
        .map(value => segments(value).filter(Boolean)).filter(parts => parts.length)
    : [];
  const kinds = new WeakMap<FastifyRequest, Editor>();
  return {
    reportingPath(request: FastifyRequest) {
      const kind = kinds.get(request) ?? editorKind(request, rootContext);
      return kind === 'grid' ? '/app/data-grids' : kind ? '/app/email-templates' : undefined;
    },
    beforeParsing(other: (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>) {
      return async (request: FastifyRequest, reply: FastifyReply) => {
        const kind = editorKind(request, rootContext);
        if (!kind) return other(request, reply);
        kinds.set(request, kind);
        reply.headers(kind === 'frame' ? frameHeaders : headers);
        if (kind === 'frame') reply.removeHeader('Content-Security-Policy-Report-Only');
        bindAdminFailure(request, error => editorFailure(request, reply, kind, error, translate));
        malformedCaptureResponses.set(request, () => editorFailure(request, reply, kind,
          Object.assign(new URIError('Invalid path.'), { status: 400 }), translate));
        nativeDenials.set(request, () => editorDenied(request, reply, kind));
        if (kind === 'grid') {
          if (request.headers.authorization !== undefined) return editorDenied(request, reply, kind);
          if (!['POST', 'PUT', 'DELETE'].includes(request.method)) return skipAdminBody(request);
          const framed = request.headers['transfer-encoding'] !== undefined || request.headers['content-length'] !== undefined;
          if (!framed || request.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json')
            return gridRefusal(request, reply, 'invalid-definition', 400);
          return selectAdminBody(request, {
            limit: 131072, inflate: false,
            reject: status => gridRefusal(request, reply, 'invalid-definition', status === 413 ? 413 : 400),
          });
        }
        terminalEmail.set(request, kind);
        const full = segments(request.raw.url ?? '/').slice(1);
        if (skip.some(pattern => pattern.length === full.length && pattern.every((part, index) =>
          part.startsWith(':') ? !!full[index] : full[index] === part))) return skipAdminBody(request);
        selectAdminBody(request, {
          limit: 8388608, inflate: true,
          reject: status => editorJson(request, reply, {
            error: status === 413 ? { code: 'LENGTH_LIMIT', message: 'Request body exceeds 8388608 bytes.' }
              : { code: 'INVALID_TEMPLATE', message: 'A valid JSON request body is required.' },
            diagnostics: [],
          }, status === 413 ? 413 : 400),
        });
      };
    },
    async onSend(request: FastifyRequest, reply: FastifyReply) {
      const kind = kinds.get(request);
      if (!kind) return;
      reply.headers(kind === 'frame' ? frameHeaders : headers);
      if (kind === 'frame') reply.removeHeader('Content-Security-Policy-Report-Only');
    },
    emailFallback,
  };
}
