import * as sinon from 'sinon';
import { cleanupServiceTestGlobals, createMockSails, setupServiceTestGlobals } from './testHelper';
import { strict as assert } from 'node:assert';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { harvestRuns } from '../../src/config/harvestRuns.config';
import { Services } from '../../src/records/HarvestRuns';
import type { HarvestHistoryRetentionResult } from '../../src/HarvestRunService';

type Input = ConstructorParameters<typeof Services.HarvestRunService>[0];
const result: HarvestHistoryRetentionResult = {
  enabled: true,
  dryRun: false,
  runs: 1,
  events: 2,
  chunks: 3,
  successfulCutoff: 'old',
  failedCutoff: 'older',
};

function owner(pruneHistory?: Input['pruneHistory']) {
  const logs: string[] = [];
  const retention = { ...harvestRuns.retention };
  const input: Input = {
    records: {} as Input['records'],
    storage: {} as Input['storage'],
    workflows: {} as Input['workflows'],
    repository: {} as Input['repository'],
    config: { harvestRuns: { retention } },
    log: {
      ...nothingLogger,
      info(message: unknown) {
        logs.push(String(message));
      },
    },
    pruneHistory,
  };
  return { service: new Services.HarvestRunService(input), input, retention, logs };
}

describe('Owned harvest history retention', () => {
  it('requires the owner provider for both operations and accepts a later binding', async () => {
    const { service, input, logs } = owner();
    await assert.rejects(service.pruneHistory(), /pruneHistory/);
    await assert.rejects(service.pruneHistoryJob(), /pruneHistory/);
    input.pruneHistory = async () => result;
    assert.equal(await service.pruneHistory(), result);
    assert.deepEqual(logs, []);
  });

  it('captures the receiver, settings and explicit false before dispatch and refreshes on the next call', async () => {
    const { service, input, retention } = owner(async function (this: Input, config, options, heartbeat) {
      assert.equal(this, input);
      assert.equal(config.batchSize, 17);
      assert.deepEqual(options, { dryRun: false });
      assert.equal(heartbeat, undefined);
      return result;
    });
    retention.batchSize = 17;
    const options = { dryRun: false };
    const first = service.pruneHistory(options);
    options.dryRun = true;
    retention.batchSize = 0;
    input.pruneHistory = async config => {
      assert.equal(config.batchSize, 0);
      throw new Error('invalid batch');
    };
    assert.equal(await first, result);
    await assert.rejects(service.pruneHistory(), /invalid batch/);
  });

  it('preserves a dry run supplied through an accessor on the options prototype', async () => {
    class Preview {
      get dryRun() {
        return true;
      }
    }
    const { service } = owner(async (_, options) => {
      assert.deepEqual(options, { dryRun: true });
      return { ...result, dryRun: true };
    });
    assert.equal((await service.pruneHistory(new Preview())).dryRun, true);
  });

  it('keeps fresh defaults after a provider mutates its copies', async () => {
    const { service, input } = owner(async (config, options) => {
      assert.deepEqual(config, harvestRuns.retention);
      assert.deepEqual(options, {});
      config.enabled = false;
      options.dryRun = true;
      return result;
    });
    input.config = {};
    await service.pruneHistory();
    await service.pruneHistory();
    assert.equal(harvestRuns.retention.enabled, true);
  });

  it('propagates heartbeat failures and logs only the next successful job', async () => {
    const { service, logs } = owner(async (_, options, heartbeat) => {
      assert.deepEqual(options, {});
      await heartbeat?.();
      return result;
    });
    const job = {
      touches: 0,
      async touch() {
        if (++this.touches === 1) throw new Error('expired');
      },
    };
    await assert.rejects(service.pruneHistoryJob(job), /expired/);
    assert.deepEqual(logs, []);
    assert.equal(await service.pruneHistoryJob(job), undefined);
    assert.equal(job.touches, 2);
    assert.deepEqual(logs, ['HarvestRunService:: History retention: ' + JSON.stringify(result)]);
  });

  it('drains overlapping work through logging despite rejection and leaves other owners open', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const { service, logs } = owner(async (_, options) => {
      if (options.dryRun) throw new Error('preview failed');
      await gate;
      return result;
    });
    const other = owner(async () => ({ ...result, runs: 7 }));
    const job = service.pruneHistoryJob();
    const failed = assert.rejects(service.pruneHistory({ dryRun: true }), /preview failed/);
    service.quiesce();
    let drained = false;
    const drain = service.drain().then(() => {
      drained = true;
      assert.equal(logs.length, 1);
    });
    await failed;
    await assert.rejects(service.pruneHistory(), { statusCode: 503 });
    await assert.rejects(service.pruneHistoryJob(), { statusCode: 503 });
    await other.service.pruneHistoryJob();
    assert.match(other.logs[0], /"runs":7/);
    assert.equal(drained, false);
    assert.deepEqual(logs, []);
    release();
    await Promise.all([job, drain]);
    assert.equal(drained, true);
  });
});

