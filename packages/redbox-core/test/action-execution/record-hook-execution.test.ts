import { nothingLogger } from '@researchdatabox/sails-ng-common';
import * as Effect from 'effect/Effect';
import assert from 'node:assert/strict';
import { from } from 'rxjs';
import { createActionExecutionOperation } from '../../src/action-execution';
import { ApplicationRuntime } from '../../src/application';
import { RBValidationError } from '../../src/model/RBValidationError';
import { hasActivePersistenceWork, persistenceOperation, runAcceptedPersistenceWork } from '../../src/persistence/runtime';
import { RecordHookExecution, type RecordHookExecutionInput } from '../../src/records/RecordHookExecution';

const hook = (name: string, options = {}) => ({ function: name, options });
const type = (phase: string, ...hooks: unknown[]) => ({ hooks: { onUpdate: { [phase]: hooks } } });
const timed = {
  ...hook('work'),
  execution: { timeoutMs: 20, retry: { maxAttempts: 2, idempotent: true, retryOn: ['timeout'] } },
};

function setup(resolveHook: RecordHookExecutionInput['resolveHook'], overrides: Partial<RecordHookExecutionInput> = {}) {
  const input = { log: nothingLogger, resolveHook, ...overrides };
  const owner = new RecordHookExecution(input);
  const operation = createActionExecutionOperation('onUpdate', 'request', 'oid');
  const coordinator = owner.coordinator(operation);
  const pre = () => coordinator.runPre('oid', {}, type('pre', timed), 'onUpdate', {});
  return { owner, input, operation, coordinator, pre };
}

async function pending(work: Promise<unknown>): Promise<void> {
  const marker = Symbol();
  const tick = new Promise<symbol>(resolve => setImmediate(() => resolve(marker)));
  assert.equal(await Promise.race([work, tick]), marker);
}

