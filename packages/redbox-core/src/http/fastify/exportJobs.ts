import type { FastifyReply, FastifyRequest } from 'fastify';
import { create as attachment } from 'content-disposition';
import { Transform } from 'node:stream';
import { finished } from 'node:stream/promises';
import { destroyExportSource } from '../../exports/destroyExportSource';
import type { ExportRequestContext } from '../../exports/BackgroundExports';
import { job, exportAccess, type ExportJobsInput, type JobAction } from '../actions/exportJobs';
import { readRequest } from './readActions';
import { sendReadStream } from './readStreams';
import { sendSerializedJson, nativeApiVersion } from './responses';
import { jobHeaders } from './generationLaunch';

const closed = (reply: FastifyReply) => reply.raw.destroyed || reply.raw.writableEnded || reply.request.raw.aborted;

export function exportGuard(request: FastifyRequest, reply: FastifyReply, action: string) {
  const facts = readRequest(request);
  const actor = facts.context.actor;
  const refusal = exportAccess(facts.context, !!actor && facts.browserSession(actor), action);
  if (refusal) return reply.headers(jobHeaders).code(refusal).send();
}

async function download(reply: FastifyReply, input: ExportJobsInput, context: ExportRequestContext, id: string) {
  const { stream, filename, byteLength } = await input.service.openDownload(context, id);
  let remaining = byteLength;
  const invalid = () => new Error('Invalid export transfer');
  const checked = new Transform({
    writableObjectMode: true,
    transform(chunk: unknown, _encoding, done) {
      const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      if (!(bytes instanceof Uint8Array) || bytes.byteLength > remaining) return done(invalid());
      remaining -= bytes.byteLength;
      done(null, bytes);
    },
    flush(done) { done(remaining === 0 ? undefined : invalid()); },
  });
  const fail = () => { if (!checked.destroyed) checked.destroy(invalid()); };
  const observe = () => {};
  checked.on('error', observe);
  stream.on('error', fail);
  const cancellation = new AbortController();
  const complete = finished(stream, { cleanup: true, writable: false, signal: cancellation.signal })
    .catch(() => { if (!stream.readableEnded) fail(); });
  const ready = Promise.withResolvers<void>();
  checked.once('readable', ready.resolve);
  checked.once('close', ready.resolve);
  const cancel = () => { checked.destroy(); ready.resolve(); };
  void Promise.resolve(reply).then(cancel, cancel);
  try {
    if (!Number.isSafeInteger(byteLength) || byteLength < 0) throw invalid();
    if (closed(reply)) return;
    stream.pipe(checked);
    await ready.promise;
    if (closed(reply)) return;
    if (checked.errored || (checked.destroyed && !checked.readableEnded)) throw invalid();
    reply.headers(jobHeaders).header('Content-Disposition', attachment(filename))
      .type('text/csv; charset=utf-8').header('Content-Length', String(byteLength));
    await sendReadStream(reply, checked);
  } finally {
    cancellation.abort();
    stream.unpipe(checked);
    checked.destroy();
    try { await destroyExportSource(stream); }
    finally {
      await complete;
      stream.off('error', fail);
      checked.off('error', observe);
    }
  }
}

export async function nativeExportJob(request: FastifyRequest, reply: FastifyReply,
  input: ExportJobsInput, action: JobAction) {
  if (closed(reply)) return;
  const denied = exportGuard(request, reply, action);
  if (denied) return denied;
  const facts = readRequest(request);
  const result = await job({
    ...facts, path: request.originalUrl.split('?')[0], language: request.session.get('langCode'),
    v2: nativeApiVersion(request) === '2.0',
  }, input, action, (context, id) => download(reply, input, context, id));
  if (!result || closed(reply)) return;
  if (reply.raw.headersSent) return void reply.raw.destroy();
  if (result.status >= 400)
    for (const key of ['Content-Disposition', 'Content-Length', 'Content-Type', 'Location']) reply.removeHeader(key);
  if (result.location) reply.header('Location', result.location);
  if (result.status === 204) return reply.headers(jobHeaders).code(204).send();
  return sendSerializedJson(request, reply, { headers: jobHeaders, status: result.status, json: result.json });
}
