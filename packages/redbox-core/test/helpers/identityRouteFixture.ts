import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import express, { type Router } from 'express';
import session from 'express-session';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { createHttpCsrf, csrfTokenRoute, mountCsrfTokenRoute } from '../../src/http/express/csrf';
import { createHttpPolicies, pilotPolicyChain } from '../../src/http/express/policies';
import type { IdentityLinksHttpInput } from '../../src/http/express/identityLinks';
import { httpPolicyFixture } from './httpPolicyFixture';

type Ports = Omit<IdentityLinksHttpInput, 'users'> & { hiddenRoles: readonly string[] };

export async function identityRouteFixture(mount: (router: Router, ports: Ports) => void) {
  const f = httpPolicyFixture();
  f.authenticate.resolves({ ...f.actor, roles: [{ ...f.actor.roles[0], name: 'Admin' }] });
  const app = express();
  app.set('trust proxy', 'loopback');
  app.use(express.json());
  app.use(session({
    secret: randomBytes(32).toString('hex'),
    saveUninitialized: false,
    resave: false,
    cookie: { secure: true, httpOnly: true, sameSite: 'lax' }
  }));
  const csrf = createHttpCsrf({ origins: ['https://portal.invalid'] });
  mountCsrfTokenRoute(app, csrf);
  mount(app, {
    csrf, policies: createHttpPolicies(f.input), policyConfiguration: { '*': [...pilotPolicyChain] },
    hiddenUsers: [], hiddenRoles: [], log: nothingLogger
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  return {
    getBrand: f.getBrand, actor: f.actor, authenticate: f.authenticate, brand: f.brand,
    async request(path: string, options: { method?: string; headers?: Record<string, string>; body?: unknown } = {}) {
      const headers: Record<string, string> = { ...options.headers, 'X-Forwarded-Proto': 'https', Accept: 'application/json' };
      if (options.method && options.method !== 'GET') {
        const issued = await fetch(origin + csrfTokenRoute.path, { headers });
        assert.equal(issued.status, 200);
        const value = issued.headers.get('set-cookie');
        assert(value && /; Secure(?:;|$)/i.test(value));
        headers.Cookie = value.split(';')[0];
        headers['X-CSRF-Token'] = (await issued.json() as { _csrf: string })._csrf;
        headers['Content-Type'] = 'application/json';
      }
      const response = await fetch(origin + path, {
        headers, method: options.method, body: JSON.stringify(options.body), redirect: 'manual'
      });
      const text = await response.text();
      return { headers: response.headers, status: response.status, body: text && JSON.parse(text) };
    },
    close: () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  };
}
