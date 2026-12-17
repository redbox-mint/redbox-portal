import assert from 'node:assert/strict';
import type { Db } from 'mongodb';
import type { FigshareSourceIntent, FigshareSyncModel } from '../../../src/model/storage/FigshareSyncModel';
import { FigshareSyncStore, FigshareLeaseLost } from '../../../src/services/figshare-v2/sync-store';
import { dispatchFigshare, importRecordIntent } from '../../../src/services/figshare-v2/worker';
import { fc, budget } from './properties';

type Model = { generation: number; imported: number; sync: number; cleanup: number; observe: number };
type Fixture = {
  db: Db;
  store: FigshareSyncStore;
  save: (generation: number) => Promise<{ figshareSyncIntent: FigshareSourceIntent }>;
  reset: () => void;
  deliver: () => Promise<void>;
};
const oid = 'record-1';
const brand = 'brand-1';
const pending = { 'data.deliveryKey': JSON.stringify([brand, oid]), nextRunAt: { $type: 'date' as const } };

async function check(m: Model, { store, db }: Fixture) {
  const state = (await store.get(oid))!;
  assert.equal(state.importedGeneration, m.imported);
  for (const kind of ['sync', 'observe', 'cleanup'] as const) {
    const work = state.work[kind];
    assert.equal(work.requested, m[kind], kind);
    assert.ok(work.processed <= work.requested);
    if (work.requested > work.processed) assert.notEqual(work.dueAt, null);
  }
  assert.ok(await db.collection('agendaJobs').countDocuments(pending) <= 1);
}

const actions = ['save', 'cleanup', 'overlap', 'failed hook', 'lost ack', 'dispatch', 'drop', 'expire', 'observe', 'late completion'] as const;
type Action = typeof actions[number];
function command(action: Action) {
  return {
    toString: () => action,
    check: () => true,
    async run(m: Model, f: Fixture) {
      const { store, db } = f;
      const records = db.collection('records');
      const jobs = db.collection('agendaJobs');
      const change = (fn: (s: FigshareSyncModel) => void) => store.change(oid, fn);
      // The storage suite tests how hook outcomes are merged. Here the boundary
      // is the resulting record snapshot presented to the dispatcher.
      async function save(kind: 'sync' | 'cleanup', readiness: FigshareSourceIntent['readiness'] = 'ready') {
        const record = await f.save(++m.generation);
        const source = record.figshareSyncIntent;
        source.readiness = readiness;
        source.intents[0].kind = kind;
        if (kind === 'cleanup') source.intents[0].policyId = 'onUpdate.pre.requestFigshareCleanup';
        await records.updateOne({ redboxOid: oid }, { $set: { figshareSyncIntent: source } });
        if (readiness === 'ready') {
          m.imported = m.generation;
          m[kind]++;
        }
        if (action === 'lost ack') await store.importSource(oid, brand, source);
        await importRecordIntent(store, await RecordsService.getMeta(oid));
      }
      switch (action) {
        case 'save': case 'lost ack': await save('sync'); break;
        case 'cleanup': await save('cleanup'); break;
        case 'failed hook': await save('sync', 'abandoned'); break;
        case 'overlap':
          await save('sync', 'initialising');
          await check(m, f);
          await save('sync');
          break;
        case 'observe': await store.request(oid, 'observe'); m.observe++; break;
        case 'dispatch': await Promise.all([dispatchFigshare(), dispatchFigshare()]); break;
        case 'drop': await jobs.deleteMany(pending); break;
        case 'expire': {
          await save('sync');
          assert.ok(await store.claim(oid, brand, 'old', 60000));
          await change(s => { s.leaseUntil = 0; });
          assert.ok(await store.claim(oid, brand, 'new', 60000));
          await assert.rejects(store.change(oid, s => { s.work.sync.processed++; }, 'old'), FigshareLeaseLost);
          await store.release(oid, 'new');
          break;
        }
        case 'late completion': {
          await save('sync');
          const claim = (await store.claim(oid, brand, 'worker', 60000))!;
          await save('sync');
          await store.change(oid, s => { s.work.sync.processed = claim.work.sync.requested; }, 'worker');
          await store.release(oid, 'worker');
          break;
        }
      }
      await check(m, f);
    }
  };
}

export async function exerciseDelivery(f: Fixture) {
  const commands = fc.commands([fc.constantFrom(...actions).map(command)], {
    maxCommands: 10, size: 'max', replayPath: process.env.FIGSHARE_FC_COMMAND_PATH
  });
  await fc.assert(fc.asyncProperty(commands, async sequence => {
    f.reset();
    await f.db.collection('agendaJobs').deleteMany({});
    await f.db.collection('figsharesync').deleteMany({});
    await f.store.initialise(oid, brand);
    await f.save(1);
    const model = { generation: 1, imported: 0, sync: 0, cleanup: 0, observe: 0 };
    await f.db.collection('records').updateOne({ redboxOid: oid }, { $set: { 'figshareSyncIntent.pending': false } });
    await fc.asyncModelRun(() => ({ model, real: f }), sequence);
    // End with eligible work, expire the cooldown and deliver through real Agenda.
    await command('save').run(model, f);
    await f.store.change(oid, s => { s.dispatchUntil = 0; });
    await dispatchFigshare();
    assert.equal(await f.db.collection('agendaJobs').countDocuments(pending), 1);
    await f.deliver();
    model.observe++;
    await check(model, f);
    const state = (await f.store.get(oid))!;
    assert.equal(state.work.sync.processed, model.sync);
    assert.equal(state.work.cleanup.processed, model.cleanup);
    assert.equal(state.work.observe.processed, model.observe - 1);
    assert.equal(await f.db.collection('agendaJobs').countDocuments(pending), 0);
  }), budget(true));
}
