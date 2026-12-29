import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { Server } from 'node:http';
import { setImmediate as turn } from 'node:timers/promises';
import { Router, type Request, type Response, type RequestHandler } from 'express';
import {
  composeExtensionApplication,
  resolveExtensions,
  type ExtensionBindings,
  type ExtensionRoute,
} from '../../src/extensions';
import { beginHttpRequest } from '../../src/middleware/requestLifetime';

const server = {} as Server;
function routes(reverse = false) {
  const declarations: ExtensionRoute[] = [
    { name: 'read', method: 'get', path: '/item', handler: 'read', access: 'public' },
    { name: 'inspect', method: 'head', path: '/item', handler: 'inspect', access: ['approved'] },
  ];
  return resolveExtensions([
    {
      name: 'hook',
      root: '.',
      declaration: {
        apiVersion: 1,
        handlers: ['before', 'after', 'read', 'inspect'].map(name => ({
          name,
          create: () => assert.fail('use bound handlers'),
        })),
        middleware: [
          { name: 'before', handler: 'before', stage: 'beforeRoutes' },
          { name: 'after', handler: 'after', stage: 'afterRoutes' },
        ],
        routes: reverse ? declarations.reverse() : declarations,
      },
    },
  ]);
}

function bindings(handler: (name: string) => RequestHandler): ExtensionBindings {
  return {
    module: () => assert.fail(),
    handler: item => () => handler(item.declaration.name),
    policies: names => {
      assert.deepEqual(names, ['approved']);
      return handler('policy');
    },
  };
}

function dispatch(router: Router, method: string) {
  const request = { method, url: '/item', headers: {} } as Request;
  const response = Object.assign(new EventEmitter(), { end() {} }) as Response;
  let released = 0;
  const results: unknown[] = [];
  beginHttpRequest(request, response, () => released++);
  const done = Promise.withResolvers<void>();
  response.once('finish', () => done.resolve());
  router(request, response, error => {
    results.push(error);
    done.resolve();
  });
  return { response, results, done: done.promise, released: () => released };
}

describe('extension router preparation', () => {
  for (const reverse of [false, true]) {
    it('keeps HEAD protected with ' + (reverse ? 'HEAD' : 'GET') + ' declared first', async () => {
      const events: string[] = [];
      const denied = Error('denied');
      let allowed = false;
      const c = composeExtensionApplication(
        { config: {}, log: console },
        routes(reverse),
        bindings(name => (_req, res, next) => {
          events.push(name);
          if (name === 'policy' && !allowed) throw denied;
          if (name === 'inspect') {
            res.emit('finish');
            return;
          }
          next();
        })
      );
      const router = Router();
      try {
        await c.application.initialize();
        await c.prepare(router, server);
        for (const [method, expected] of [
          ['HEAD', ['before', 'policy']],
          ['HEAD', ['before', 'policy', 'inspect']],
          ['GET', ['before', 'read', 'after']],
        ] as const) {
          const request = dispatch(router, method);
          await request.done;
          request.response.emit('close');
          await turn();
          assert.deepEqual(request.results, allowed && method === 'HEAD' ? [] : [allowed ? undefined : denied]);
          assert.deepEqual(events.splice(0), expected);
          assert.equal(request.released(), 1);
          allowed = true;
        }
      } finally {
        await c.application.stop();
      }
    });
  }
  for (const stage of ['before', 'policy', 'inspect', 'after']) {
    it('retains ' + stage + ' work after disconnect and forwards rejection once', async () => {
      const gate = Promise.withResolvers<void>();
      const entered = Promise.withResolvers<void>();
      const failure = Error(stage);
      const c = composeExtensionApplication(
        { config: {}, log: console },
        routes(),
        bindings(name => async (_req, _res, next) => {
          if (name !== stage) return next();
          entered.resolve();
          await gate.promise;
        })
      );
      try {
        const router = Router();
        await c.application.initialize();
        await c.prepare(router, server);
        const request = dispatch(router, 'HEAD');
        await entered.promise;
        request.response.emit('close');
        await turn();
        assert.equal(request.released(), 0);
        gate.reject(failure);
        await request.done;
        await turn();
        assert.equal(request.released(), 1);
        assert.deepEqual(request.results, [failure]);
      } finally {
        await c.application.stop();
      }
    });
  }
  for (const [stage, reason] of [
    ['policy', undefined],
    ['policy', null],
    ['before', false],
    ['inspect', 0],
    ['after', ''],
    ['policy', new Error('denied')],
  ] as const) {
    it(
      'dispatches only an error when ' +
        stage +
        ' rejects with ' +
        (reason instanceof Error ? 'an Error' : JSON.stringify(reason)),
      async () => {
        const gate = Promise.withResolvers<void>();
        const entered = Promise.withResolvers<void>();
        const calls: string[] = [];
        const c = composeExtensionApplication(
          { config: {}, log: console },
          routes(),
          bindings(name => (_req, _res, next) => {
            calls.push(name);
            if (name !== stage) return next();
            entered.resolve();
            return gate.promise;
          })
        );
        try {
          const router = Router();
          await c.application.initialize();
          await c.prepare(router, server);
          router.use((_req, _res, next) => {
            calls.push('success');
            next();
          });
          const request = dispatch(router, 'HEAD');
          await entered.promise;
          const beforeRejection = [...calls];
          request.response.emit('close');
          await turn();
          assert.equal(request.released(), 0);
          gate.reject(reason);
          await request.done;
          await turn();
          assert.deepEqual(calls, beforeRejection);
          assert.equal(request.results.length, 1);
          const [error] = request.results;
          assert(error instanceof Error);
          if (reason instanceof Error) assert.equal(error, reason);
          else assert.equal(error.message, 'Rejected promise');
          assert.equal(request.released(), 1);
        } finally {
          await c.application.stop();
        }
      }
    );
  }
  for (const key of ['handler', 'policies'] as const) {
    it('rejects missing ' + key + ' before acquisition and invalid results before mounting', async () => {
      const valid = bindings(() => () => assert.fail());
      const owner = { config: {}, log: console };
      assert.throws(() => composeExtensionApplication(owner, routes(), { ...valid, [key]: undefined }), /bind/);
      if (key === 'handler')
        assert.throws(
          () => composeExtensionApplication(owner, routes(), { ...valid, handler: () => undefined as never }),
          /function/
        );
      const invalid =
        key === 'handler' ? { handler: () => () => undefined as never } : { policies: () => undefined as never };
      const c = composeExtensionApplication(owner, routes(), { ...valid, ...invalid });
      const router = Router();
      try {
        await c.application.initialize();
        const attempt = c.prepare(router, server);
        await assert.rejects(attempt, /function/);
        assert.equal(router.stack.length, 0);
        await assert.rejects(c.application.activate());
      } finally {
        await c.application.stop();
      }
    });
  }
});
