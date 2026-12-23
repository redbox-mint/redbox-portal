import { createHttpAuthentication } from '../../src/http/express/authentication';
import { createHttpCsrf, csrfTokenRoute, mountCsrfTokenRoute } from '../../src/http/express/csrf';
import assert from 'node:assert/strict';
import session from 'express-session';
import { gzipSync } from 'node:zlib';
import { EventEmitter } from 'node:events';
import type { Request, Response, RequestHandler } from 'express';
import sinon from 'sinon';
import { of, EMPTY, throwError, concat, from } from 'rxjs';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { ApplicationRuntime } from '../../src/application';
import {
  ExpressHost,
  HttpIdentity,
  prepareHttpMiddleware,
  httpErrorHandler,
  httpAction,
  singleHttpResult,
} from '../../src/http/express';
import { currentRequestChronicle } from '../../src/utilities/RequestChronicleContext';
import { bindHttpPolicies } from '../../src/http/express/policies';
import { beginHttpRequest, hasActiveHttpRequest, runHttpRequestContext } from '../../src/middleware/requestLifetime';

describe('HTTP policy forwarding settlement', () => {
  for (const outcome of ['sync throw', 'async rejection', 'sync completion', 'returned promise'] as const) {
    it(`preserves error delivery and request ownership for ${outcome}`, async () => {
      const events: string[] = [];
      const errors: unknown[] = [];
      const owner = {};
      const request = {} as Request;
      const response = Object.assign(new EventEmitter(), {
        end(this: EventEmitter) {
          this.emit('finish');
          return this;
        },
      }) as unknown as Response;
      const error = new Error(outcome);
      beginHttpRequest(request, response, () => events.push('complete'), owner);
      const policy: RequestHandler = (_req, res) => {
        events.push('handler');
        res.end();
        queueMicrotask(() =>
          queueMicrotask(() =>
            queueMicrotask(() => {
              events.push('owned:' + hasActiveHttpRequest(owner));
            })
          )
        );
        if (outcome === 'sync throw') throw error;
        if (outcome === 'async rejection') return Promise.reject(error);
        if (outcome === 'returned promise') return Promise.resolve(res);
        return res;
      };
      const [bound] = bindHttpPolicies(['probe'], { probe: policy });
      runHttpRequestContext(request, () => {
        bound!(request, response, value => {
          errors.push(value);
          events.push('next');
        });
        events.push('invoked');
        queueMicrotask(() => queueMicrotask(() => events.push('checkpoint')));
      });
      await new Promise<void>(resolve => setImmediate(resolve));
      const failed = outcome === 'sync throw' || outcome === 'async rejection';
      assert.deepEqual(errors, failed ? [error] : []);
      assert.deepEqual(events, [
        'invoked',
        'handler',
        'checkpoint',
        'owned:true',
        ...(failed ? ['next'] : []),
        'complete',
      ]);
    });
  }
});

