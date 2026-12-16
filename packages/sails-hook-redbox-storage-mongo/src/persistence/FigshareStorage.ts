import {
  type FigshareAdminPreviewStore,
  MongoFigshareAdminPreviewStore,
  mongoDatabase,
  persistenceOperation,
  PersistenceError,
  registerPersistenceResource,
} from '@researchdatabox/redbox-core';
import { QueueBoundaryUnavailable } from '@researchdatabox/redbox-core/dist/services/figshare-v2/admin-queue-mongo';

function guarded<T>(app: Sails.Application, read: boolean, operation: () => Promise<T>): Promise<T> {
  return persistenceOperation(app, operation).catch(error => {
    if (error instanceof PersistenceError || error instanceof QueueBoundaryUnavailable) throw error;
    if (read) throw new PersistenceError('storage-read', 'Figshare storage read is unavailable.');
    throw new PersistenceError('storage-unknown', 'Preview operation failed. Reconcile the outcome before retrying.');
  });
}

// Acquiring the facade is synchronous. Only its methods acquire a database or start IO.
export function previewStore(app: Sails.Application): FigshareAdminPreviewStore {
  const run = <T>(operation: (store: FigshareAdminPreviewStore) => Promise<T>, read = false) =>
    guarded(app, read, async () =>
      operation(new MongoFigshareAdminPreviewStore(await mongoDatabase(app, 'redboxStorage')))
    );
  return {
    insert: (...args) => run(store => store.insert(...args)),
    lookup: (...args) => run(store => store.lookup(...args), true),
    claim: (...args) => run(store => store.claim(...args)),
    cancel: (...args) => run(store => store.cancel(...args)),
    finish: (...args) => run(store => store.finish(...args)),
  };
}

// A consumer may pause indefinitely or never start. Admit individual pulls, then
// close idle cursors after the runtime has drained all admitted operations.
export function queueReader(app: Sails.Application) {
  const open = new Set<() => Promise<void>>();
  registerPersistenceResource(app, 'storage-figshare-queue', {
    close: async () => {
      for (const close of open) await close();
    },
  });
  return <T>(start: () => Promise<AsyncIterable<T>>): Promise<AsyncIterable<T>> =>
    guarded(app, true, async () => {
      const source = await start();
      const iterator = source[Symbol.asyncIterator]();
      const close = async () => {
        if (!open.has(close)) return;
        // Mongo primes the cursor for exact-ID fallback. Returning an unstarted
        // async generator alone would never execute its finally block.
        if ('close' in source && typeof source.close === 'function') await source.close();
        else await iterator.return?.();
        open.delete(close);
      };
      open.add(close);
      const result: AsyncIterableIterator<T> = {
        [Symbol.asyncIterator]() {
          return this;
        },
        next: () =>
          guarded(app, true, async () => {
            if (!open.has(close)) return { done: true, value: undefined };
            try {
              const row = await iterator.next();
              if (row.done) await close();
              return row;
            } catch (error) {
              await close();
              throw error;
            }
          }),
        return: () =>
          guarded(app, true, async () => {
            await close();
            return { done: true, value: undefined };
          }),
      };
      return result;
    });
}
