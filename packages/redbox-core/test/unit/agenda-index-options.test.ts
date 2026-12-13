import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import * as runtime from '../../src/persistence/runtime';
import { inspectAgendaIndexes, prepareAgendaIndexes, selectedAgendaMongoOptions } from '../../src/queues/indexes';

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
  for (const hidden of [undefined, false]) {
    it(`accepts a visible index with hidden=${hidden}`, async () => {
      assert.equal((await inspectAgendaIndexes(database([{ ...required, hidden }])))[0].index, 'ready');
    });
  }
  for (const change of [
    { hidden: true },
    { prepareUnique: true },
    { expireAfterSeconds: 60 },
    { sparse: true },
    { unique: true },
    { collation: { locale: 'en' } },
    { partialFilterExpression: { disabled: false } },
  ]) {
    for (const alias of [false, true]) {
      it(`reports ${JSON.stringify(change)} drift for ${alias ? 'equivalent keys' : 'the required name'}`, async () => {
        const drift = { ...required, ...change, ...(alias ? { name: 'institution-queue' } : {}) };
        const db = database([drift]);
        assert.equal((await inspectAgendaIndexes(db))[0].index, 'conflicting');
        assert.equal((await inspectAgendaIndexes(database([required, drift])))[0].index, 'conflicting');
        sandbox.stub(runtime, 'mongoDatabase').resolves(db as never);
        await assert.rejects(
          prepareAgendaIndexes({ config: {}, log: { warn() {} } }, {}, 'ensure'),
          /Conflicting Agenda indexes/
        );
      });
    }
  }

  it('rejects reversed compound keys under the required name', async () => {
    const key = Object.fromEntries(Object.entries(required.key).reverse());
    assert.equal((await inspectAgendaIndexes(database([{ ...required, key }])))[0].index, 'conflicting');
  });

  it('isolates distinct servers with the same database name and never embeds the URI in the resource name', async () => {
    const resource = sandbox.stub(runtime, 'mongoResourceDatabase').resolves(database([]));
    const owner = { config: {}, log: { warn() {} } };
    for (const port of [27017, 27018, 27017]) {
      await prepareAgendaIndexes(owner, { db: 'mongodb://user:fixture@127.0.0.1:' + port + '/jobs' }, 'inspect');
    }
    const names = resource.getCalls().map(call => call.args[1]);
    for (const name of names) assert.match(name, /^agenda:[a-f0-9]{64}$/);
    assert.notEqual(names[0], names[1]);
    assert.equal(names[0], names[2]);
  });

  it('uses only selected backends and preserves the Mongo transport limits', async () => {
    const options = {
      backend: 'sqs' as const,
      connectionTimeoutMs: 123.4,
      mongoOptions: { socketTimeoutMS: 12, waitQueueTimeoutMS: 34 },
    };
    const sqs = { fnName: 'service.run', backend: 'sqs' as const };
    const mongo = { fnName: 'service.run', backend: 'mongodb' as const };
    assert.equal(selectedAgendaMongoOptions({ options, jobs: {} }), undefined);
    assert.equal(selectedAgendaMongoOptions({ jobs: { sqs } }), undefined);
    assert.deepEqual(selectedAgendaMongoOptions({ jobs: {} }), {});
    assert.equal(selectedAgendaMongoOptions({ options, jobs: { sqs, mongo } }), options);
    const url = 'mongodb://127.0.0.1/fixture';
    const owner = { config: { datastores: { mongodb: { url } } }, log: { warn() {} } };
    const resource = sandbox.stub(runtime, 'mongoResourceDatabase').resolves(database([]));
    await prepareAgendaIndexes(owner, options, 'inspect');
    sinon.assert.calledOnceWithExactly(resource, owner, sinon.match(/^agenda:[a-f0-9]{64}$/), {
      mongoUrl: url,
      mongoOptions: { ...options.mongoOptions, serverSelectionTimeoutMS: 124, connectTimeoutMS: 124 },
    });
  });
});
