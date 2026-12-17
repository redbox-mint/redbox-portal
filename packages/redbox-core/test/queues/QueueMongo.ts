import { AsyncLocalStorage } from 'node:async_hooks';
import assert from 'node:assert/strict';
import { MongoClient, ObjectId } from 'mongodb';
import * as sinon from 'sinon';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { RecordTriggers } from '../../src/records/RecordTriggers';
import { convertQueuedRecordHookData, migrateQueuedRecordHooks } from '../../src/queues/migrateRecordHooks';
import { agendaDatabase } from '../../src/queues/indexes';
import { ApplicationRuntime } from '../../src/application';
import { AgendaQueue, prepareAgendaIndexes } from '../../src/queues';
import {
  cleanupPersistence,
  initializeOwnedPersistence,
  mongoDatabase,
  persistenceOperation,
  persistenceStatus,
  runAcceptedPersistenceWork,
} from '../../src/persistence/runtime';
import { initializeOwnedReferencePersistence, getReferenceRepositories } from '../../src/persistence/reference/runtime';
import { ensureReferencePersistenceIndexes } from '../../src/persistence/reference/preflight';
import { GridFSDriver } from '../../src/storage/GridFSDriver';
import type { AgendaQueueConfig } from '../../src/config/agendaQueue.config';

