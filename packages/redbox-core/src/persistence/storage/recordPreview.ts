import type { MongoRuntimeOptions } from '@prisma/orm-mongo/family-runtime';
import type { Db } from 'mongodb';
import { NamedQueryAssistanceError } from '../../utilities/NamedQueryPreview.js';
import type { NamedQueryRequest } from '../reference/NamedQueryExecution.js';
import type { StoragePrismaClient } from '../prisma/client.js';

export type PreviewBudget = NonNullable<NamedQueryRequest['previewBudget']>;

export function previewMilliseconds(budget: PreviewBudget): number {
  const remaining = budget.remaining();
  // Zero disables both database timeouts. Never round up or overflow a timer.
  if (!Number.isSafeInteger(remaining) || remaining <= 0 || remaining > 2147483647)
    throw new NamedQueryAssistanceError('PREVIEW_TIMEOUT', 408);
  return remaining;
}

export function previewFailure(error: unknown): never {
  // Prisma can wrap driver failures. Preserve other errors, including budget expiry.
  const seen = new Set<object>();
  let cause = error;
  while (cause && typeof cause === 'object' && !seen.has(cause)) {
    seen.add(cause);
    if ('code' in cause && (cause.code === 50 || cause.code === '57014'))
      throw new NamedQueryAssistanceError('PREVIEW_TIMEOUT', 408);
    cause = 'cause' in cause ? cause.cause : undefined;
  }
  throw error;
}

const readStages = new Set(['$match', '$count', '$sort', '$skip', '$limit', '$project']);

/** Prisma's stock Mongo transport calls aggregate(pipeline) without options.
 * Keep Prisma's typed plans, parameter encoding and decoding, and supply only
 * the deadline-aware read transport over the application's borrowed database.
 */
export async function recordPreviewRuntime(client: StoragePrismaClient, db: Db, budget: PreviewBudget) {
  const { createMongoRuntime } = await import('@prisma/orm-mongo/family-runtime');
  return createMongoRuntime({
    context: client.context,
    driver: {
      async *execute<Row>(command: Parameters<MongoRuntimeOptions['driver']['execute']>[0]) {
        if (
          command.kind !== 'aggregate' ||
          command.collection !== 'record' ||
          !command.pipeline.some(stage => '$count' in stage || '$limit' in stage) ||
          command.pipeline.some(stage => Object.keys(stage).some(key => !readStages.has(key)))
        )
          throw new NamedQueryAssistanceError('PREVIEW_DEADLINE_UNSUPPORTED', 400);
        const maxTimeMS = previewMilliseconds(budget);
        const signal = AbortSignal.timeout(maxTimeMS);
        try {
          const cursor = db.collection(command.collection).aggregate([...command.pipeline], { maxTimeMS, signal });
          for await (const row of cursor) yield row as Row;
        } catch (error) {
          if (signal.aborted) throw new NamedQueryAssistanceError('PREVIEW_TIMEOUT', 408);
          previewFailure(error);
        }
      },
      async run() {
        throw new NamedQueryAssistanceError('PREVIEW_DEADLINE_UNSUPPORTED', 400);
      },
      async close() {
        // The application owns the pool.
      },
    },
  });
}
