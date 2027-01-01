import type { FastifyReply, FastifyRequest } from 'fastify';
import { requestContext } from '../../context.js';
import { defineController } from '../../controllers.js';
import {
  readRecordMetadata,
  recordMetadataActorPrelude,
  updateRecordMetadata,
  type RecordMetadataInput,
  type RecordActionResponse,
} from '../../actions/recordMetadata.js';
import { sendApiErrors, sendSerializedJson } from '../../fastify/responses.js';
import { resolvedRequestContract } from '../../fastify/validation.js';

/** Selected production domain ports. Constructors borrow; they acquire nothing. */
export interface RecordControllerInput extends RecordMetadataInput {}
type MetadataRequest = FastifyRequest<{ Params: { oid: string }; Querystring: Record<string, unknown> }>;

/** Express res.json applies HTTP freshness and HEAD handling after the action.
 * Apply the same fresh@2 semantics; no domain option or envelope lives here. */
function send(request: MetadataRequest, reply: FastifyReply, result: RecordActionResponse) {
  reply.headers(result.headers).code(result.status);
  // Express serializes before freshness and HEAD handling, within its action guard.
  // Send those exact bytes so a stateful toJSON is never evaluated a second time.
  const json = JSON.stringify(result.body);
  return sendSerializedJson(request, reply, { ...result, json });
}
/** Existing validation position: policies and CSRF precede the envelope check. */
export function recordMetadataBodyPrelude(request: FastifyRequest, reply: FastifyReply): FastifyReply | void {
  const refusal = recordMetadataActorPrelude({
    headers: request.headers,
    query: request.query as Record<string, unknown>,
    context: requestContext(request),
  });
  if (refusal) return send(request as MetadataRequest, reply, refusal);
  const body = request.body ?? {};
  if (!body || typeof body !== 'object' || Array.isArray(body))
    return sendApiErrors(request, reply, 400, [{ detail: 'Invalid record body' }]);
}
/** Only native request/response adaptation. Both hosts execute the same actions. */
export class RecordController {
  constructor(protected readonly input: RecordControllerInput) {}
  private async execute(
    request: MetadataRequest,
    reply: FastifyReply,
    action: typeof readRecordMetadata | typeof updateRecordMetadata,
    failure: string,
    detail = failure
  ): Promise<unknown> {
    try {
      return send(
        request,
        reply,
        await action(
          this.input,
          {
            params: request.params,
            query: request.query,
            body: request.body,
            headers: request.headers,
            context: requestContext(request),
          },
          resolvedRequestContract(request)
        )
      );
    } catch {
      this.input.log.error(failure);
      return sendApiErrors(request, reply, 500, [{ detail }]);
    }
  }
  async getMeta(request: MetadataRequest, reply: FastifyReply): Promise<unknown> {
    return this.execute(request, reply, readRecordMetadata, 'Record read failed', 'Record read failed.');
  }
  async updateMeta(request: MetadataRequest, reply: FastifyReply): Promise<unknown> {
    return this.execute(request, reply, updateRecordMetadata, 'Record mutation failed');
  }
}
export const recordController = defineController({
  name: 'webservice/RecordController',
  actions: ['getMeta', 'updateMeta'],
  create: (input: RecordControllerInput) => new RecordController(input),
});