for (const adapter of ['Sails', 'owned']) {
  describe(`${adapter} harvest retention inputs`, () => {
    const sandbox = sinon.createSandbox();
    const dispatch = sandbox.stub().resolves(result);
    let service: Pick<Services.HarvestRunService, 'pruneHistory' | 'pruneHistoryJob'>;
    let settings: { retention?: unknown };
    let database: sinon.SinonStub | undefined;

    beforeEach(() => {
      dispatch.resetHistory();
      const fixture = owner(dispatch);
      settings = fixture.input.config.harvestRuns!;
      if (adapter === 'owned') {
        service = fixture.service;
        return;
      }
      const app = createMockSails();
      app.config.harvestRuns = settings;
      setupServiceTestGlobals(app);
      const host: typeof import('../../src/services/HarvestRunService') = require('../../src/services/HarvestRunService');
      service = new host.Services.HarvestRunService();
      database = sandbox.stub(require('../../src/persistence/runtime'), 'mongoDatabase').resolves();
      sandbox
        .stub(require('../../src/utilities/HarvestHistoryRetention'), 'pruneHarvestHistory')
        .callsFake((_: unknown, ...args: unknown[]) => dispatch(...args));
    });

    afterEach(() => {
      sandbox.restore();
      if (adapter === 'Sails') cleanupServiceTestGlobals();
    });

    it('rejects malformed policy and options before resolving storage or pruning', async () => {
      for (const value of [false, null, [], 0, 'off', new Date()]) {
        settings.retention = value;
        await assert.rejects(service.pruneHistory(), /retention/i);
        await assert.rejects(service.pruneHistoryJob(), /retention/i);
        delete settings.retention;
        await assert.rejects(Reflect.apply(service.pruneHistory, service, [value]), /options/i);
      }
      assert.equal(database?.callCount ?? 0, 0);
      assert.equal(dispatch.callCount, 0);
      await service.pruneHistory();
      assert.deepEqual(dispatch.firstCall.args.slice(0, 2), [harvestRuns.retention, {}]);
    });

    it('captures disabled partial settings and a preview before yielding and refreshes both later', async () => {
      const policy = Object.assign(Object.create(null), { enabled: false });
      settings.retention = policy;
      const options = { dryRun: true };
      const manual = service.pruneHistory(options);
      const job = service.pruneHistoryJob();
      policy.enabled = true;
      options.dryRun = false;
      await Promise.all([manual, job]);
      const disabled = { ...harvestRuns.retention, enabled: false };
      assert.deepEqual(dispatch.firstCall.args.slice(0, 2), [disabled, { dryRun: true }]);
      assert.deepEqual(dispatch.secondCall.args.slice(0, 2), [disabled, {}]);
      await service.pruneHistory(options);
      assert.deepEqual(dispatch.thirdCall.args.slice(0, 2), [harvestRuns.retention, { dryRun: false }]);
    });

    it('reads inherited dryRun once and recovers from a rejected dispatch', async () => {
      let reads = 0;
      class Preview {
        get dryRun() {
          return ++reads === 1;
        }
      }
      dispatch.onFirstCall().rejects(new Error('storage unavailable'));
      await assert.rejects(service.pruneHistory(new Preview()), /storage unavailable/);
      assert.equal(reads, 1);
      assert.deepEqual(dispatch.firstCall.args[1], { dryRun: true });
      await service.pruneHistory();
      assert.deepEqual(dispatch.secondCall.args[1], {});
    });
  });
}
