import type { IncomingMessage } from 'node:http';
import { GenerationError } from '../../model/generation/errors';
import type { Upload } from '../../services/generation/documentChanges';

function invalid() {
  return new GenerationError('GENERATION_DOCUMENT_INVALID', 'Expected one document');
}
function limit() {
  return new GenerationError('GENERATION_DOCUMENT_LIMIT', 'Document exceeds upload limit');
}

// Accept only the browser FormData single-file wire shape. Bound the whole frame,
// including headers and epilogue, independently of Content-Length.
export async function receiveDocument(req: IncomingMessage, maxBytes: number, signal: AbortSignal): Promise<Upload> {
  const type = req.headers['content-type'] ?? '';
  const match = /^multipart\/form-data\s*;\s*boundary=(?:"([a-z0-9'()+_,./:=?-]{1,70})"|([a-z0-9'()+_,./:=?-]{1,70}))$/i.exec(type);
  if (!match || req.aborted || req.destroyed || req.readableEnded || req.headers['content-encoding'] !== undefined) throw invalid();
  signal.throwIfAborted();
  const boundary = match[1] ?? match[2];
  const maximum = maxBytes + 8192;
  const length = Number(req.headers['content-length'] ?? maximum);
  if (!Number.isSafeInteger(length) || length < 1) throw invalid();
  if (length > maximum) throw limit();
  const frame = Buffer.alloc(length);
  let used = 0;
  try {
    await new Promise<void>((resolve, reject) => {
      const finish = (error?: GenerationError) => {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        req.off('aborted', abort);
        req.off('close', abort);
        req.off('error', abort);
        req.off('end', end);
        req.off('data', data);
        if (error) {
          req.resume();
          reject(error);
        } else resolve();
      };
      const abort = () => finish(invalid());
      const end = () => finish(req.complete ? undefined : invalid());
      const data = (chunk: Buffer) => {
        if (!Buffer.isBuffer(chunk) || used + chunk.length > length) return finish(limit());
        used += chunk.copy(frame, used);
      };
      const timer = setTimeout(() => finish(limit()), 60_000);
      signal.addEventListener('abort', abort, { once: true });
      req.once('aborted', abort);
      req.once('close', abort);
      req.once('error', abort);
      req.once('end', end);
      req.on('data', data);
    });
    signal.throwIfAborted();
    const body = frame.subarray(0, used);
    const first = Buffer.from('--' + boundary + '\r\n');
    const split = body.indexOf('\r\n\r\n');
    if (split < first.length || split > 4096 || !body.subarray(0, first.length).equals(first)) throw invalid();
    let header: string;
    try { header = new TextDecoder('utf-8', { fatal: true }).decode(body.subarray(first.length, split)); }
    catch { throw invalid(); }
    const parts = header.split('\r\n');
    const disposition = /^Content-Disposition:\s*form-data;\s*name="([^"]+)";\s*filename="([^"]+)"$/i.exec(parts[0]);
    if (!disposition || disposition[1] !== 'document' || parts.length > 2 ||
        (parts.length === 2 && !/^Content-Type: [\w.+-]+\/[\w.+-]+$/i.test(parts[1]))) throw invalid();
    const filename = disposition[2];
    if (filename.length > 150 || filename !== filename.trim() || /[\\/]/.test(filename) ||
        [...filename].some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)) throw invalid();
    const marker = Buffer.from('\r\n--' + boundary);
    const last = body.indexOf(marker, split + 4);
    if (last < 0) throw invalid();
    const suffix = body.subarray(last + marker.length);
    if (!suffix.equals(Buffer.from('--')) && !suffix.equals(Buffer.from('--\r\n'))) throw invalid();
    const bytes = body.subarray(split + 4, last);
    if (!bytes.length || bytes.length > maxBytes) throw limit();
    return { filename, bytes: Buffer.from(bytes) };
  } finally {
    frame.fill(0);
  }
}