describe('application-owned record hooks', () => {
  it('isolates providers by owner and caches exact names by declaration across validation and execution', async () => {
    const child = hook('child');
    const parent = hook(' provider ', { hooks: [child], onNotifySuccess: [child] });
    const config = type('pre', parent);
    const names: string[] = [];
    const first = setup(function (this: RecordHookExecutionInput, name) {
      assert.equal(this, first.input);
      names.push(name);
      return () => ({ provider: 'first' });
    });
    const second = setup(() => () => ({ provider: 'second' }));
    for (const { owner } of [first, second, first]) owner.validate(config, ['onUpdate']);
    for (const [instance, provider] of [[first, 'first'], [second, 'second']] as const) {
      const result = await instance.coordinator.runPre('oid', {}, config, 'onUpdate', {});
      assert.deepEqual(result.record, { provider });
    }
    parent.function = 'provider';
    first.owner.validate(config, ['onUpdate']);
    first.owner.validate(type('pre', hook('provider')), ['onUpdate']);
    assert.deepEqual(names, [' provider ', 'child', 'provider', 'provider']);
  });

  it('keeps nested lookup errors private and retries failed declarations without invoking the plan', () => {
    let attempts = 0;
    let calls = 0;
    const { owner } = setup(name => {
      if (name === 'child') {
        if (++attempts === 1) throw Error('private provider');
        if (attempts === 2) return {};
      }
      return () => { calls++; };
    });
    const config = type('pre', hook('parent', { triggerConfiguration: hook('child') }));
    for (let i = 0; i < 2; i++) {
      assert.throws(() => owner.validate(config, ['onUpdate']), (error: unknown) => {
        assert(error instanceof RBValidationError);
        assert.equal(error.displayErrors[0].code, 'invalid-hook-configuration');
        assert.doesNotMatch(JSON.stringify(error.displayErrors), /private/);
        return true;
      });
    }
    owner.validate(config, ['onUpdate']);
    assert.equal(attempts, 3);
    assert.equal(calls, 0);
  });

  it('rejects invalid policies and accessors without reading them', () => {
    const { owner } = setup(() => assert.fail('unexpected resolution'));
    let reads = 0;
    for (const declaration of [
      { get function() { reads++; return 'accessor'; } },
      { ...hook('bad'), execution: { timeoutMs: 0 } },
    ]) assert.throws(() => owner.validate(type('pre', declaration), ['onUpdate']), RBValidationError);
    assert.equal(reads, 0);
  });

  it('normalizes each candidate while preserving options, actor and the frozen pre context', async () => {
    const options = Object.freeze({});
    const user = {};
    const calls: unknown[][] = [];
    const { owner, operation } = setup(() => (...args: unknown[]) => {
      calls.push(args);
      return { oid: 'other' };
    });
    const coordinator = owner.coordinator(operation, record => ({ ...record, oid: 'oid' }));
    const result = await coordinator.runPre('oid', {}, type('pre', hook('a', options), hook('b')), 'onUpdate', user);
    assert.deepEqual(result.record, { oid: 'oid' });
    assert.deepEqual(calls[1][1], result.record);
    assert.equal(calls[0][2], options);
    assert.equal(calls[0][3], user);
    assert.equal(calls[0][4], undefined);
    assert.deepEqual(calls[0][5], { operation: 'update' });
    assert(Object.isFrozen(calls[0][5]));
  });

  it('keeps the committed high-water revision and projects only supported response fields', async () => {
    const first = { revision: 8, nested: { value: true } };
    const { coordinator } = setup(name => () => {
      if (name === 'initial') return first;
      if (name === 'later') return { revision: 2, applied: true };
      return { metadata: { result: true }, private: true };
    });
    const config = type('postSync', hook('initial'), hook('later'), hook('response', { returnType: 'response' }));
    const result = await coordinator.runPostSync('oid', {}, config, 'onUpdate', {}, {});
    first.nested.value = false;
    assert.equal(result.committedRevision, 8);
    assert.deepEqual(result.committedRecord, { revision: 8, nested: { value: true }, applied: true });
    assert.equal(result.record.revision, 2);
    assert.deepEqual(result.response, { metadata: { result: true } });
  });

  it('defers post planning, skips invalid declarations and recovers only revision-aware hooks', async () => {
    const logs: unknown[][] = [];
    const calls: unknown[][] = [];
    const log = { ...nothingLogger, warn(...args: unknown[]) { assert.equal(this, log); logs.push(args); } };
    const { owner, coordinator } = setup(name => {
      if (name === 'missing') throw Error('private detail');
      return (...args: unknown[]) => { calls.push([name, args[4]]); };
    }, { log });
    const config = type('post', hook('missing'), hook('ordinary'), hook('saved', { includeSavedRevision: true }));
    owner.validate(config, ['onUpdate']);
    assert.equal(logs.length, 0);
    coordinator.dispatchPost('oid', {}, config, 'onUpdate', {}, 12, true);
    await owner.drain();
    await coordinator.recoverSavedRevisionPost('oid', {}, config, 'onUpdate', {}, 12);
    assert.deepEqual(calls, [['ordinary', undefined], ['saved', 12]]);
    assert.equal(logs[0][0], 'RecordsService::record_hook_detached_action_skipped');
    assert.doesNotMatch(JSON.stringify(logs), /private detail/);
  });

  it('preserves the original saved-revision failure despite a rejected retention callback', async () => {
    const failure = Error('original');
    const { coordinator, owner } = setup(() => () => Promise.reject(failure), {
      retainFollowup: async () => { throw Error('bookkeeping'); },
    });
    const config = type('post', hook('saved', { includeSavedRevision: true }));
    await assert.rejects(coordinator.recoverSavedRevisionPost('oid', {}, config, 'onUpdate', {}, 9), e => e === failure);
    await owner.close();
  });

  for (const kind of ['promise', 'observable', 'effect']) {
    it(`owns a timed-out ${kind} without external admission or overlapping retries`, async () => {
      const gate = Promise.withResolvers<void>();
      let calls = 0;
      const { owner, pre } = setup(() => () => {
        calls++;
        const work = gate.promise.then(() => ({}));
        if (kind === 'observable') return from(work);
        if (kind === 'effect') return Effect.promise(() => work);
        return work;
      });
      try {
        const action = (await pre()).report.actions[0];
        assert.equal(action.status, 'timed_out');
        assert.equal(action.attempts, 1);
        assert.equal(action.failure?.cancellationCooperative, false);
        await pending(owner.close());
      } finally {
        gate.resolve();
        await owner.drain();
      }
      assert.equal(calls, 1);
    });
  }

  for (const sync of [true, false]) {
    it(`reports ${sync ? 'synchronous' : 'asynchronous'} admission failure without invoking the hook`, async () => {
      const failure = Error('admission');
      let calls = 0;
      const { pre } = setup(() => () => { calls++; }, {
        runAcceptedWork() {
          if (sync) throw failure;
          return Promise.reject(failure);
        },
      });
      const result = await pre();
      assert.equal(result.report.status, 'failed');
      assert.equal(result.terminalCause, failure);
      assert.equal(calls, 0);
    });

    it(`joins detached completion and audit despite ${sync ? 'thrown' : 'rejected'} bookkeeping`, async () => {
      const work = Promise.withResolvers<void>();
      const audit = Promise.withResolvers<void>();
      const completed = Promise.withResolvers<void>();
      const held: Promise<void>[] = [];
      const instance = setup(() => () => work.promise, {
        retainFollowup(promise) {
          assert.equal(this, instance.input);
          held.push(promise);
          if (sync) throw Error('bookkeeping');
          return Promise.reject(Error('bookkeeping'));
        },
      });
      const { owner, operation, coordinator } = instance;
      operation.onDetachedComplete = () => {
        owner.retainFollowup(audit.promise);
        completed.resolve();
      };
      try {
        coordinator.dispatchPost('oid', {}, type('post', hook('save')), 'onUpdate', {});
        const draining = owner.drain();
        await pending(draining);
        work.resolve();
        await completed.promise;
        assert.equal(operation.detachedPending, 0);
        assert.equal(operation.detachedResults?.[0].status, 'succeeded');
        assert(held.length >= 3);
        await pending(draining);
        await pending(Promise.all(held));
        audit.reject(Error('private audit'));
        await draining;
        await Promise.all(held);
      } finally {
        work.resolve();
        audit.resolve();
        await owner.close();
      }
    });
  }

  it('retains detached work beyond its timeout and records completion exactly once', async () => {
    const gate = Promise.withResolvers<void>();
    const completed = Promise.withResolvers<void>();
    const held: Promise<void>[] = [];
    const revisions: unknown[] = [];
    const { owner, coordinator, operation } = setup(() => (...args: unknown[]) => {
      revisions.push(args[4]);
      return gate.promise;
    }, { retainFollowup(work) { held.push(work); return work; } });
    operation.onDetachedComplete = () => completed.resolve();
    const config = type('post', { ...timed, options: { includeSavedRevision: true } });
    try {
      coordinator.dispatchPost('oid', {}, config, 'onUpdate', {}, 19);
      await completed.promise;
      assert.equal(operation.detachedResults?.[0].status, 'timed_out');
      assert.equal(operation.detachedPending, 0);
      await pending(owner.close());
      await pending(Promise.all(held));
    } finally {
      gate.reject(Error('late failure'));
      await owner.drain();
    }
    assert.deepEqual(revisions, [19]);
    assert.equal(operation.detachedResults?.length, 1);
  });

  it('selects admission once per operation and refreshes even when the provider disappears', async () => {
    const trace: string[] = [];
    const { input, owner } = setup(() => () => { trace.push('work'); return {}; });
    let reads = 0;
    Object.defineProperty(input, 'runAcceptedWork', {
      get() {
        assert.equal(this, input);
        const selected = ++reads;
        if (selected === 2) return undefined;
        return function<T>(this: RecordHookExecutionInput, work: () => Promise<T>) {
          assert.equal(this, input);
          trace.push('provider ' + selected);
          return work();
        };
      },
    });
    const config = type('postSync', hook('save'));
    for (let n = 1; n <= 3; n++) {
      const coordinator = owner.coordinator(createActionExecutionOperation('onUpdate'));
      assert.equal(reads, n - 1);
      const result = await coordinator.runPostSync('oid', {}, config, 'onUpdate', {}, {});
      assert.equal(result.report.actions[0].status, 'succeeded');
      assert.equal(reads, n);
    }
    assert.deepEqual(trace, ['provider 1', 'work', 'work', 'provider 3', 'work']);
  });

  it('preserves the first admission rejection without consulting a replacement or running recovery', async () => {
    const failure = Error('declined');
    let reads = 0;
    let calls = 0;
    const { input, coordinator } = setup(() => () => { calls++; });
    Object.defineProperty(input, 'runAcceptedWork', {
      get() {
        if (++reads === 1) return () => Promise.reject(failure);
        return (work: () => Promise<unknown>) => work();
      },
    });
    const config = type('post', hook('save', { includeSavedRevision: true }));
    await assert.rejects(coordinator.recoverSavedRevisionPost('oid', {}, config, 'onUpdate', {}, 7), e => e === failure);
    assert.equal(reads, 1);
    assert.equal(calls, 0);
  });

  it('keeps detached admission with the draining owner until the next dispatch selects another', async () => {
    const owners = [{ config: {}, log: console }, { config: {}, log: console }];
    const apps = owners.map(app => new ApplicationRuntime(app, []));
    const scopes: boolean[][] = [];
    const { input, owner } = setup(() => () => {
      scopes.push(owners.map(app => hasActivePersistenceWork(app)));
    });
    let reads = 0;
    Object.defineProperty(input, 'runAcceptedWork', {
      get() {
        const app = owners[reads++ % owners.length];
        return (work: () => Promise<unknown>) => runAcceptedPersistenceWork(app, work);
      },
    });
    try {
      for (const app of apps) {
        await app.initialize();
        await app.activate();
      }
      apps[0].quiesce();
      for (const status of ['failed', 'succeeded']) {
        const operation = createActionExecutionOperation('onUpdate');
        owner.coordinator(operation).dispatchPost('oid', {}, type('post', hook('work')), 'onUpdate', {});
        await owner.drain();
        assert.equal(operation.detachedResults?.[0].status, status);
      }
      assert.equal(reads, 2);
      assert.deepEqual(scopes, [[false, true]]);
    } finally {
      await owner.close();
      for (const app of apps) await app.stop();
    }
  });

  it('registers before admission can start shutdown and leaves other owners independent', async () => {
    const gate = Promise.withResolvers<void>();
    let draining: Promise<void> | undefined;
    let calls = 0;
    const instance = setup(() => () => { calls++; return {}; }, {
      async runAcceptedWork(work) {
        assert.equal(this, instance.input);
        draining = instance.owner.drain();
        await gate.promise;
        return work();
      },
    });
    try {
      assert.equal((await instance.pre()).report.actions[0].status, 'timed_out');
      assert(draining);
      await pending(draining);
      await setup(() => undefined).owner.close();
      assert.equal(calls, 0);
    } finally {
      gate.resolve();
      await instance.owner.close();
    }
    assert.equal(calls, 1);
  });

  it('keeps admitted persistence alive through a stop deadline and denies unrelated work', async () => {
    const appOwner = { config: {}, log: console };
    const gate = Promise.withResolvers<void>();
    const events: string[] = [];
    const { owner, pre } = setup(() => async () => {
      await gate.promise;
      return persistenceOperation(appOwner, async () => {
        events.push('write');
        return {};
      });
    }, { runAcceptedWork: work => runAcceptedPersistenceWork(appOwner, work) });
    const app = new ApplicationRuntime(appOwner, [{
      name: 'records',
      create: () => ({
        initialize: async () => {},
        drain: () => owner.drain(),
        close: async () => { await owner.close(); events.push('close'); },
      }),
    }]);
    await app.initialize();
    await app.activate();
    try {
      assert.equal((await pre()).report.actions[0].status, 'timed_out');
      await assert.rejects(app.stop({ deadlineMs: 15 }), /deadline/);
      assert.equal(app.status().cleanupPending, true);
      await assert.rejects(persistenceOperation(appOwner, async () => {}), /draining/);
      assert.deepEqual(events, []);
    } finally {
      gate.resolve();
      await app.stop();
    }
    assert.deepEqual(events, ['write', 'close']);
  });
});
