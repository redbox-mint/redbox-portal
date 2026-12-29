import { verifiedBrowser, verifiedQueryIdentity } from './observedIdentity';
import type { ReadFacts } from '../actions/readFacts';
import type { FastifyRequest, FastifyReply } from 'fastify';
import type { Readable } from 'node:stream';
import { executeReferenceRead, type ReferenceRequest, type ReferenceResult } from '../actions/reference';
import type { ValidatedApiRouteRequest } from '../../api-routes/validation';
import { validateApiRouteRequest } from '../../api-routes/validation';
import { requestContext } from '../context';
import { resolvedRequestContract } from './validation';
import { sendSerializedJson, sendLoginRedirect } from './responses';
import { invalidSchemaRead } from '../actions/recordSchemaReads';
import { sendReadStream } from './readStreams';
import { inheritRequestPreparation } from '../actions/requestPreparation';
import { RequestChronicleHelper } from '../../utilities/RequestChronicle';
import { requestPathname } from './router';
/** Derive action facts from the live request; hook replacements must remain visible. */
export function readRequest(request: FastifyRequest): ReadFacts {
  const facts: ReadFacts = {
    path: request.url.split('?')[0],
    baseUrl: '',
    sessionValue: key => request.session?.get(key),
    browserSession: actor => verifiedBrowser(request, actor),
    verifiedCaller: (brand, portal, user, requireHeader) => {
      // Only the policy-resolved actor can supply a caller. Never infer it from request parameters.
      const actor = requestContext(request).actor;
      const selected = request.session?.get('portal');
      if (!actor || actor.id !== user.id || actor.username !== user.username ||
          !brand.id || !brand.name || !portal.trim() || !actor.username?.trim() ||
          (selected !== undefined && selected !== portal) ||
          !verifiedQueryIdentity(request, requireHeader)) return;
      return { brand, portal, user, roles: user.roles };
    },
    method: request.method,
    protocol: request.protocol,
    params: request.params as Record<string, unknown>,
    query: request.query as Record<string, unknown>,
    headers: request.headers,
    body: request.body,
    session: request.session,
    get context() {
      return requestContext(request);
    },
    observe: facts => RequestChronicleHelper.existing(request)?.addInfo(facts),
    recordFailure: () => request.log.error('HTTP_REQUEST_FAILED'),
  };
  inheritRequestPreparation(request, facts);
  return facts;
}
/** Publish prepared inputs for host validation and live action adaptation. */
export function applyPreparedReadRequest(request: FastifyRequest, facts: ReferenceRequest): void {
  request.body = facts.body;
  request.params = facts.params;
  request.query = facts.query;
  inheritRequestPreparation(facts, request);
}
export async function readAction(
  request: FastifyRequest,
  reply: FastifyReply,
  action: (facts: ReadFacts, valid: ValidatedApiRouteRequest) => Promise<ReferenceResult>,
  failure?: (facts: ReadFacts, error: unknown) => ReferenceResult,
  actionValidation = false
) {
  const input = readRequest(request);
  const result = await executeReferenceRead(
    input,
    actionValidation ? {} : resolvedRequestContract(request),
    valid => action(input, valid),
    failure ? error => failure(input, error) : undefined
  );
  reply.headers(result.headers).code(result.status);
  if (result.kind === 'redirect') return sendLoginRedirect(request, reply, result.headers.Location);
  if (result.kind === 'stream') {
    try {
      await sendReadStream(reply, result.body as Readable);
    } catch {
      if (!reply.raw.destroyed && !reply.raw.writableEnded) reply.raw.destroy();
    }
    return;
  }
  if (result.kind === 'empty') return reply.send();
  return sendSerializedJson(request, reply, result);
}
/** Schema validation keeps its problem media type before any extension action. */
export function schemaReadPrelude(request: FastifyRequest, reply: FastifyReply) {
  const input = readRequest(request);
  if (!validateApiRouteRequest(input, resolvedRequestContract(request)).valid) {
    const path = requestPathname(request.raw.url ?? request.url);
    if (path === undefined) return reply.code(400).send();
    const result = invalidSchemaRead({ ...input, path });
    return sendSerializedJson(request, reply, { ...result, json: JSON.stringify(result.body) });
  }
}
