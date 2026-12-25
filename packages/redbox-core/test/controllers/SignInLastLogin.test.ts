import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import { mountAuthenticationRoutes } from '../../src/http/express/login';
import { httpRouteFixture } from '../helpers/httpRouteFixture';

describe('Interactive sign-in completion boundary', () => {
  for (const [path, strategy] of [
    ['/user/login_local', 'local'],
    ['/user/login_aaf', 'aaf-jwt'],
    ['/user/login_oidc', 'oidc'],
    ['/user/login_oidc?id=campus', 'oidc-campus'],
  ]) {
    for (const outcome of ['success', 'rejected', 'session-error', 'save-error', 'audit-error', 'timestamp-error']) {
      it(`${strategy}: publishes login only after authentication and session save (${outcome})`, async () => {
        const actor = { id: 'signed-in-user', username: 'user', type: strategy, roles: [{ brandId: 'b' }] };
        const result = { id: actor.id };
        const audit = sinon.stub().resolves();
        const recordSuccessfulLogin = sinon.stub().resolves();
        if (outcome === 'audit-error') audit.rejects(new Error('private audit failure'));
        if (outcome === 'timestamp-error') recordSuccessfulLogin.rejects(new Error('private timestamp failure'));
        const failure = sinon.stub().resolves();
        const authenticate = sinon.stub().callsFake((_name, done) => () =>
          done(null, outcome === 'rejected' ? false : result));
        const save = sinon.stub().callsFake(done => done(outcome === 'save-error' ? new Error('save failed') : undefined));
        const destroy = sinon.stub().callsFake(done => done());
        const logIn = sinon.stub().callsFake((_user, done) =>
          done(outcome === 'session-error' ? new Error('session failed') : undefined));
        const f = await httpRouteFixture((router, input) => {
          router.use((req, _res, next) => {
            Object.assign(req, { logIn, session: { branding: 'default', portal: 'rdmp', save, destroy } });
            next();
          });
          mountAuthenticationRoutes(router, {
            recordSuccessfulLogin, passport: { authenticate }, identity: { session: sinon.stub().resolves(actor),
              profile: sinon.stub().resolves({ id: actor.id }) } as any,
            defaultBrand: 'default', defaultPortal: 'rdmp', validContext: () => true,
            brandId: () => 'b', postLoginPath: () => '/home', audit, loginFailure: failure, csrf: input.csrf.protect,
          });
        });
        try {
          const response = await fetch(f.url + path, {
            redirect: 'manual', method: strategy.startsWith('oidc') ? 'GET' : 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: strategy.startsWith('oidc') ? undefined : JSON.stringify({ username: 'user', password: 'fixture', assertion: 'fixture' }),
          });
          await response.arrayBuffer();
          sinon.assert.calledOnceWithExactly(authenticate, strategy, sinon.match.func);
          const saved = ['success', 'audit-error', 'timestamp-error'].includes(outcome);
          assert.equal(audit.callCount, saved ? 1 : 0);
          assert.equal(recordSuccessfulLogin.callCount, outcome === 'success' || outcome === 'timestamp-error' ? 1 : 0);
          if (recordSuccessfulLogin.called) {
            sinon.assert.calledOnceWithExactly(recordSuccessfulLogin, sinon.match.same(result));
            sinon.assert.callOrder(logIn, save, audit, recordSuccessfulLogin);
          }
          assert.equal(failure.callCount, outcome === 'success' ? 0 : 1);
          assert.equal(logIn.callCount, outcome === 'rejected' ? 0 : 1);
          assert.equal(save.callCount, saved || outcome === 'save-error' ? 1 : 0);
          if (outcome === 'success') {
            assert.equal(response.status, 302);
            sinon.assert.callOrder(logIn, save, audit);
            sinon.assert.calledOnceWithExactly(audit, 'login', actor, sinon.match.object);
          } else if (outcome === 'rejected') {
            assert.equal(response.status, strategy === 'local' ? 200 : 403);
          } else {
            assert.equal(response.status, 500);
            sinon.assert.calledOnce(destroy);
            assert.ok(response.headers.get('set-cookie')?.startsWith('redbox.v6.sid=;'));
          }
        } finally {
          await f.close();
        }
      });
    }
  }
});
