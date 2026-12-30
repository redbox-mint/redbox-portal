import { stubModule } from '../support/native-module-stubs.js';
import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import * as runtime from '../../src/persistence/runtime.js';
import { effectiveAgendaBackend, inspectAgendaIndexes, prepareAgendaIndexes } from '../../src/queues/indexes.js';

describe('Agenda index option inspection', () => {
  const required = {
    name: 'findAndLockNextJobIndex',
    key: { name: 1, nextRunAt: 1, priority: -1, lockedAt: 1, disabled: 1 },
  };
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());
  function database(indexes: Record<string, unknown>[]) {
    return {
      listCollections: () => ({ next: async () => ({ name: 'agendaJobs' }) }),
      collection: () => ({ listIndexes: () => ({ toArray: async () => indexes }) }),
    } as unknown as Parameters<typeof inspectAgendaIndexes>[0];
  }
  it('uses bounded queue timeouts on the configured application datastore', async () => {
    const owner = { config: {}, log: { warn() {} } };
    const acquire = stubModule(runtime, 'mongoDatastoreResource', sandbox).resolves(database([]) as never);
    await prepareAgendaIndexes(owner, {}, 'inspect');
    assert.deepEqual(acquire.firstCall.args, [
      owner,
      'mongodb',
      'agenda',
      { socketTimeoutMS: 30000, waitQueueTimeoutMS: 30000 },
    ]);
    await prepareAgendaIndexes(owner, { mongoOptions: { waitQueueTimeoutMS: 1000 } }, 'inspect');
    assert.deepEqual(acquire.secondCall.args[3], { socketTimeoutMS: 30000, waitQueueTimeoutMS: 1000 });
  });

  it('uses an explicit database for sync or follows the default database, falling back to Mongo only for SQS', () => {
    assert.equal(effectiveAgendaBackend('Figshare-SyncRecord', undefined, 'sqs'), 'mongodb');
    assert.equal(effectiveAgendaBackend('Figshare-SyncRecord', undefined, 'postgresql'), 'postgresql');
    assert.equal(effectiveAgendaBackend('Figshare-SyncRecord', 'postgresql', 'sqs'), 'postgresql');
    assert.equal(effectiveAgendaBackend('other', undefined, 'sqs'), 'sqs');
  });
  it('requires unique, pending-only keys for delivery coalescing', async () => {
    const index = {
      name: 'agenda_pending_delivery',
      key: { name: 1, 'data.deliveryKey': 1 },
      unique: true,
      partialFilterExpression: { 'data.deliveryKey': { $type: 'string' }, nextRunAt: { $type: 'date' } },
    };
    const status = async (change: Record<string, unknown>) =>
      (await inspectAgendaIndexes(database([{ ...index, ...change }]))).find(row => row.name === index.name)?.index;
    assert.equal(await status({}), 'ready');
    assert.equal(await status({ unique: false }), 'conflicting');
    assert.equal(await status({ partialFilterExpression: { 'data.deliveryKey': { $type: 'string' } } }), 'conflicting');
  });
  for (const hidden of [undefined, false]) {
    it(`accepts a visible index with hidden=${hidden}`, async () => {
      assert.equal((await inspectAgendaIndexes(database([{ ...required, hidden }])))[0].index, 'ready');
    });
  }
  for (const change of [{ hidden: true }, { expireAfterSeconds: 60 }]) {
    for (const alias of [false, true]) {
      it(`reports ${JSON.stringify(change)} drift for ${alias ? 'equivalent keys' : 'the required name'}`, async () => {
        const drift = { ...required, ...change, ...(alias ? { name: 'institution-queue' } : {}) };
        const db = database([drift]);
        assert.equal((await inspectAgendaIndexes(db))[0].index, 'conflicting');
        assert.equal((await inspectAgendaIndexes(database([required, drift])))[0].index, 'conflicting');
        stubModule(runtime, 'mongoDatastoreResource', sandbox).resolves(db as never);
        await assert.rejects(
          prepareAgendaIndexes({ config: {}, log: { warn() {} } }, {}, 'ensure'),
          /Conflicting Agenda indexes/
        );
      });
    }
  }
});
