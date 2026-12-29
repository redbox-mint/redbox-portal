import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import * as builtLifetime from '../../../dist/middleware/requestLifetime';
import {
  bindAcceptedPersistenceContext,
  cleanupPersistence,
  initializeOwnedPersistence,
  persistenceOperation,
  persistenceStatus,
  quiescePersistence,
  registerPersistenceResource,
  runAcceptedPersistenceWork,
} from '../../../dist/persistence/runtime';

// Load the same package through ts-node without adding src to the test compilation.
const sourceLifetime: typeof builtLifetime = require('../../../src/middleware/requestLifetime.ts');
const { beginHttpRequest, bindHttpRequestView, hasActiveHttpRequest, runHttpRequestWork, trackHttpRequestWork } =
  builtLifetime;
const owner = () => Object.freeze({ config: {}, log: { warn() {} } });

describe('F1 ownership across the native host port', () => {
  it('joins an outstanding legacy drain on retry after a peer fails fast', async () => {
    const app = owner();
    initializeOwnedPersistence(app);
    const gate = Promise.withResolvers<void>();
    const retried = Promise.withResolvers<void>();
    let calls = 0;
    let attempts = 0;
    const closed: string[] = [];
    registerPersistenceResource(app, 'slow', {
      drain: () => {
        calls++;
        return gate.promise;
      },
      close: async () => { closed.push('slow'); },
    });
    registerPersistenceResource(app, 'peer', {
      drain: async () => {
        if (++attempts === 1) throw new Error('first drain failed');
        retried.resolve();
      },
      close: async () => { closed.push('peer'); },
    });
    await assert.rejects(cleanupPersistence(app), /resource drain failed/);
    assert.equal(persistenceStatus(app).cleanupPending, true);
    const retry = cleanupPersistence(app);
    await retried.promise;
    assert.deepEqual(closed, []);
    gate.resolve();
    await retry;
    assert.equal(calls, 1);
    assert.deepEqual(closed, ['slow', 'peer']);
    assert.equal(persistenceStatus(app).cleanupPending, false);
  });

  it('restores only a live accepted scope and cannot renew it after settlement', async () => {
    const app = owner();
    initializeOwnedPersistence(app);
    const local = new AsyncLocalStorage<string>();
    const gate = Promise.withResolvers<void>();
    let enter!: ReturnType<typeof bindAcceptedPersistenceContext>;
    const accepted = runAcceptedPersistenceWork(app, () => {
      enter = bindAcceptedPersistenceContext(app);
      return gate.promise;
    });
    quiescePersistence(app);
    const read = () => persistenceOperation(app, async () => local.getStore());
    await assert.rejects(read(), /draining/);
    assert.equal(await local.run('plugin', () => enter(read)), 'plugin');
    gate.resolve();
    await accepted;
    await assert.rejects(enter(read), /draining/);
    assert.throws(() => bindAcceptedPersistenceContext(app), /active accepted persistence scope/);
    await cleanupPersistence(app);
  });

  it('retains detached work through the exact sealed request view after transport completion', async () => {
    const socket = new Socket();
    try {
      const response = new ServerResponse(new IncomingMessage(socket));
      const request = {};
      const view = new Proxy(Object.create(null), {
        getOwnPropertyDescriptor: () => undefined,
        defineProperty: () => false,
      });
      const gate = Promise.withResolvers<void>();
      const released = Promise.withResolvers<void>();
      let releases = 0;
      beginHttpRequest(request, response, () => {
        releases++;
        released.resolve();
      }, {});
      bindHttpRequestView(request, view);
      assert.throws(() => bindHttpRequestView(request, view), /already has a lifetime/);
      assert.deepEqual(Reflect.ownKeys(view), []);
      const unrelated = Promise.withResolvers<void>();
      trackHttpRequestWork(Object.create(view), unrelated.promise);
      runHttpRequestWork(request, () => {
        response.emit('finish');
        trackHttpRequestWork(view, gate.promise);
      });
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.equal(releases, 0);
      gate.resolve();
      await released.promise;
      assert.equal(releases, 1);
      assert.throws(() => bindHttpRequestView(request, {}), /live request/);
      unrelated.resolve();
    } finally {
      socket.destroy();
    }
  });

  for (const [direction, host, controller] of [
    ['dist to source', builtLifetime, sourceLifetime],
    ['source to dist', sourceLifetime, builtLifetime],
  ] as const) {
    it(`retains sealed-view work across independently loaded modules (${direction})`, async () => {
      assert.notStrictEqual(host, controller);
      assert.notEqual(host.beginHttpRequest, controller.beginHttpRequest);
      assert.notEqual(host.trackHttpRequestWork, controller.trackHttpRequestWork);
      const socket = new Socket();
      const held = Promise.withResolvers<void>();
      const unrelated = Promise.withResolvers<void>();
      try {
        const response = new ServerResponse(new IncomingMessage(socket));
        const native = {};
        const app = {};
        const view = Object.freeze(Object.create(null));
        const releases: string[] = [];
        host.beginHttpRequest(native, response, () => { releases.push('host'); }, app);
        host.bindHttpRequestView(native, view);
        assert.deepEqual(Reflect.ownKeys(view), []);
        assert.equal(Reflect.get(view, Symbol.for('@researchdatabox/redbox-core/http-request-lifetime/v1')), undefined);
        assert.throws(() => controller.bindHttpRequestView(native, view), /already has a lifetime/);
        const listeners = response.listenerCount('finish');
        controller.beginHttpRequest(view, response, () => { releases.push('controller'); }, app);
        assert.equal(response.listenerCount('finish'), listeners);
        controller.trackHttpRequestWork(Object.create(view), unrelated.promise);
        host.runHttpRequestWork(native, () => {
          response.emit('finish');
          controller.trackHttpRequestWork(view, held.promise);
        });
        await new Promise<void>(resolve => setImmediate(resolve));
        assert.deepEqual(releases, []);
        held.resolve();
        await new Promise<void>(resolve => setImmediate(resolve));
        assert.deepEqual(releases, ['host', 'controller']);
        assert.equal(controller.runHttpRequestHandler(view, () => 'unexpected dispatch'), undefined);
      } finally {
        held.resolve();
        unrelated.resolve();
        socket.destroy();
      }
    });
  }

  it('isolates inherited lifetimes and releases late or reentrant observers once after native work', async () => {
    const socket = new Socket();
    try {
      const response = new ServerResponse(new IncomingMessage(socket));
      const parent = {};
      const app = Object.create(parent);
      const request = {};
      const child = Object.create(request);
      const gate = Promise.withResolvers<void>();
      const calls: string[] = [];
      const complete = () => {
        calls.push('child');
        beginHttpRequest(child, response, complete, app);
        throw new Error('observer failure');
      };
      beginHttpRequest(request, response, () => { calls.push('parent'); }, parent);
      runHttpRequestWork(request, () => assert.equal(hasActiveHttpRequest(parent), true));
      beginHttpRequest(child, response, complete, app);
      beginHttpRequest(child, response, () => { calls.push('peer'); }, app);
      const work = runHttpRequestWork(child, () => {
        assert.equal(hasActiveHttpRequest(app), true);
        assert.equal(hasActiveHttpRequest(parent), false);
        return gate.promise;
      });
      response.emit('close');
      await Promise.resolve();
      assert.deepEqual(calls, ['parent']);
      gate.resolve();
      await work;
      await Promise.resolve();
      beginHttpRequest(child, response, complete, app);
      assert.deepEqual(calls, ['parent', 'child', 'peer']);
    } finally {
      socket.destroy();
    }
  });
});