describe('per-application HTTP middleware and completion', function () {
  this.timeout(10_000);
  const hosts: ExpressHost[] = [];
  afterEach(async () => {
    for (const host of hosts.splice(0)) await host.stop();
    sinon.restore();
  });

  async function fixture(options: { trustProxy?: boolean; secureCookie?: boolean } = {}) {
    const owner = { config: {}, log: { warn() {} } };
    const application = new ApplicationRuntime(owner);
    const identity = new HttpIdentity({
      one: sinon.stub().resolves(null),
      verifyPassword: sinon.stub().resolves(false),
      findByApiTokenHash: sinon.stub().resolves(null),
    });
    sinon
      .stub(identity, 'local')
      .callsFake(async (username, password) => (password === 'valid' ? { id: username, username, roles: [] } : false));
    const store = new session.MemoryStore();
    const get = sinon.spy(store, 'get');
    const set = sinon.spy(store, 'set');
    const info = sinon.spy();
    const log = { ...nothingLogger, info, warn: info, error: info };
    const host = new ExpressHost(application, {
      owner,
      hostname: '127.0.0.1',
      port: 0,
      trustProxy: options.trustProxy,
      prepare: async router => {
        const auth = await prepareHttpMiddleware(router, {
          owner,
          identity,
          session: {
            name: 'redbox.v6.sid',
            secret: 'synthetic-secret-at-least-32-chars-long',
            cookie: { secure: options.secureCookie ?? false },
            store,
          },
          log,
          logSettings: { successSampleRate: 1, successSampleExcludePattern: '' },
        });
        router.post('/login', auth.local, (_req, res) => res.json({ success: true }));
        const csrf = createHttpCsrf({ origins: ['https://portal.invalid'] });
        mountCsrfTokenRoute(router, csrf);
        router.post('/protected-session', csrf.protect, auth.local, (_req, res) => res.sendStatus(200));

        router.get(
          '/actor',
          httpAction(async (req, res) => {
            res.json(await auth.authenticate(req));
          })
        );
        router.post(
          '/parse',
          httpAction(async (req, res) => {
            const chronicle = currentRequestChronicle();
            assert(chronicle);
            await Promise.resolve();
            assert.equal(currentRequestChronicle(), chronicle);
            const body = await singleHttpResult(from(Promise.resolve(req.body)));
            assert.equal(currentRequestChronicle(), chronicle);
            res.json(body);
          })
        );
        router.get(
          '/failure',
          httpAction(async () => {
            await singleHttpResult(throwError(() => Error('secret-test-error')));
          })
        );
        router.get(
          '/after-headers',
          httpAction(async (_req, res) => {
            res.write('partial');
            throw Error('secret-after-headers');
          })
        );
        router.use(httpErrorHandler(log));
      },
    });
    hosts.push(host);
    await host.initialize();
    await host.activate();
    return { host, get, set, info, url: 'http://127.0.0.1:' + host.address()!.port };
  }
  it('loads/parses/logs once and keeps Passport, cookies and request contexts isolated between applications', async () => {
    const a = await fixture(),
      b = await fixture();
    const login = await fetch(a.url + '/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'alice', password: 'valid' }),
    });
    assert.equal(login.status, 200);
    await login.json();
    const cookie = login.headers.get('set-cookie')!.split(';')[0];
    // Passport saves the rotated authenticated session, then express-session
    // persists the response's session. Store reads still occur once per request.
    assert.equal(a.set.callCount, 2);
    a.info.resetHistory();
    a.get.resetHistory();
    const response = await fetch(a.url + '/parse', {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'once' }),
    });
    assert.deepEqual(await response.json(), { name: 'once' });
    assert.equal(a.get.callCount, 1);
    assert.equal(a.info.callCount, 1);
    assert.equal(await (await fetch(b.url + '/actor', { headers: { Cookie: cookie } })).json(), false);
    assert.equal(b.get.callCount, 1);
    assert.equal(b.set.callCount, 0);
  });

  it('maps malformed parser and async failures once and closes errors after headers', async () => {
    const f = await fixture();
    const malformed = await fetch(f.url + '/parse', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"secret-test"',
    });
    assert.equal(malformed.status, 400);
    assert(!JSON.stringify(await malformed.json()).includes('secret-test'));
    const failure = await fetch(f.url + '/failure');
    assert.equal(failure.status, 500);
    assert(!JSON.stringify(await failure.json()).includes('secret-test'));
    await assert.rejects(fetch(f.url + '/after-headers').then(response => response.text()));
  });

  it('returns client errors for unsupported and malformed encoded parser bodies without leaking payloads', async () => {
    const f = await fixture();
    for (const contentType of ['application/json', 'application/x-www-form-urlencoded']) {
      const cases: Array<{ headers: Record<string, string>; body: RequestInit['body']; status: number }> = [
        { headers: { 'Content-Type': contentType + '; charset=not-a-charset' }, body: 'secret-test-body', status: 415 },
        {
          headers: { 'Content-Type': contentType, 'Content-Encoding': 'unknown' },
          body: 'secret-test-body',
          status: 415,
        },
        { headers: { 'Content-Type': contentType, 'Content-Encoding': 'gzip' }, body: 'secret-test-body', status: 400 },
        {
          headers: { 'Content-Type': contentType, 'Content-Encoding': 'gzip' },
          body: new Uint8Array(gzipSync('secret-test'.repeat(110000))),
          status: 413,
        },
      ];
      for (const test of cases) {
        const response = await fetch(f.url + '/parse', { method: 'POST', ...test });
        assert.equal(response.status, test.status, JSON.stringify(test.headers));
        assert(!JSON.stringify(await response.json()).includes('secret-test'));
      }
    }
    const deep = await fetch(f.url + '/parse', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'field' + '[nested]'.repeat(34) + '=secret-test-body',
    });
    assert.equal(deep.status, 400);
    assert(!JSON.stringify(await deep.json()).includes('secret-test'));
    assert.equal(
      (
        await fetch(f.url + '/parse', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        })
      ).status,
      200
    );
  });

  it('requires a completed single Observable result instead of taking the first emission', async () => {
    assert.equal(await singleHttpResult(of('one')), 'one');
    await assert.rejects(singleHttpResult(EMPTY));
    await assert.rejects(singleHttpResult(of('first', 'second')));
    await assert.rejects(
      singleHttpResult(
        concat(
          of('first'),
          throwError(() => Error('late'))
        )
      ),
      /late/
    );
  });

  it('accepts forwarded HTTPS for secure cookies only with explicit proxy trust', async () => {
    for (const trustProxy of [false, true]) {
      const f = await fixture({ trustProxy, secureCookie: true });
      const login = await fetch(f.url + '/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-Proto': 'https' },
        body: JSON.stringify({ username: 'alice', password: 'valid' }),
      });
      assert.equal(login.status, 200);
      await login.json();
      const cookie = login.headers.get('set-cookie');
      if (trustProxy) assert.match(cookie!, /; HttpOnly; Secure; SameSite=Lax/);
      else assert.equal(cookie, null);
    }
  });

  it('binds CSRF to the secure session across local authentication and rejects foreign origins', async () => {
    const f = await fixture({ trustProxy: true, secureCookie: true });
    const transport = { 'X-Forwarded-Proto': 'https' };
    const issue = async (cookie = '') => {
      const response = await fetch(f.url + csrfTokenRoute.path, { headers: { ...transport, Cookie: cookie } });
      assert.equal(response.status, 200);
      assert.match(response.headers.get('cache-control') ?? '', /no-store/);
      const value = response.headers.get('set-cookie');
      if (!cookie) assert.match(value ?? '', /HttpOnly; Secure; SameSite=Lax/i);
      const body = await response.json() as { _csrf: string };
      assert.match(body._csrf, /^[a-f0-9]{64}$/i);
      return { token: body._csrf, cookie: value?.split(';')[0] ?? cookie };
    };
    const post = (cookie: string, token: string, origin = 'https://portal.invalid') =>
      fetch(f.url + '/protected-session', {
        method: 'POST',
        headers: { ...transport, Cookie: cookie, Origin: origin, 'Content-Type': 'application/json', 'X-CSRF-Token': token },
        body: JSON.stringify({ username: 'alice', password: 'valid' })
      });
    const first = await issue();
    const second = await issue();
    assert.notEqual(first.token, second.token);
    for (const token of ['', 'invalid', second.token]) {
      assert.equal((await post(first.cookie, token)).status, 403);
    }
    assert.equal((await post(first.cookie, first.token, 'https://foreign.invalid')).status, 403);
    const endpoint = f.url + '/protected-session';
    const credentials = { username: 'alice', password: 'valid' };
    const send = (headers: Record<string, string>, body: BodyInit, url = endpoint) =>
      fetch(url, { method: 'POST', headers: { ...transport, ...headers }, body });
    const json = { 'Content-Type': 'application/json' };
    const valid = { ...json, Cookie: first.cookie, 'X-CSRF-Token': first.token };
    const payload = JSON.stringify(credentials);
    assert.equal((await send({ ...json, Cookie: first.cookie }, payload)).status, 403);
    assert.equal((await send({ ...json, 'X-CSRF-Token': first.token }, payload)).status, 403);
    const denied: Record<string, string>[] = [
      { Origin: 'https://foreign.invalid' },
      { Origin: 'null' },
      { 'Sec-Fetch-Site': 'same-site' },
      { 'Sec-Fetch-Site': 'cross-site' },
      { Origin: 'https://foreign.invalid', 'X-Forwarded-Host': 'foreign.invalid', 'X-Forwarded-Proto': 'https' }
    ];
    for (const headers of denied) {
      const response = await fetch(f.url + csrfTokenRoute.path, { headers: { ...transport, ...headers } });
      assert.equal(response.status, 403);
      assert.equal((await send({ ...valid, ...headers }, payload)).status, 403);
    }
    const session = { ...json, Cookie: first.cookie };
    assert.equal((await send(session, payload, endpoint + '?_csrf=' + first.token)).status, 403);
    assert.equal((await send(session, JSON.stringify({ ...credentials, _csrf: [first.token] }))).status, 403);
    const conflicting = { ...session, 'X-CSRF-Token': 'invalid' };
    assert.equal((await send(conflicting, JSON.stringify({ ...credentials, _csrf: first.token }))).status, 403);
    const form = new URLSearchParams({ ...credentials, _csrf: second.token });
    assert.equal((await send({ Cookie: second.cookie, 'Sec-Fetch-Site': 'same-origin' }, form)).status, 200);
    assert.equal((await issue(first.cookie)).token, first.token);
    const accepted = await post(first.cookie, first.token);
    assert.equal(accepted.status, 200);
    const rotated = accepted.headers.get('set-cookie');
    assert.match(rotated ?? '', /HttpOnly; Secure; SameSite=Lax/i);
    const cookie = rotated!.split(';')[0];
    assert.notEqual(cookie, first.cookie);
    const after = await issue(cookie);
    assert.notEqual(after.token, first.token);
    assert.equal((await post(cookie, first.token)).status, 403);
    assert.equal((await post(cookie, after.token)).status, 200);
  });
});

