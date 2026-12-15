import assert from 'node:assert/strict';
import { FigsharePublishing } from '@researchdatabox/redbox-core';
import sinon from 'sinon';
import { firstValueFrom } from 'rxjs';
import supertest from 'supertest';
import { csrfToken, loginSession } from '../helpers/admin-session';

/** Exercise the generated shims, real Passport sessions, CSRF and contract policies. */
describe('Figshare administration HTTP routes', function () {
  this.timeout(60_000);
  const root = '/default/rdmp/api/figshare-admin/records/fa-absent';
  const cases = [
    ['reconcile', { snapshot: 'snapshot' }],
    ['previews', { snapshot: 'snapshot', action: 'resume', reason: 'Case', arguments: {}, acknowledgements: {} }],
    ['apply', { previewId: 'preview' }],
    ['outcome', { previewId: 'preview' }],
  ] as const;
  let admin: supertest.Agent;
  let csrf: string;
  const config = new FigsharePublishing();
  const sandbox = sinon.createSandbox();

  before(async () => {
    admin = await loginSession();
    csrf = await csrfToken(admin);
    const original = AppConfigService.getAppConfigurationForBrand.bind(AppConfigService);
    sandbox.stub(AppConfigService, 'getAppConfigurationForBrand').callsFake(name =>
      name === 'default' ? { ...original(name), figsharePublishing: config } : original(name));
  });
  after(() => sandbox.restore());
  beforeEach(() => { config.administrationEnabled = true; });

  it('returns the missing-route response before authentication and CSRF when disabled', async () => {
    config.administrationEnabled = false;
    const anonymous = supertest.agent(sails.hooks.http.app);
    const missing = await anonymous.get('/default/rdmp/api/missing-fa-route').accept('json').expect(404);
    const disabled = await anonymous.get(root).accept('json').expect(404);
    assert.equal(disabled.text, missing.text);
    for (const [suffix] of cases) {
      const response = await admin.post(root + '/' + suffix).accept('json').send({ apply: true }).expect(404);
      assert.equal(response.text, missing.text);
      assert.match(response.headers['cache-control'], /no-store/);
    }
  });

  it('rejects GET payloads and gives unversioned clients translated errors with stable codes', async () => {
    const redboxOid = 'fa03-inspect-' + Date.now();
    const url = '/default/rdmp/api/figshare-admin/records/' + redboxOid;
    await Record.create({
      redboxOid, metaMetadata: { brandId: BrandingService.getDefault().id, type: 'rdmp' },
      metadata: { title: 'FA-03 inspection fixture' },
      authorization: { view: ['admin'], edit: ['admin'], viewRoles: [], editRoles: [] },
    });
    try {
      const allowed = await admin.get(url).expect(503);
      assert.equal(allowed.body.errors[0].code, 'service_unavailable');
      assert.equal(allowed.body.errors[0].title, 'Figshare administration is unavailable. Try again later.');
      assert.ok(allowed.body.meta.correlationId);
      assert.equal(allowed.headers['x-correlation-id'], allowed.body.meta.correlationId);
      const invalid = await admin.get(url).send({ username: 'spoofed' }).expect(400);
      assert.equal(invalid.body.errors[0].code, 'invalid_input');
      assert.match(invalid.headers['cache-control'], /no-store/);
    } finally {
      await Record.destroy({ redboxOid });
    }
  });

  it('handles malformed JSON without exposing parser details or disabled routes', async () => {
    for (const [suffix] of cases) {
      const post = () => admin.post(root + '/' + suffix).accept('json').type('json')
        .set('X-CSRF-Token', csrf).send('{"reason":"private-case",');
      config.administrationEnabled = true;
      const response = await post().expect(400);
      assert.equal(response.body.errors[0].code, 'invalid_input');
      assert.equal(response.body.errors[0].title, 'Some fields are invalid. Check the highlighted inputs and try again.');
      assert.ok(response.body.meta.correlationId);
      assert.equal(response.headers['x-correlation-id'], response.body.meta.correlationId);
      assert.match(response.headers['cache-control'], /no-store/);
      assert.doesNotMatch(response.text, /private-case|SyntaxError|stack|entity.parse.failed/);
      config.administrationEnabled = false;
      const hidden = await post().expect(404);
      assert.equal(hidden.text, '');
      assert.match(hidden.headers['cache-control'], /no-store/);
    }
  });

  it('requires a browser session and rejects missing or invalid CSRF on every POST', async () => {
    await supertest(sails.hooks.http.app).get(root).set('Authorization', 'Bearer synthetic').expect(401);
    for (const [suffix, body] of cases) {
      for (const token of ['', 'invalid']) {
        const request = admin.post(root + '/' + suffix).set('X-ReDBox-Api-Version', '2.0');
        if (token) request.set('X-CSRF-Token', token);
        const response = await request.send(body).expect(403);
        assert.equal(response.body.errors[0].code, 'csrf_invalid');
        assert.match(response.headers['cache-control'], /no-store/);
      }
    }
  });

  it('denies a signed-in researcher even with a valid session token', async () => {
    const name = 'fa03' + Date.now();
    const user = await firstValueFrom<{ id: string }>(UsersService.addLocalUser(name, 'Researcher', name + '@example.test', 'Testing123!'));
    const id = String(user.id);
    try {
      await firstValueFrom(UsersService.updateUserRoles(id, RolesService.getRoleIds(BrandingService.getDefault().roles, ['Researcher'])));
      const researcher = await loginSession(name, 'Testing123!');
      const token = await csrfToken(researcher);
      const response = await researcher.post(root + '/reconcile').set('X-ReDBox-Api-Version', '2.0')
        .set('X-CSRF-Token', token).send({ snapshot: 'snapshot' }).expect(403);
      assert.equal(response.body.errors[0].code, 'forbidden_role');
      assert.match(response.headers['cache-control'], /no-store/);
    } finally {
      await User.destroy({ id });
    }
  });

  it('routes valid session requests through current record access and rejects extra input', async () => {
    const headers = { 'X-CSRF-Token': csrf, 'X-ReDBox-Api-Version': '2.0' };
    const response = await admin.get(root).set(headers).expect(404);
    assert.equal(response.body.errors[0].code, 'record_not_found');
    assert.match(response.headers['cache-control'], /no-store/);
    await admin.get(root).query({ username: 'spoofed' }).set(headers).expect(400);
    await admin.post(root + '/apply').set(headers).type('form').send({ previewId: 'preview' }).expect(400);
    for (const [suffix, body] of cases) {
      const url = root + '/' + suffix;
      const valid = await admin.post(url).set(headers).send(body).expect(404);
      assert.equal(valid.body.errors[0].code, 'record_not_found');
      assert.match(valid.headers['cache-control'], /no-store/);
      const invalid = await admin.post(url).set(headers).send({ ...body, apply: true }).expect(400);
      assert.equal(invalid.body.errors[0].code, 'invalid_input');
      assert.match(invalid.headers['cache-control'], /no-store/);
    }
  });
});
