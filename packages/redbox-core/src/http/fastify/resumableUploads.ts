import type { FastifyRequest, FastifyReply } from 'fastify';
import type { ResumableUploads } from '../actions/resumableUploads';
import { requestContext } from '../context';
import { nativeActionReply } from './actionReply';
import { requestPathname } from './router';
import { commitNativeSessionForRawReply } from './session';
import { linkHttpRequestLifetime, trackHttpRequestWork } from '../../middleware/requestLifetime';
import { writeHttpError } from './errorBoundary';

const handoffs = new WeakMap<FastifyRequest, { request: FastifyRequest; reply: FastifyReply }>();
/** Exact core handoff, shared by no public stream/callback capability. */
export function bindResumableRequestView(request: FastifyRequest, reply: FastifyReply, view: FastifyRequest): void {
  handoffs.set(view, { request, reply });
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
export function isResumableUpload(request: FastifyRequest): boolean {
  const config = request.routeOptions.config;
  const binding = 'redboxRoute' in config ? config.redboxRoute : undefined;
  const route = isRecord(binding) ? binding.route : undefined;
  const declaration = isRecord(route) ? route.declaration : undefined;
  return isRecord(declaration) && declaration.method === 'all' && declaration.action === 'doAttachment';
}
/** TUS consumes only Node's request/response. No Express adapter or prototypes.
 * Hijack skips onSend; persist sessions and copy headers before any raw byte.
 * The awaited handler owns protocol work AND post-response audit through drain. */
export async function resumableUploadAction(
  request: FastifyRequest,
  reply: FastifyReply,
  input: { readonly resumable: Pick<ResumableUploads, 'handle'>; readonly rootContext: string }
) {
  const native = handoffs.get(request);
  if (!native) throw new TypeError('TUS requires an owned native request.');
  try {
    const path = requestPathname(native.request.raw.url ?? '/');
    if (path === undefined || !isRecord(request.params) || !isRecord(request.query))
      throw new TypeError('Invalid TUS request view.');
    const work = input.resumable.handle(
      {
        params: request.params,
        query: request.query,
        headers: request.headers,
        method: request.method,
        path: path.slice(input.rootContext.length),
        context: () => requestContext(request),
      },
      nativeActionReply(reply),
      async handle => {
        const disconnected = () => native.request.raw.aborted || native.reply.raw.destroyed;
        if (disconnected()) return;
        await commitNativeSessionForRawReply(native.request);
        if (disconnected()) return;
        for (const [name, value] of Object.entries(native.reply.getHeaders()))
          if (value !== undefined) native.reply.raw.setHeader(name, value);
        linkHttpRequestLifetime(native.request, native.request.raw);
        reply.hijack();
        await handle(native.request.raw, native.reply.raw);
      }
    );
    trackHttpRequestWork(request, work);
    await work;
  } catch (error) {
    writeHttpError(error, { request: native.request, reply: native.reply });
  }
}
