import type { FastifyRequest } from 'fastify';
import type { GenerationUploadOwner } from './generationUploadOwner';
import { receiveDocument } from '../express/generationUpload';
import { GenerationError } from '../../model/generation/errors';

type Reader = (limit: number, signal: AbortSignal) => ReturnType<typeof receiveDocument>;
const readers = new WeakMap<FastifyRequest, Reader>();

/** Capture a single bounded operation, never a public raw stream accessor. */
export function bindGenerationUpload(request: FastifyRequest, view: FastifyRequest, owner?: GenerationUploadOwner) {
  readers.delete(view);
  if (!owner || request.method !== 'POST' || !owner.matches(request.routeOptions.config, request.routeOptions.url)) return;
  const raw = request.raw;
  readers.set(view, (limit, signal) => receiveDocument(raw, limit, signal));
}

export function releaseGenerationUpload(view: FastifyRequest) { readers.delete(view); }
export function receiveGenerationUpload(view: FastifyRequest, limit: number, signal: AbortSignal) {
  const read = readers.get(view);
  readers.delete(view);
  if (!read) throw new GenerationError('GENERATION_DOCUMENT_INVALID', 'Missing upload');
  return read(limit, signal);
}