const log = { warn() {}, verbose() {}, error() {}, info() {} };
async function until(check: () => boolean | Promise<boolean>) {
  const end = performance.now() + 5000;
  while (!(await check())) {
    assert(performance.now() < end, 'Queue condition did not settle');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}
describe('standalone Agenda lifecycle on MongoDB', function () {
  this.timeout(30000);
  let native: MongoClient;
  let base: URL;
  const names: string[] = [];
  const apps: ApplicationRuntime[] = [];
  before(async () => {
    assert.equal(Reflect.get(globalThis, 'sails'), undefined);
    assert(process.env.LIFECYCLE_TEST_MONGO_URL, 'Real Mongo is required; no skips');
    base = new URL(process.env.LIFECYCLE_TEST_MONGO_URL);
    assert.equal(base.pathname, '/sr_p3_lifecycle');
    native = await new MongoClient(base.href).connect();
  });
  afterEach(async () => {
    for (const app of apps.splice(0)) await app.stop();
  });
  after(async () => {
    if (!native) return;
    for (const name of names) await native.db(name).dropDatabase();
    await native.close();
  });
  async function fixture(
    jobs: AgendaQueueConfig['jobs'],
    handler: ConstructorParameters<typeof AgendaQueue>[0]['handler'],
    createQueue = (input: ConstructorParameters<typeof AgendaQueue>[0]) => new AgendaQueue(input)
  ) {
    const name = `sr_p3_lifecycle_queue_${process.pid}_${names.length}`;
    names.push(name);
    const url = new URL(base);
    url.pathname = '/' + name;
    const owner = { config: { datastores: { mongodb: { url: url.href } } }, log };
    initializeOwnedPersistence(owner);
    const config = { options: { processEvery: '0.02 seconds', defaultLockLifetime: 200, drainTimeoutMs: 10000 }, jobs };
    await prepareAgendaIndexes(owner, config.options, 'ensure');
    const queue = createQueue({ owner, config, log, handler });
    return { owner, queue, db: native.db(name) };
  }
  it('converts pre-existing v5 PDF jobs before claims and executes once across restart', async () => {
    const jobs = { pdf: { fnName: 'rdmpservice.queuedTriggerSubscriptionHandler' } };
    let calls = 0;
    function unexpected(): never {
      throw new Error('Unexpected dependency during queued PDF delivery.');
    }
    const triggers = new RecordTriggers({
      identities: { list: unexpected },
      counters: { incrementGlobal: unexpected },
      queue: { now: unexpected },
      effectiveUser: unexpected,
      interpolate: unexpected,
      workspaces: { addWorkspaceToRecord: unexpected, removeWorkspaceFromRecord: unexpected },
      config: { maxUploadSize: 100 },
      log: nothingLogger,
      translate: value => value,
      resolveHook: name => {
        assert.equal(name, 'pdf.create');
        return async () => {
          calls++;
        };
      },
    });
    const { owner, queue, db } = await fixture(jobs, () => async job => {
      await triggers.queuedTriggerSubscriptionHandler(job);
    });
    const config = { jobs, options: { collection: 'agendaJobs' } };
    const data = {
      oid: 'existing-record',
      record: { metadata: { template: 'sails.services.opaque.template' } },
      triggerConfiguration: { function: 'sails.services.pdfservice.createPDF', options: { filename: 'preserved.pdf' } },
    };
    const valid = await db
      .collection('agendaJobs')
      .insertOne({ name: 'pdf', type: 'normal', priority: 0, nextRunAt: new Date(), lockedAt: null, data });
    const invalid = await db.collection('agendaJobs').insertOne({
      name: 'pdf',
      data: { ...data, triggerConfiguration: { function: 'sails.services.private.unsupported' } },
    });
    await assert.rejects(migrateQueuedRecordHooks(owner, config), /conversion failed/);
    assert.equal(
      (await db.collection('agendaJobs').findOne({ _id: valid.insertedId }))!.data.triggerConfiguration.function,
      'sails.services.pdfservice.createPDF'
    );
    assert.equal(calls, 0);
    await db.collection('agendaJobs').deleteOne({ _id: invalid.insertedId });
    const unregistered = await db.collection('agendaJobs').insertOne({
      name: 'pdf',
      data: {
        ...data,
        triggerConfiguration: {
          function: 'pdf.create',
          options: { onNotifySuccess: [{ function: 'removedInstitution.callback' }] },
        },
      },
    });
    const resolveOperation = (name: string) => (name === 'pdf.create' ? unexpected : undefined);
    await assert.rejects(migrateQueuedRecordHooks(owner, config, resolveOperation), /conversion failed/);
    assert.equal(
      (await db.collection('agendaJobs').findOne({ _id: valid.insertedId }))!.data.triggerConfiguration.function,
      'sails.services.pdfservice.createPDF'
    );
    assert.equal(calls, 0);
    await db.collection('agendaJobs').deleteOne({ _id: unregistered.insertedId });
    const app = new ApplicationRuntime(owner, [{ name: 'queue', create: () => queue }], {
      migrations: async () => {
        assert.equal(await migrateQueuedRecordHooks(owner, config), 1);
      },
    });
    apps.push(app);
    await app.initialize();
    const converted = (await db.collection('agendaJobs').findOne({ _id: valid.insertedId }))!.data;
    assert.equal(converted.triggerConfiguration.function, 'pdf.create');
    assert.deepEqual(converted.record, data.record);
    assert.equal(converted.record.metadata.template, 'sails.services.opaque.template');
    assert.equal(converted.triggerConfiguration.options.filename, 'preserved.pdf');
    assert.deepEqual(converted, {
      ...data,
      triggerConfiguration: { ...data.triggerConfiguration, function: 'pdf.create' },
    });
    assert.equal(calls, 0);
    await app.activate();
    await until(async () => !!(await db.collection('agendaJobs').findOne({ _id: valid.insertedId }))!.lastFinishedAt);
    await app.stop();
    assert.equal(calls, 1);
    const restartedOwner = { config: owner.config, log };
    const restartedQueue = new AgendaQueue({
      owner: restartedOwner,
      config: { jobs, options: { processEvery: '0.02 seconds' } },
      log,
      handler: () => async job => {
        await triggers.queuedTriggerSubscriptionHandler(job);
      },
    });
    const restarted = new ApplicationRuntime(restartedOwner, [{ name: 'queue', create: () => restartedQueue }], {
      migrations: async () => {
        assert.equal(await migrateQueuedRecordHooks(restartedOwner, config), 0);
      },
    });
    apps.push(restarted);
    await restarted.initialize();
    await restarted.activate();
    await new Promise(resolve => setTimeout(resolve, 100));
    await restarted.stop();
    assert.equal(calls, 1);
    // External queue deliveries use the same finite, idempotent conversion without acknowledging early.
    assert.deepEqual(convertQueuedRecordHookData(data), converted);
    assert.deepEqual(convertQueuedRecordHookData(converted), converted);
    assert.equal(data.triggerConfiguration.function, 'sails.services.pdfservice.createPDF');
    assert.throws(() =>
      convertQueuedRecordHookData({ ...data, triggerConfiguration: { function: 'sails.services.unknown' } })
    );
  });

  it('validates nested callbacks without dispatch and migrates only selected Mongo jobs across bindings', async () => {
    const owner = { config: {}, log };
    initializeOwnedPersistence(owner);
    const fnName = 'rdmpservice.queuedTriggerSubscriptionHandler';
    const collection = 'customJobs';
    const data = {
      record: { metadata: { template: 'sails.services.opaque.template' } },
      triggerConfiguration: {
        function: 'sails.services.emailservice.sendRecordNotification',
        options: { onNotifySuccess: [{ function: 'sails.services.recordsservice.updateNotificationLog' }] },
      },
    };
    const expected = {
      ...data,
      triggerConfiguration: {
        function: 'email.sendRecordNotification',
        options: { onNotifySuccess: [{ function: 'record.updateNotificationLog' }] },
      },
    };
    const resolved: string[] = [];
    let calls = 0;
    const resolve = (name: string) => {
      resolved.push(name);
      return () => {
        calls++;
      };
    };
    async function seed() {
      const name = `sr_p3_lifecycle_queue_${process.pid}_${names.length}`;
      names.push(name);
      const url = new URL(base);
      url.pathname = '/' + name;
      const db = native.db(name);
      const rows = db.collection(collection);
      const originals = ['selected', 'external', 'unrelated'].map(job => ({
        _id: new ObjectId(),
        name: job,
        priority: 1,
        data,
      }));
      await rows.insertMany(originals);
      await db.collection('agendaJobs').insertOne(originals[0]);
      return { url: url.href, rows, originals, defaults: db.collection('agendaJobs') };
    }
    try {
      const first = await seed();
      const second = await seed();
      const map: AgendaQueueConfig = {
        options: { db: first.url, collection, backend: 'sqs' },
        jobs: {
          selected: { fnName, backend: 'mongodb' },
          external: { fnName },
          unrelated: { fnName: 'other', backend: 'mongodb' },
        },
      };
      assert.equal(await migrateQueuedRecordHooks(owner, map, resolve), 1);
      assert.deepEqual(resolved, ['email.sendRecordNotification', 'record.updateNotificationLog']);
      assert.equal(calls, 0);
      assert.deepEqual(await second.rows.findOne({ name: 'selected' }), second.originals[0]);
      assert.equal(await migrateQueuedRecordHooks(owner, map, resolve), 0);
      assert.equal(
        await migrateQueuedRecordHooks(
          owner,
          {
            options: { db: second.url, collection, backend: 'mongodb' },
            jobs: [
              { name: 'selected', fnName },
              { name: 'external', fnName, backend: 'sqs' },
              { name: 'unrelated', fnName: 'other' },
            ],
          },
          resolve
        ),
        1
      );
      for (const { rows, originals, defaults } of [first, second]) {
        assert.deepEqual(await rows.findOne({ name: 'selected' }), { ...originals[0], data: expected });
        for (const row of originals.slice(1)) assert.deepEqual(await rows.findOne({ _id: row._id }), row);
        assert.deepEqual(await defaults.findOne({}), originals[0]);
      }
      assert.equal(calls, 0);
    } finally {
      await cleanupPersistence(owner);
    }
  });

  it('avoids database access when no queued record hook uses Mongo', async () => {
    const owner = {
      log,
      get config(): never {
        throw new Error('Unexpected database access.');
      },
    };
    assert.equal(await migrateQueuedRecordHooks(owner, { jobs: [] }), 0);
    assert.equal(
      await migrateQueuedRecordHooks(owner, {
        jobs: {
          external: { fnName: 'rdmpservice.queuedTriggerSubscriptionHandler', backend: 'sqs' },
          unrelated: { fnName: 'other' },
        },
      }),
      0
    );
  });

  it('runs a pre-existing due delivery once across fresh owners, including array definitions', async () => {
    const jobs = { work: { fnName: 'bound' } };
    let calls = 0;
    const handler = () => async () => {
      calls++;
    };
    const { owner, queue, db } = await fixture(jobs, handler);
    const rows = db.collection('agendaJobs');
    const { insertedId } = await rows.insertOne({
      name: 'work',
      type: 'normal',
      priority: 0,
      nextRunAt: new Date(),
      lockedAt: null,
    });
    const first = new ApplicationRuntime(owner, [{ name: 'queue', create: () => queue }]);
    apps.push(first);
    await first.initialize();
    assert.equal(calls, 0);
    await first.activate();
    await until(async () => !!(await rows.findOne({ _id: insertedId }))?.lastFinishedAt);
    await first.stop();
    assert.equal(calls, 1);
    const nextOwner = { config: owner.config, log };
    const next = new AgendaQueue({
      owner: nextOwner,
      config: { options: { processEvery: '0.02 seconds' }, jobs: [{ name: 'work', ...jobs.work }] },
      log,
      handler,
    });
    const restarted = new ApplicationRuntime(nextOwner, [{ name: 'queue', create: () => next }]);
    apps.push(restarted);
    await restarted.initialize();
    await restarted.activate();
    await next.now('work');
    await until(async () => (await rows.countDocuments({ lastFinishedAt: { $type: 'date' } })) === 2);
    await restarted.stop();
    assert.equal(calls, 2, 'only the new request ran after restart');
    await assert.rejects(queue.now('work'), /draining/);
    assert.equal(persistenceStatus(nextOwner).pools, 0);
  });

  for (const mode of ['refuse', 'overlap']) {
    it(`honors the execution wrapper on real deliveries (${mode})`, async () => {
      const scope = new AsyncLocalStorage<number>();
      const gate = Promise.withResolvers<void>();
      const detachedGate = Promise.withResolvers<void>();
      const detached: Promise<void>[] = [];
      const entered: number[] = [];
      const finished: number[] = [];
      let wrappers = 0;
      const size = mode === 'overlap' ? 3 : 1;
      const { owner, queue, db } = await fixture(
        { work: { fnName: 'work', options: { concurrency: 3, lockLimit: 3, lockLifetime: 60000 } } },
        () => async () => {
          const token = scope.getStore();
          assert(token);
          entered.push(token);
          detached.push(
            detachedGate.promise.then(async () => {
              await assert.rejects(queue.now('work'), /draining/);
              await assert.rejects(
                persistenceOperation(owner, async () => {}),
                /draining/
              );
            })
          );
          await gate.promise;
          await persistenceOperation(owner, async () => {
            const local = await mongoDatabase(owner, 'mongodb');
            await local.collection('effects').insertOne({ token, current: scope.getStore() });
          });
        },
        input =>
          new AgendaQueue({
            ...input,
            async runAcceptedWork(work) {
              const token = ++wrappers;
              await new Promise(resolve => setImmediate(resolve));
              assert.equal(this.owner, input.owner);
              if (mode === 'refuse') throw new Error('Execution refused');
              return scope.run(token, async () => {
                try {
                  return await runAcceptedPersistenceWork(this.owner, work);
                } finally {
                  finished.push(token);
                }
              });
            },
          })
      );
      const app = new ApplicationRuntime(owner, [{ name: 'queue', create: () => queue }]);
      apps.push(app);
      const rows = db.collection('agendaJobs');
      try {
        await app.initialize();
        await app.activate();
        await rows.insertMany(
          Array.from({ length: size }, () => ({
            name: 'work',
            type: 'normal',
            priority: 0,
            nextRunAt: new Date(),
            lockedAt: null,
          }))
        );
        if (mode === 'overlap') await until(() => entered.length === size);
        else await until(async () => !!(await rows.findOne({ name: 'work' }))?.failedAt);
        const stopping = app.stop();
        gate.resolve();
        await stopping;
        detachedGate.resolve();
        await Promise.all(detached);
        assert.equal(wrappers, size);
        assert.equal(persistenceStatus(owner).operations, 0);
        assert.equal(persistenceStatus(owner).pools, 0);
        const effects = await db.collection('effects').find().toArray();
        if (mode === 'refuse') {
          assert.match((await rows.findOne({ name: 'work' }))?.failReason, /Execution refused/);
          assert.deepEqual(entered, []);
          assert.equal(effects.length, 0);
        } else {
          assert.deepEqual(entered.sort(), [1, 2, 3]);
          assert.deepEqual(finished.sort(), entered);
          assert.deepEqual(effects.map(effect => effect.token).sort(), entered);
          for (const effect of effects) assert.equal(effect.current, effect.token);
        }
      } finally {
        gate.resolve();
        detachedGate.resolve();
      }
    });
  }

  for (const phase of ['before', 'after', 'start', 'rejected', 'lost']) {
    it(`keeps the one-time delivery across shutdown at first save (${phase}) and restart`, async () => {
      const jobs = { work: { fnName: 'work', options: { lockLifetime: 60000 } }, followup: { fnName: 'followup' } };
      const gate = Promise.withResolvers<void>();
      let entered = false;
      let calls = 0;
      let stopping: Promise<void> | undefined;
      class EntryQueue extends AgendaQueue {
        protected override async prepareBackends() {
          if (phase === 'start')
            this.agendas.mongodb!.once('start', () => {
              stopping = first.stop();
              entered = true;
            });
        }
      }
      const handler = () => async () => {
        calls++;
        await persistenceOperation(current, async () => {
          const database = await mongoDatabase(current, 'mongodb');
          await database.collection('effects').insertOne({ name: 'work' });
        });
        await active.scheduleUnique('followup', new Date(Date.now() + 86400000), {}, 'work');
      };
      let wrappers = 0;
      const { owner, queue, db } = await fixture(
        jobs,
        handler,
        input =>
          new EntryQueue({
            ...input,
            async runAcceptedWork(work) {
              wrappers++;
              await new Promise(resolve => setImmediate(resolve));
              return runAcceptedPersistenceWork(this.owner, work);
            },
          })
      );
      let current = owner;
      let active = queue;
      const rows = db.collection('agendaJobs');
      const first = new ApplicationRuntime(owner, [{ name: 'queue', create: () => queue }]);
      apps.push(first);
      await first.initialize();
      const owned = await agendaDatabase(owner, {});
      const collection = owned.collection;
      // Intercept only this owner's real driver writes, leaving observers and
      // subsequent owners independent of the injected failure.
      owned.collection = new Proxy(collection, {
        apply(target, receiver, args) {
          const result: ReturnType<typeof collection> = Reflect.apply(target, receiver, args);
          if (args[0] === 'agendaJobs') {
            const update = result.updateOne.bind(result);
            result.updateOne = async (filter, change, options) => {
              if (
                phase === 'start' ||
                entered ||
                Array.isArray(change) ||
                !(change.$set?.lastRunAt instanceof Date && change.$set?.lockedAt instanceof Date)
              )
                return update(filter, change, options);
              const before = phase === 'before' || phase === 'rejected';
              const saved = before ? undefined : await update(filter, change, options);
              entered = true;
              await gate.promise;
              if (phase === 'rejected' || phase === 'lost') throw new Error('Injected first save failure');
              return saved ?? update(filter, change, options);
            };
          }
          return result;
        },
      });
      try {
        await first.activate();
        await rows.insertOne({ name: 'work', type: 'normal', priority: 0, nextRunAt: new Date(), lockedAt: null });
        await until(() => entered);
        if (phase === 'after') {
          await assert.rejects(first.stop({ deadlineMs: 10 }), /deadline/);
          assert(persistenceStatus(owner).pools > 0);
        }
        stopping ??= first.stop();
        await assert.rejects(queue.now('followup'), /draining/);
        await assert.rejects(
          persistenceOperation(owner, async () => {}),
          /draining/
        );
      } finally {
        gate.resolve();
        owned.collection = collection;
        await stopping;
      }
      const retry = phase === 'rejected' || phase === 'lost';
      const row = await rows.findOne({ name: 'work' });
      assert(row && row.lockedAt == null && row.failReason == null);
      assert.equal(row.nextRunAt instanceof Date, retry);
      assert.equal(row.lastFinishedAt instanceof Date, !retry);
      assert.equal(calls, retry ? 0 : 1);
      assert.equal(wrappers, calls);
      assert.equal(persistenceStatus(owner).operations, 0);
      assert.equal(persistenceStatus(owner).pools, 0);

      current = { config: owner.config, log };
      active = new AgendaQueue({
        owner: current,
        config: { options: { processEvery: '0.02 seconds' }, jobs },
        log,
        handler,
      });
      const next = new ApplicationRuntime(current, [{ name: 'queue', create: () => active }]);
      apps.push(next);
      await next.initialize();
      await next.activate();
      await until(async () => !!(await rows.findOne({ name: 'work' }))?.lastFinishedAt);
      await next.stop();
      assert.equal(calls, 1);
      assert.equal(await db.collection('effects').countDocuments(), 1);
      assert.equal(await rows.countDocuments({ name: 'followup', nextRunAt: { $type: 'date' } }), 1);
      assert.equal(persistenceStatus(current).operations, 0);
      assert.equal(persistenceStatus(current).pools, 0);
    });
  }

  for (const outcome of ['renewed', 'superseded', 'renewal expired']) {
    const superseded = outcome === 'superseded';
    const scenario = outcome === 'renewal expired' ? outcome : `superseded=${superseded}`;
    it(`checks Mongo ownership after a delayed execution wrapper (${scenario})`, async () => {
      const lifetime = 200;
      const gate = Promise.withResolvers<void>();
      let entered = false;
      let renewalError: unknown;
      const effects: Date[] = [];
      const { owner, queue, db } = await fixture(
        { work: { fnName: 'work', options: { lockLifetime: lifetime } } },
        () => async job => {
          assert(job.attrs.lockedAt);
          effects.push(job.attrs.lockedAt);
        },
        input =>
          new AgendaQueue({
            ...input,
            config: { ...input.config, options: { ...input.config.options, defaultLockLifetime: 60000 } },
            async runAcceptedWork(work) {
              entered = true;
              await gate.promise;
              try {
                const pending = work();
                if (outcome === 'renewal expired') clock.tick(lifetime);
                return await pending;
              } catch (error) {
                renewalError = error;
                throw error;
              }
            },
          })
      );
      const app = new ApplicationRuntime(owner, [{ name: 'queue', create: () => queue }]);
      apps.push(app);
      await app.initialize();
      const rows = db.collection('agendaJobs');
      const { insertedId: _id } = await rows.insertOne({
        name: 'work',
        type: 'normal',
        nextRunAt: new Date(),
        priority: 0,
      });
      let stopping: Promise<void> | undefined;
      // Control both lease boundaries independently of Mongo latency. Keep
      // polling, the test deadline and the real database on their own clocks.
      const clock = sinon.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
      try {
        await app.activate();
        await until(() => entered);
        stopping = app.stop();
        const original = await rows.findOne({ _id });
        assert(original?.lockedAt instanceof Date);
        const expires = original.lockedAt.getTime() + lifetime;
        clock.setSystemTime(expires);
        // This independent client changes the physical owner without telling
        // the queue. Keep the successor locked throughout the original drain.
        const successor = superseded
          ? await rows.findOneAndUpdate(
              { _id, lastModifiedBy: original.lastModifiedBy, lockedAt: { $lte: new Date(Date.now() - lifetime) } },
              { $set: { lastModifiedBy: 'other-worker', lockedAt: new Date() } },
              { returnDocument: 'after' }
            )
          : undefined;
        gate.resolve();
        await stopping;
        const after = await rows.findOne({ _id });
        if (superseded) {
          assert(successor);
          assert.deepEqual(after, successor);
          assert.equal(effects.length, 0);
        } else if (outcome === 'renewal expired') {
          assert(renewalError instanceof Error);
          assert.match(renewalError.message, /renewal expired before handler admission/);
          assert.equal(effects.length, 0);
          assert(after?.nextRunAt instanceof Date);
          assert(after.lockedAt == null && after.lastFinishedAt == null && after.failReason == null);
        } else {
          assert.equal(effects.length, 1);
          assert(effects[0].getTime() >= expires);
          assert(after?.lastFinishedAt instanceof Date);
          assert.equal(after.lockedAt, null);
        }
        assert.equal(persistenceStatus(owner).pools, 0);
        assert.equal(persistenceStatus(owner).operations, 0);
      } finally {
        clock.restore();
        gate.resolve();
        await stopping;
      }
    });
  }

  it('refuses a missing constraint without creating indexes, jobs or a logger collection', async () => {
    const { owner, queue, db } = await fixture({ work: { fnName: 'bound' } }, () => async () => {});
    const jobs = db.collection('agendaJobs');
    await jobs.dropIndex('agenda_registered_single');
    const before = await jobs.listIndexes().toArray();
    const app = new ApplicationRuntime(owner, [{ name: 'queue', create: () => queue }]);
    apps.push(app);
    await assert.rejects(app.initialize(), /indexes are not ready/);
    assert.deepEqual(await jobs.listIndexes().toArray(), before);
    assert.deepEqual(
      (await db.listCollections().toArray()).map(c => c.name),
      ['agendaJobs']
    );
    assert.equal(await jobs.countDocuments(), 0);
    assert.equal(persistenceStatus(owner).pools, 0);
  });

  it('preserves paused, locked and future jobs when archiving a separate queue database', async () => {
    const { owner, db: portal } = await fixture({}, () => undefined);
    const url = new URL(base);
    const name = portal.databaseName + '_separate';
    names.push(name);
    url.pathname = '/' + name;
    const options = { db: url.href, collection: 'otherJobs' };
    await prepareAgendaIndexes(owner, options, 'ensure');
    const queue = new AgendaQueue({ owner, config: { options, jobs: {} }, log, handler: () => undefined });
    const app = new ApplicationRuntime(owner, [{ name: 'queue', create: () => queue }]);
    apps.push(app);
    const db = native.db(name),
      jobs = db.collection(options.collection);
    const row = { name: 'unregistered', nextRunAt: null, lockedAt: null, lastFinishedAt: new Date() };
    const rows = [
      { ...row },
      { ...row, disabled: true },
      { ...row, lockedAt: new Date() },
      { ...row, nextRunAt: new Date(Date.now() + 3600000) },
    ];
    await jobs.insertMany(rows);
    await app.initialize();
    await app.activate();
    await queue.moveCompletedJobsToHistory();
    await queue.moveCompletedJobsToHistory();
    assert.deepEqual(await db.collection('otherJobsHistory').find().toArray(), [rows[0]]);
    assert.deepEqual(await jobs.find().sort({ _id: 1 }).toArray(), rows.slice(1));
    assert.equal(await portal.listCollections({ name: 'otherJobsHistory' }).hasNext(), false);
    assert.equal(await portal.listCollections({ name: 'otherJobs' }).hasNext(), false);
  });

  it('rejects schedule persistence failure before a due job can run', async () => {
    let calls = 0;
    class RejectingQueue extends AgendaQueue {
      protected override async prepareBackends() {
        this.agendas.mongodb!.db.saveJob = async () => {
          throw Error('schedule rejected');
        };
      }
    }
    const { owner, db, queue } = await fixture(
      { work: { fnName: 'bound', schedule: { method: 'now' } } },
      () => async () => {
        calls++;
      },
      input => new RejectingQueue(input)
    );
    const app = new ApplicationRuntime(owner, [{ name: 'queue', create: () => queue }]);
    apps.push(app);
    await db.collection('agendaJobs').insertOne({ name: 'work', type: 'normal', priority: 0, nextRunAt: new Date() });
    await app.initialize();
    await assert.rejects(app.activate(), /schedule rejected/);
    assert.equal(calls, 0);
    assert.equal(await db.collection('agendaJobs').countDocuments({ lockedAt: { $type: 'date' } }), 0);
    assert.equal(persistenceStatus(owner).pools, 0);
  });

  it('retains a stalled disconnect across the queue deadline and joins it on retry', async () => {
    const gate = Promise.withResolvers<void>();
    let disconnects = 0;
    class HeldQueue extends AgendaQueue {
      protected override async createMongoBackend(...args: Parameters<AgendaQueue['createMongoBackend']>) {
        const backend = await super.createMongoBackend(...args);
        const disconnect = backend.disconnect.bind(backend);
        backend.disconnect = async () => {
          disconnects++;
          await gate.promise;
          await disconnect();
        };
        return backend;
      }
    }
    const { owner, queue } = await fixture(
      {},
      () => undefined,
      input => new HeldQueue(input)
    );
    const app = new ApplicationRuntime(owner, [{ name: 'queue', create: () => queue }]);
    apps.push(app);
    await app.initialize();
    Reflect.set(queue, 'drainTimeoutMs', 25);
    try {
      await assert.rejects(app.stop(), /close failed/);
      assert.equal(disconnects, 1);
      assert(persistenceStatus(owner).pools > 0);
      Reflect.set(queue, 'drainTimeoutMs', 10000);
      const retry = app.stop();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(disconnects, 1);
      gate.resolve();
      await retry;
      assert.equal(disconnects, 1);
      assert.equal(persistenceStatus(owner).pools, 0);
    } finally {
      gate.resolve();
    }
  });

  it('uses the verified physical name for pending upserts and recovery of a running claim', async () => {
    class DeliveryQueue extends AgendaQueue {
      mongo() {
        return this.agendas.mongodb!;
      }
    }
    const name = 'Figshare-SyncRecord';
    const { owner, db, queue } = await fixture(
      { [name]: { fnName: 'bound' } },
      () => async () => {},
      input => new DeliveryQueue(input)
    );
    const jobs = db.collection('agendaJobs');
    const alias = 'site pending 2026';
    await jobs.dropIndex('agenda_pending_delivery');
    await jobs.createIndex(
      { name: 1, 'data.deliveryKey': 1 },
      {
        name: alias,
        unique: true,
        partialFilterExpression: { 'data.deliveryKey': { $type: 'string' }, nextRunAt: { $type: 'date' } },
      }
    );
    const app = new ApplicationRuntime(owner, [{ name: 'queue', create: () => queue }]);
    apps.push(app);
    await app.initialize();
    await assert.rejects(queue.scheduleUnique(name, new Date(), {}, 'blocked'), /active application/);
    await app.activate();
    const later = new Date(Date.now() + 3600000);
    const token = 'index: ' + alias + ' dup key:';
    await jobs.createIndex({ 'data.other': 1 }, { name: 'non_' + alias + '_backup', unique: true });
    await queue.scheduleUnique(name, later, { other: token }, 'first');
    await assert.rejects(queue.scheduleUnique(name, later, { other: token }, 'second'), { code: 11000 });
    const agenda = (queue as DeliveryQueue).mongo();
    const repository = agenda.db;
    const save = repository.saveJob.bind(repository);
    const wrong = Object.assign(
      new Error(`E11000 duplicate key error collection: ${jobs.namespace} index: ${alias} dup key: { other: 1 }`),
      { code: 11000, keyPattern: { other: 1 } }
    );
    repository.saveJob = async () => {
      throw wrong;
    };
    try {
      await assert.rejects(queue.scheduleUnique(name, later, {}, 'wrong'), error => error === wrong);
    } finally {
      repository.saveJob = save;
    }
    const row = await jobs.findOne({ name });
    assert(row);
    const { toJobId } = await import('agenda');
    // This claim is driven manually. Stop polling so the processor cannot
    // reclaim it while the test stages the competing pending delivery.
    await agenda.stop(false);
    const claim = await repository.lockJob(
      {
        name,
        type: 'normal',
        _id: toJobId(row._id.toHexString()),
        data: row.data,
        nextRunAt: row.nextRunAt,
        priority: 0,
      },
      undefined
    );
    assert(claim);
    // A successful state save with no subsequent definition invocation
    // must discard its unused admission while retaining the fenced claim.
    await repository.saveJobState({ ...claim, lastRunAt: new Date(), nextRunAt: null }, undefined);
    await until(() => persistenceStatus(owner).operations === 0);
    await queue.scheduleUnique(name, later, { other: 'winner' }, 'first');
    // A lost final write leaves the claim owned until drain. Restoring it
    // collides with the successor on the real aliased partial index.
    await app.stop();
    assert.equal(await jobs.countDocuments({ lockedAt: { $type: 'date' } }), 0);
    const pending = await jobs.find({ nextRunAt: { $type: 'date' } }).toArray();
    assert.equal(pending.length, 1);
    assert.equal(pending[0].data.other, 'winner');
    assert(pending[0].nextRunAt < later);
  });

  it('keeps a partially started processor and its parallel peer owned until both stop', async () => {
    const gate = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    let stops = 0;
    class ParallelQueue extends AgendaQueue {
      protected override async prepareBackends() {
        const mongo = this.agendas.mongodb!;
        const start = mongo.start.bind(mongo);
        mongo.start = async () => {
          await start();
          entered.resolve();
          throw new Error('partial start');
        };
        this.agendas.sqs = {
          start: async () => gate.promise,
          stop: async () => {
            stops++;
          },
        } as typeof mongo;
      }
    }
    const { owner, queue, db } = await fixture(
      {},
      () => async () => {},
      input => new ParallelQueue(input)
    );
    const app = new ApplicationRuntime(owner, [{ name: 'queue', create: () => queue }]);
    apps.push(app);
    await app.initialize();
    const failed = assert.rejects(app.activate(), /partial start/);
    try {
      await entered.promise;
      await until(() => app.status().cleanupPending);
      assert(persistenceStatus(owner).pools > 0);
      assert.equal(stops, 0);
      await assert.rejects(queue.now('unknown'), /draining/);
    } finally {
      gate.resolve();
      await failed;
    }
    assert.equal(stops, 1);
    assert.equal(persistenceStatus(owner).pools, 0);
    assert.equal(await db.collection('agendaJobs').countDocuments(), 0);
  });

  it('bounds backend and worker failure logs without forwarding provider secrets', async () => {
    const errors: unknown[][] = [];
    class LoggingQueue extends AgendaQueue {
      backend() {
        return this.agendas.mongodb!;
      }
    }
    const secret = 'private-queue-password-and-token';
    const { owner, queue, db } = await fixture(
      { fail: { fnName: 'test.fail' } },
      () => async () => {
        throw new Error('mongodb://operator:' + secret + '@private-host/queue');
      },
      input =>
        new LoggingQueue({
          ...input,
          log: {
            ...log,
            error: (...args: unknown[]) => {
              errors.push(args);
            },
          },
        })
    );
    const app = new ApplicationRuntime(owner, [{ name: 'queue', create: () => queue }]);
    apps.push(app);
    await app.initialize();
    (queue as LoggingQueue).backend().emit('error', new Error('Provider token=' + secret));
    await app.activate();
    await queue.now('fail', {});
    await until(async () => !!(await db.collection('agendaJobs').findOne({ name: 'fail' }))?.failedAt);
    const backend = (queue as LoggingQueue).backend();
    const now = backend.now;
    const failure = new Error('Provider token=' + secret);
    backend.now = async () => {
      throw failure;
    };
    try {
      await assert.rejects(queue.now('fail', {}), error => error === failure);
    } finally {
      backend.now = now;
    }
    await app.stop();
    assert(errors.some(args => String(args[0]).includes('Failed to start job now')));
    assert(errors.some(args => String(args[0]).includes('backend error')));
    assert(errors.some(args => String(args[0]).includes('Job fail failed')));
    assert.equal(JSON.stringify(errors).includes(secret), false);
    assert.equal(
      errors.flat().some(value => value instanceof Error),
      false
    );
  });

  it('defines without claims, schedules or submissions, then activates and schedules once', async () => {
    let calls = 0;
    const { owner, queue, db } = await fixture(
      {
        work: { fnName: 'bound', schedule: { method: 'now' } },
        repeat: {
          fnName: 'bound',
          schedule: { method: 'every', intervalOrSchedule: '1 hour', opts: { skipImmediate: true } },
        },
      },
      () => async () => {
        calls++;
      }
    );
    const app = new ApplicationRuntime(owner, [{ name: 'queue', create: () => queue }]);
    apps.push(app);
    await db
      .collection('agendaJobs')
      .insertOne({ name: 'work', type: 'normal', priority: 0, nextRunAt: new Date(), lockedAt: null });
    const indexes = await db.collection('agendaJobs').listIndexes().toArray();
    await app.initialize();
    await assert.rejects(queue.now('work'), /active application/);
    assert.throws(() => queue.every('repeat', '1 hour'), /active application/);
    assert.throws(() => queue.schedule('work', 'in 1 hour'), /active application/);
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(calls, 0);
    assert.equal(await db.collection('agendaJobs').countDocuments(), 1);
    assert.deepEqual(await db.collection('agendaJobs').listIndexes().toArray(), indexes, 'startup performs no DDL');
    assert.equal(await db.listCollections({ name: 'agenda_logs' }).hasNext(), false);
    const first = app.activate();
    assert.equal(app.activate(), first);
    await first;
    await until(() => calls === 2);
    assert.equal(await db.collection('agendaJobs').countDocuments({ name: 'repeat' }), 1);
    await app.activate();
    assert.equal(await db.collection('agendaJobs').countDocuments(), 3);
    await app.stop();
    assert.equal(persistenceStatus(owner).pools, 0);
  });
  it('persists startup schedules before claiming an existing due recurring job', async () => {
    const saving = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>();
    let calls = 0;
    class HeldScheduleQueue extends AgendaQueue {
      protected override async prepareBackends() {
        const repository = this.agendas.mongodb!.db;
        const save = repository.saveJob.bind(repository);
        repository.saveJob = async (...values) => {
          if (values[0].name === 'repeat') {
            saving.resolve();
            await release.promise;
          }
          return save(...values);
        };
      }
    }
    const { owner, queue, db } = await fixture(
      {
        repeat: {
          fnName: 'bound',
          schedule: { method: 'every', intervalOrSchedule: '1 hour' },
        },
      },
      () => async () => {
        calls++;
      },
      input => new HeldScheduleQueue(input)
    );
    const app = new ApplicationRuntime(owner, [{ name: 'queue', create: () => queue }]);
    apps.push(app);
    await db.collection('agendaJobs').insertOne({
      name: 'repeat',
      type: 'single',
      priority: 0,
      nextRunAt: new Date(),
      lockedAt: null,
      repeatInterval: '1 hour',
    });
    await app.initialize();
    const activating = app.activate();
    try {
      await saving.promise;
      await new Promise(resolve => setTimeout(resolve, 100));
      assert.equal(calls, 0, 'No due job may run before the startup schedule write settles');
      assert.equal((await db.collection('agendaJobs').findOne({ name: 'repeat' }))!.lockedAt, null);
    } finally {
      release.resolve();
      await activating;
    }
    await until(() => calls === 1);
    await app.stop();
    assert.equal(persistenceStatus(owner).pools, 0);
  });
  for (const stage of ['migrations', 'coreBootstrap'] as const) {
    it(`does not start processing after ${stage} failure`, async () => {
      let calls = 0;
      const { owner, queue, db } = await fixture(
        { work: { fnName: 'bound', schedule: { method: 'now' } } },
        () => async () => {
          calls++;
        }
      );
      const fail = async () => {
        throw new Error('Required startup failed');
      };
      const app = new ApplicationRuntime(
        owner,
        [{ name: 'queue', create: () => queue }],
        stage === 'migrations' ? { migrations: fail } : { coreBootstrap: [{ name: 'remote-import', run: fail }] }
      );
      apps.push(app);
      await assert.rejects(app.initialize(), /Required startup/);
      assert.equal(calls, 0);
      assert.equal(await db.collection('agendaJobs').countDocuments(), 0);
      assert.equal(persistenceStatus(owner).pools, 0);
      await assert.rejects(app.activate());
    });
  }
  it('cleans an activated processor when a later participant fails, retaining emitted effects', async () => {
    let calls = 0;
    const { owner, queue, db } = await fixture(
      { work: { fnName: 'bound', schedule: { method: 'now' } } },
      () => async () => {
        calls++;
      }
    );
    const app = new ApplicationRuntime(owner, [
      { name: 'queue', create: () => queue },
      {
        name: 'later',
        create: () => ({
          initialize: async () => {},
          activate: async () => {
            await until(() => calls === 1);
            throw Error('Later activation failed');
          },
          close: async () => {},
        }),
      },
    ]);
    apps.push(app);
    await app.initialize();
    await assert.rejects(app.activate(), /Later activation failed/);
    assert.equal(app.status().ready, false);
    assert.equal(app.status().cleanupPending, false);
    assert.equal(persistenceStatus(owner).pools, 0);
    assert.equal(await db.collection('agendaJobs').countDocuments({ lastFinishedAt: { $type: 'date' } }), 1);
    await db.collection('agendaJobs').insertOne({ name: 'work', type: 'normal', priority: 0, nextRunAt: new Date() });
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(calls, 1);
  });
  it('fails initialization on missing handlers without creating jobs or acquiring a processor', async () => {
    const { owner, queue, db } = await fixture({ missing: { fnName: 'unbound' } }, () => undefined);
    const app = new ApplicationRuntime(owner, [{ name: 'queue', create: () => queue }]);
    apps.push(app);
    await assert.rejects(app.initialize(), /requires a bound handler/);
    assert.equal(await db.collection('agendaJobs').countDocuments(), 0);
    assert.equal(persistenceStatus(owner).pools, 0);
  });
  for (const ownDeadline of [false, true])
    it(`preserves real handler completion through ${ownDeadline ? 'queue and host' : 'host'} deadline/retry`, async () => {
      const { promise: held, resolve: release } = Promise.withResolvers<void>();
      const { promise: entered, resolve: enter } = Promise.withResolvers<void>();
      const { promise: detachedGate, resolve: detach } = Promise.withResolvers<void>();
      let detached!: Promise<void>;
      let queue!: AgendaQueue;
      const fixtureInput = await fixture(
        {
          work: { fnName: 'work', options: { lockLifetime: 2000 } },
          audit: { fnName: 'audit' },
        },
        name =>
          name === 'audit'
            ? async () => {}
            : async () => {
                detached = (async () => {
                  await detachedGate;
                  await assert.rejects(queue.now('audit'), /draining/);
                  await persistenceOperation(owner, async () => {});
                })();
                void detached.catch(() => {});
                enter();
                await held;
                await getReferenceRepositories(owner).recordTypes.createDefinition({
                  branding: brand,
                  name: 'completion',
                  packageType: 'dataset',
                });
                await persistenceOperation(owner, () => bytes.put('audit.txt', 'completed'));
                await queue.now('audit', { result: 'completed' });
              }
      );
      const { owner, db } = fixtureInput;
      queue = fixtureInput.queue;
      const brand = new ObjectId().toHexString();
      // The current GridFS adapter's Sails shutdown hook refuses new calls as
      // soon as drain begins. Borrow the worker's owned database directly.
      const bytes = new GridFSDriver({ bucketName: 'completion-bytes' }, undefined, () =>
        mongoDatabase(owner, 'mongodb')
      );
      await ensureReferencePersistenceIndexes(owner);
      const app = new ApplicationRuntime(owner, [
        {
          name: 'reference',
          create: () => ({ initialize: () => initializeOwnedReferencePersistence(owner), close: async () => {} }),
        },
        { name: 'queue', create: () => queue },
      ]);
      apps.push(app);
      await app.initialize();
      await app.activate();
      // Warm the bucket before measuring deadline behavior, including its driver indexes.
      await bytes.put('warmup.txt', 'ready');
      if (ownDeadline) Reflect.set(queue, 'drainTimeoutMs', 25);
      await queue.now('work');
      await entered;
      const stopping = app.stop({ deadlineMs: 10 });
      const failedStop = assert.rejects(stopping, /deadline/);
      assert.equal(app.status().ready, false);
      await assert.rejects(queue.now('audit'), /draining/);
      assert.throws(() => getReferenceRepositories(owner), /not been initialized/);
      await failedStop;
      if (ownDeadline) {
        await assert.rejects(queue.drain(), /deadline/);
        // The first attempt deliberately expires the queue's own deadline. Allow
        // real backend finalization on retry; completing Mongo I/O within 25 ms
        // is not part of the admission contract being exercised.
        Reflect.set(queue, 'drainTimeoutMs', 10000);
      }
      assert.equal(app.status().cleanupPending, true);
      assert.equal(app.status().stopFailed, true);
      assert(persistenceStatus(owner).pools > 0);
      assert(persistenceStatus(owner).prismaClients > 0);
      release();
      try {
        await app.stop({ deadlineMs: 15000 });
        assert.equal(await db.collection('recordtype').countDocuments({ name: 'completion' }), 1);
        assert.equal(await db.collection('completion-bytes.files').countDocuments({ filename: 'audit.txt' }), 1);
        assert.equal(
          await db.collection('agendaJobs').countDocuments({ name: 'audit' }),
          1,
          'accepted completion enqueue is durable'
        );
        assert.equal(
          await db.collection('agendaJobs').countDocuments({ name: 'work', lastFinishedAt: { $type: 'date' } }),
          1
        );
        assert.equal(persistenceStatus(owner).pools, 0);
        assert.equal(persistenceStatus(owner).prismaClients, 0);
        detach();
        await assert.rejects(detached, /draining/);
      } finally {
        release();
        detach();
      }
    });
  after(() => {
    assert.equal(Reflect.get(globalThis, 'sails'), undefined);
    assert.equal(
      Object.keys(require.cache).some(file =>
        /\/node_modules\/sails\/|\/redbox-core\/(?:dist|src)\/(?:index|CoreBase|CoreService)\.[jt]s$|\/compat\//.test(
          file
        )
      ),
      false
    );
  });
});
