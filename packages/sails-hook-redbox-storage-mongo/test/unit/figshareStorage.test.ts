import assert from 'node:assert/strict';
import { cleanupPersistence, initializePersistence } from '@researchdatabox/redbox-core';
import { QueueBoundaryUnavailable } from '@researchdatabox/redbox-core/dist/services/figshare-v2/admin-queue-mongo';
import { storageLifetime } from '../../src/persistence/FigshareStorage';

describe('Figshare queue storage lifecycle', () => {
  let app: Sails.Application;
  beforeEach(async () => {
    app = { config: {} } as Sails.Application;
    await initializePersistence(app);
  });
  afterEach(() => cleanupPersistence(app));

  it('drains admitted pulls and closes unused primed cursors without waiting for consumers', async () => {
    const read = storageLifetime(app).readQueue;
    const gate = Promise.withResolvers<void>();
    let closed = 0;
    const start = async () => ({
      async *[Symbol.asyncIterator]() {
        await gate.promise;
        yield 1;
      },
      async close() {
        closed++;
      },
    });
    await read(start);
    const iterator = (await read(start))[Symbol.asyncIterator]();
    const pulling = iterator.next();
    const closing = cleanupPersistence(app);
    await assert.rejects(iterator.next(), { code: 'lifecycle' });
    assert.equal(closed, 0);
    gate.resolve();
    assert.deepEqual(await pulling, { done: false, value: 1 });
    await closing;
    assert.equal(closed, 2);
    await assert.rejects(read(start), { code: 'lifecycle' });
  });

  it('redacts startup and lazy read failures, closes on failure and preserves scan boundary signals', async () => {
    const read = storageLifetime(app).readQueue;
    const fail = async () => {
      throw new Error('private-query');
    };
    await assert.rejects(read(fail), { code: 'storage-read', message: 'Figshare storage read is unavailable.' });
    let closed = 0;
    for (const error of [new Error('private-query'), new QueueBoundaryUnavailable()]) {
      const rows = await read(async () => ({
        [Symbol.asyncIterator]: () => ({
          next: async () => {
            throw error;
          },
        }),
        async close() {
          closed++;
        },
      }));
      await assert.rejects(rows[Symbol.asyncIterator]().next(), failure =>
        error instanceof QueueBoundaryUnavailable
          ? failure === error
          : failure instanceof Error && failure.message === 'Figshare storage read is unavailable.'
      );
    }
    assert.equal(closed, 2);
  });
});
