import type { FastifyReply, FastifyRequest } from 'fastify';
import { receiveGenerationUpload, releaseGenerationUpload } from './generationUpload';
import { generationAccess, generationFailure, identifier, runGeneration,
  type GenerationAction, type GenerationInput } from '../actions/generationLaunch';
import { GenerationError } from '../../model/generation/errors';
import { readRequest } from './readActions';
import { nativeApiVersion, sendSerializedJson } from './responses';
import type { FastifyPreparation } from './preparation';
export const jobHeaders = { 'Cache-Control': 'private, no-store', Pragma: 'no-cache', Expires: '0' };
export class GenerationLifetime {
  private readonly active = new WeakMap<FastifyRequest, AbortController>();
  private readonly draining = new Set<AbortController>();
  private closing = false;
  prepare(app: FastifyPreparation) {
    app.addHook('onRequestAbort', async request => { this.active.get(request)?.abort(); });
    app.addHook('onTimeout', async request => { this.active.get(request)?.abort(); });
  }
  begin(request: FastifyRequest, action: GenerationAction) {
    const controller = new AbortController();
    if (action !== 'launch' && action !== 'getRun') {
      if (this.closing) throw new GenerationError('GENERATION_PROVIDER_UNAVAILABLE', 'Generation draining');
      this.draining.add(controller);
    }
    this.active.set(request, controller);
    return controller;
  }
  finish(request: FastifyRequest) {
    const controller = this.active.get(request);
    if (controller) this.draining.delete(controller);
    this.active.delete(request);
  }
  quiesce() {
    this.closing = true;
    for (const controller of this.draining) controller.abort();
  }
  async close() { this.quiesce(); }
}
export interface NativeGenerationInput extends GenerationInput {
  rootContext?: string;
  lifetime: GenerationLifetime;
}
function generationFacts(request: FastifyRequest, root?: string) {
  const facts = readRequest(request);
  return {
    context: facts.context, params: facts.params, body: facts.body,
    path: root && facts.path.startsWith(root + '/') ? facts.path.slice(root.length) : facts.path,
    browser: () => !!facts.context.actor && facts.browserSession(facts.context.actor),
    branding: () => facts.sessionValue('branding'), portal: () => facts.sessionValue('portal'),
  };
}
export function checkGeneration(request: FastifyRequest, input: Pick<NativeGenerationInput, 'pathRules' | 'rootContext'>,
  action: GenerationAction) {
  const facts = generationFacts(request, input.rootContext);
  const id = action === 'launch' ? undefined : identifier(action === 'getProvenance' ? facts.params.oid : facts.params.id);
  generationAccess(facts, input, action, id);
}
export function generationError(request: FastifyRequest, reply: FastifyReply, error: unknown) {
  const result = generationFailure(error, nativeApiVersion(request) === '2.0');
  return sendSerializedJson(request, reply, { headers: jobHeaders, status: result.status, json: JSON.stringify(result.body) });
}
export async function nativeGeneration(request: FastifyRequest, reply: FastifyReply,
  input: NativeGenerationInput, action: GenerationAction) {
  const closed = () => request.raw.aborted || reply.raw.destroyed || reply.raw.writableEnded;
  if (closed()) return;
  try {
    const controller = input.lifetime.begin(request, action);
    const abort = () => controller.abort();
    void Promise.resolve(reply).then(abort, abort);
    const result = await runGeneration(generationFacts(request, input.rootContext), input, action, controller.signal,
      limit => {
        if (action !== 'addDocument') throw new GenerationError('GENERATION_DOCUMENT_INVALID', 'Missing upload');
        return receiveGenerationUpload(request, limit, controller.signal);
      });
    if (closed()) return;
    const body = nativeApiVersion(request) === '2.0' ? { data: result.data, meta: {} } : result.data;
    return sendSerializedJson(request, reply, { headers: jobHeaders, status: result.status, json: JSON.stringify(body) });
  } catch (error) {
    if (!closed()) return generationError(request, reply, error);
  } finally {
    input.lifetime.finish(request);
    releaseGenerationUpload(request);
  }
}