describe('Express rejection forwarding', () => {
  for (const label of ['undefined', 'null', 'false', 'zero', 'blank', 'Error'] as const) {
    it(`handles ${label} once across actions, policies and local middleware`, async () => {
      const reason = { undefined, null: null, false: false, zero: 0, blank: '', Error: new Error('probe') }[label];
      const identity = new HttpIdentity({
        one: async () => null,
        verifyPassword: async () => false,
        findByApiTokenHash: async () => null,
      });
      const auth = createHttpAuthentication(identity);
      const fail = (_req: Request, res: Response): never => {
        res.end();
        throw reason;
      };
      const factory = sinon.stub(auth.passport, 'authenticate').returns(fail);
      try {
        const [policy] = bindHttpPolicies(['probe'], { probe: fail });
        for (const handler of [httpAction(fail), policy, auth.local]) {
          const owner = {};
          const request = {} as Request;
          const response = Object.assign(new EventEmitter(), {
            end(this: EventEmitter) {
              this.emit('finish');
              return this;
            },
          }) as unknown as Response;
          const events: string[] = [];
          const errors: unknown[] = [];
          beginHttpRequest(request, response, () => events.push('release'), owner);
          runHttpRequestContext(request, () => {
            handler(request, response, error => {
              events.push(hasActiveHttpRequest(owner) ? 'active' : 'released');
              errors.push(error);
            });
          });
          await new Promise<void>(resolve => setImmediate(resolve));
          assert.equal(response.listenerCount('finish'), 0);
          assert.deepEqual(events, ['active', 'release']);
          assert.equal(errors.length, 1);
          const [error] = errors;
          assert.ok(error instanceof Error);
          if (reason instanceof Error) assert.strictEqual(error, reason);
          else assert.equal(error.message, 'Rejected promise');
        }
        sinon.assert.calledOnce(factory);
      } finally {
        factory.restore();
      }
    });
  }
});
