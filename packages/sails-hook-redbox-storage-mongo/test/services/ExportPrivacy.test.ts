import assert from 'node:assert/strict';
import { PrismaStorage, type StorageOwner, type StoragePorts } from '../../src/persistence/StorageProtocol';

describe('Mongo export privacy', () => {
  it('applies private selection and checkpoints without logging the query or options', async () => {
    const messages: unknown[][] = [];
    const capture = (...args: unknown[]) => messages.push(args);
    const log = { verbose: capture, debug: capture, info: capture, warn: capture, error: capture, trace: capture };
    const storage = new PrismaStorage({ config: {}, log } as StorageOwner,
      { log, exportMaxRecords: 2 } as unknown as StoragePorts);
    const queries: unknown[] = [];
    storage.recordCol = {
      async list(query: unknown) {
        queries.push(query);
        return [];
      },
    } as unknown as PrismaStorage['recordCol'];
    let checks = 0;
    const checkpoint = async () => { checks++; };
    for (const format of ['csv', 'json']) {
      const output = storage.exportAllPlans('private-user', [{ name: 'private-role', branding: 'private-brand' }],
        { id: 'private-brand' }, format, '2026-09-10', '2026-01-01', 'private-type', checkpoint);
      for await (const chunk of output) assert.ok(chunk);
    }
    assert.equal(checks, 2);
    assert.equal(queries.length, 2);
    for (const query of queries) {
      for (const value of ['private-user', 'private-role', 'private-brand', 'private-type', '2026-09-10', '2026-01-01'])
        assert.ok(JSON.stringify(query).includes(value));
    }
    assert.deepEqual(messages, []);
  });
});
