import type { FastifyReply, FastifyRequest } from 'fastify';

interface AdminBody {
  readonly limit: number;
  readonly inflate: boolean;
  readonly objectOnly?: boolean;
  readonly deferred?: boolean;
  reject(status: number): void;
  bytes?: Buffer;
  invalid?: boolean;
}

// The bounded stream reader sees the native request. Only the host-created
// request view may select a parser or receive the deferred document.
const views = new WeakMap<FastifyRequest, FastifyRequest>();
const skipped = new WeakSet<FastifyRequest>();
export function skipAdminBody(request: FastifyRequest) {
  skipped.add(request);
}
export function skipsAdminBody(request: FastifyRequest) {
  return skipped.has(views.get(request) ?? request);
}
const selections = new WeakMap<FastifyRequest, AdminBody>();
export function bindAdminBodyView(request: FastifyRequest, view: FastifyRequest) {
  views.set(request, view);
}
export function selectAdminBody(request: FastifyRequest, selection: AdminBody) {
  selections.set(request, selection);
}
export function adminBody(request: FastifyRequest) {
  return selections.get(views.get(request) ?? request);
}

// Figshare accepts one UTF-8 JSON document. Check decoded member names before
// JSON.parse can silently replace a duplicate member in the same object.
export function readFigshareBody(request: FastifyRequest): boolean {
  const body = adminBody(request);
  if (!body?.deferred || body.invalid || !body.bytes) return false;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(body.bytes);
    const stack: Set<string>[] = [];
    for (const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}]/g)) {
      if (token === '{') stack.push(new Set());
      else if (token === '}') stack.pop();
      else if (token.endsWith(':')) {
        const keys = stack.at(-1);
        const key = JSON.parse(token.slice(0, -1));
        if (!keys || keys.has(key)) return false;
        keys.add(key);
      }
    }
    if (text && !/^[ \t\n\r]*[[{]/.test(text)) return false;
    request.body = text ? JSON.parse(text) : {};
    return true;
  } catch {
    return false;
  } finally {
    delete body.bytes;
  }
}

// A private parser can select its malformed-path response without decoding
// parameters early or changing ordinary route failures.
export const malformedCaptureResponses = new WeakMap<FastifyRequest, () => FastifyReply>();

// Only the owned request view can install a response for the native error handler.
const failures = new WeakMap<FastifyRequest, (error: unknown) => void>();
export function bindAdminFailure(request: FastifyRequest, handler: (error: unknown) => void) {
  failures.set(request, handler);
}
export function handleAdminFailure(request: FastifyRequest, error: unknown) {
  const view = views.get(request);
  const handler = view && failures.get(view);
  if (!handler) return false;
  failures.delete(view);
  handler(error);
  return true;
}
