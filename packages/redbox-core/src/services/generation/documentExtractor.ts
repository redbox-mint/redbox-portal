import { createHash, randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import { startBoundedDocumentParser } from './bounded-document-parser';
import type {
  GenerationDocument,
  GenerationDocumentFormat,
  GenerationDocumentPolicy,
} from '@researchdatabox/sails-ng-common';
import { GenerationError } from '../../model/generation';

import type { GenerationConfig } from '../../config/generationDefaults';

function unreadable() {
  return new GenerationError('GENERATION_DOCUMENT_UNREADABLE', 'Document text could not be extracted');
}

function passagesFrom(message: unknown, format: GenerationDocumentFormat, maxTextBytes: number, maxPages: number) {
  const limit = () => new GenerationError('GENERATION_DOCUMENT_LIMIT', 'Document exceeds extraction limits');
  if (!message || typeof message !== 'object') throw unreadable();
  if (Reflect.get(message, 'error') === 'limit') throw limit();
  const passages: unknown = Reflect.get(message, 'passages');
  if ('error' in message || !Array.isArray(passages) || !passages.length) throw unreadable();
  let total = 0;
  let previous = 0;
  return Array.from(passages, item => {
    if (!item || typeof item.text !== 'string' || !item.text.trim() || typeof item.location !== 'string') throw unreadable();
    const match = (format === 'pdf' ? /^Page ([1-9]\d*)$/ : /^Paragraph ([1-9]\d*)$/).exec(item.location);
    const number = Number(match?.[1]);
    if (!Number.isSafeInteger(number) || number <= previous) throw unreadable();
    previous = number;
    total += Buffer.byteLength(item.text);
    if (total > maxTextBytes || (format === 'pdf' && number > maxPages)) throw limit();
    return { text: String(item.text), location: String(item.location) };
  });
}

/** A slot belongs to this owner until close, including cancellation and IPC failure. */
export function documentExtractor(settings: () => GenerationConfig['documents'], environment?: Readonly<NodeJS.ProcessEnv>,
  start = startBoundedDocumentParser) {
  let activeExtractions = 0;
  return async (filename: string, bytes: Buffer, policy: GenerationDocumentPolicy, signal?: AbortSignal): Promise<GenerationDocument> => {
    signal?.throwIfAborted();
    const limits = settings();
    if (!bytes.length || bytes.length > Math.min(policy.maxFileBytes, limits.maxFileBytes)) {
      throw new GenerationError('GENERATION_DOCUMENT_LIMIT', 'Document exceeds its upload limit');
    }
    const name = [...(filename.split(/[\\/]/).at(-1) ?? '')]
      .filter(character => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127)
      .join('')
      .slice(0, 150);
    const format = extname(name).slice(1).toLowerCase() as GenerationDocumentFormat;
    if (
      !policy.formats.includes(format) ||
      (format === 'pdf' && bytes.subarray(0, 5).toString('latin1') !== '%PDF-') ||
      (format === 'docx' && !bytes.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 3, 4])))
    ) {
      throw new GenerationError('GENERATION_DOCUMENT_INVALID', 'Document format is not supported');
    }
    if (process.platform !== 'linux') {
      throw new GenerationError(
        'GENERATION_DOCUMENT_UNREADABLE',
        'Document extraction requires the bounded Linux parser runtime'
      );
    }
    if (![limits.concurrency, limits.timeoutMs, limits.maxPages].every(value => Number.isSafeInteger(value) && value > 0) ||
        limits.timeoutMs > 2_147_483_647) throw unreadable();
    if (activeExtractions >= limits.concurrency) {
      throw new GenerationError('GENERATION_RATE_LIMITED', 'Document extraction is busy', true);
    }
    activeExtractions++;
    try {
      const maxTextBytes = Math.min(policy.maxTextBytes, limits.maxTextBytes);
      const passages = await new Promise<GenerationDocument['passages']>((resolve, reject) => {
        let parser: ReturnType<typeof start>;
        try {
          parser = start(require.resolve('./document-extractor-worker'), 1024, environment);
        } catch {
          reject(unreadable());
          return;
        }
        let result: unknown;
        let failure: GenerationError | undefined;
        let stopped = false;
        const stop = (error?: GenerationError) => {
          failure ??= error;
          if (stopped) return;
          stopped = true;
          try { parser.kill('SIGKILL'); } catch { failure ??= unreadable(); }
        };
        const abort = () => stop(unreadable());
        const timer = setTimeout(() => stop(new GenerationError('GENERATION_DOCUMENT_LIMIT', 'Document extraction timed out')), limits.timeoutMs);
        parser.on('message', message => {
          if (stopped) return;
          result = message;
          clearTimeout(timer);
          stop();
        });
        parser.on('error', abort);
        parser.once('close', (code, cause) => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', abort);
          if (failure) return reject(failure);
          if (result === undefined && (cause || (code !== 0 && code !== 70 && code !== 127)))
            return reject(new GenerationError('GENERATION_DOCUMENT_LIMIT', 'Document extraction stopped'));
          try { resolve(passagesFrom(result, format, maxTextBytes, limits.maxPages)); }
          catch (error) { reject(error instanceof GenerationError ? error : unreadable()); }
        });
        signal?.addEventListener('abort', abort, { once: true });
        if (signal?.aborted) return abort();
        try {
          parser.send({ bytes, format, maxTextBytes, maxPages: limits.maxPages }, error => {
            if (error) abort();
          });
        } catch { abort(); }
      });
      signal?.throwIfAborted();
      return { id: randomUUID(), name, contentHash: createHash('sha256').update(bytes).digest('hex'), passages };
    } finally {
      activeExtractions--;
    }
  };
}
