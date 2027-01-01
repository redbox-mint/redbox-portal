import { promisify } from 'node:util';
import { brotliCompress, constants, createBrotliCompress, createDeflate, createGzip, deflate, gzip } from 'node:zlib';
import accepts from 'accepts';
import type { FastifyReply, FastifyRequest } from 'fastify';

const brotli = { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } };
const buffered = { br: promisify(brotliCompress), gzip: promisify(gzip), deflate: promisify(deflate) };
const textMedia =
  /^(?:text\/(?:css|javascript|plain|xml)|application\/(?:javascript|json|xml|[\w.+-]+\+(?:json|xml))|image\/svg\+xml)$/i;
type Encoding = keyof typeof buffered;

/** Only files resolved by the static artifact registry may bypass the public cache requirement. */
export function responseEncoding(
  request: FastifyRequest,
  reply: FastifyReply,
  length: number,
  staticArtifact = false
): Encoding | undefined {
  if (request.method !== 'GET' || reply.statusCode !== 200 || length < 1024 || length > 8 * 1024 * 1024) return;
  const header = (name: string) => String(reply.getHeader(name) ?? '');
  const cache = header('Cache-Control');
  if (
    request.headers.range !== undefined ||
    reply.hasHeader('Content-Range') ||
    reply.hasHeader('Content-Encoding') ||
    reply.hasHeader('Set-Cookie') ||
    reply.hasHeader('ETag') ||
    reply.hasHeader('Content-MD5') ||
    reply.hasHeader('Content-Digest') ||
    reply.hasHeader('Digest') ||
    /\battachment\b/i.test(header('Content-Disposition')) ||
    /^no$/i.test(header('X-Accel-Buffering')) ||
    /\b(?:no-transform|no-store|private)\b/i.test(cache) ||
    /\bno-transform\b/i.test(String(request.headers['cache-control'] ?? '')) ||
    !textMedia.test(header('Content-Type').split(';')[0]!.trim()) ||
    (!staticArtifact &&
      (!/(?:^|,)\s*public\s*(?:,|$)/i.test(cache) ||
        request.headers.cookie !== undefined ||
        request.headers.authorization !== undefined ||
        /\b(?:Cookie|Authorization)\b/i.test(header('Vary'))))
  )
    return;
  const vary = header('Vary')
    .split(',')
    .map(value => value.trim())
    .filter(Boolean);
  if (!vary.some(name => name === '*' || name.toLowerCase() === 'accept-encoding'))
    reply.header('Vary', [...vary, 'Accept-Encoding'].join(', '));
  const encoding = accepts(request.raw).encoding('br', 'gzip', 'deflate', 'identity');
  if (encoding === 'br' || encoding === 'gzip' || encoding === 'deflate') return encoding;
  return undefined;
}

function encodedHeaders(reply: FastifyReply, encoding: Encoding) {
  reply.removeHeader('Content-Length').removeHeader('Accept-Ranges').header('Content-Encoding', encoding);
}

export function staticAssetEncoder(reply: FastifyReply, encoding: Encoding) {
  const transform =
    encoding === 'br' ? createBrotliCompress(brotli) : encoding === 'gzip' ? createGzip() : createDeflate();
  encodedHeaders(reply, encoding);
  return transform;
}

/** Never consume or replace a Readable owned by downloads, exports, SSE or extensions. */
export async function compressPublicResponse(request: FastifyRequest, reply: FastifyReply, payload: unknown) {
  if (typeof payload !== 'string' && !Buffer.isBuffer(payload)) return payload;
  const encoding = responseEncoding(request, reply, Buffer.byteLength(payload));
  if (!encoding) return payload;
  const bytes = encoding === 'br' ? await buffered.br(payload, brotli) : await buffered[encoding](payload);
  encodedHeaders(reply, encoding);
  return bytes;
}
