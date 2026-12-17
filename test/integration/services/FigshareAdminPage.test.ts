import { fixtureRemove } from '../../helpers/persistenceFixtures';
import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import { FigsharePublishing } from '@researchdatabox/redbox-core';
import { firstValueFrom } from 'rxjs';
import sinon from 'sinon';
import supertest from 'supertest';
import { loginSession } from '../helpers/admin-session';

describe('Figshare synchronisation admin page', function () {
  this.timeout(60_000);
  const overview = '/default/rdmp/admin';
  const page = overview + '/integrations/figshare/sync';
  const sandbox = sinon.createSandbox();
  let admin: supertest.Agent;
  let config: FigsharePublishing;

  before(async () => {
    admin = await loginSession();
    const original = AppConfigService.getAppConfigurationForBrand.bind(AppConfigService);
    sandbox.stub(AppConfigService, 'getAppConfigurationForBrand').callsFake(name =>
      name === 'default' ? { ...original(name), figsharePublishing: config } : original(name));
  });
  after(() => sandbox.restore());
  beforeEach(() => {
    config = new FigsharePublishing();
    config.administrationEnabled = true;
  });

  it('shows the translated link and renders the shell only for a session Admin', async () => {
    const home = await admin.get(overview).expect(200);
    assert.ok(home.text.includes('href="' + page + '"'));
    assert.match(home.text, /Figshare synchronisation/);
    const response = await admin.get(page).expect(200);
    assert.match(response.headers['cache-control'], /no-store/);
    assert.match(response.text, /<admin-figshare-sync[ >]/);
    assert.doesNotMatch(response.text, /data-migration-enabled/);
    assert.ok(response.text.includes('href="' + page + '" aria-current="page"'));
    await supertest(sails.hooks.http.app).get(page).set('Authorization', 'Bearer synthetic').expect(401);
  });

  it('denies a signed-in librarian both the link and direct page access', async () => {
    const name = 'fa15' + Date.now();
    const user = await firstValueFrom<{ id: string }>(UsersService.addLocalUser(name, 'Librarian', name + '@example.test', 'Testing123!'));
    const id = String(user.id);
    try {
      await firstValueFrom(UsersService.updateUserRoles(id, RolesService.getRoleIds(BrandingService.getDefault().roles, ['Librarians'])));
      const librarian = await loginSession(name, 'Testing123!');
      const home = await librarian.get(overview).expect(200);
      assert.ok(!home.text.includes(page));
      await librarian.get(page).expect(403);
    } finally {
      await fixtureRemove('User', { id });
    }
  });

  it('hides the entry and gives the missing-page response even before sign-in when disabled', async () => {
    config.administrationEnabled = false;
    const home = await admin.get(overview).expect(200);
    assert.ok(!home.text.includes(page));
    for (const session of [admin, supertest.agent(sails.hooks.http.app)]) {
      const missing = await session.get(overview + '/missing-fa-page').accept('json').expect(404);
      const hidden = await session.get(page).accept('json').expect(404);
      assert.equal(hidden.text, missing.text);
      const html = await session.get(page).accept('html').expect(404);
      assert.doesNotMatch(html.text, /admin-figshare-sync/);
    }
  });

  it('scopes bundle URLs and navigation to a non-root deployment without exposing publishing configuration', async () => {
    config.connection.token = 'synthetic-private-value';
    const previous = sails.config.http.rootContext;
    sails.config.http.rootContext = 'repository';
    try {
      const response = await admin.get(page).expect(200);
      assert.match(response.text, /<admin-figshare-sync[ >]/);
      assert.doesNotMatch(response.text, /synthetic-private-value/);
      assert.ok(response.text.includes('href="/repository' + page + '"'));
      const base = '/repository/angular/admin-figshare-sync/browser/';
      const staged = '.tmp/public/angular/admin-figshare-sync/browser';
      assert.doesNotMatch(response.text, /\/angular\/admin-figshare-sync\/browser\/polyfills/);
      for (const name of ['main', 'styles']) {
        const ext = name === 'styles' ? '.css' : '.js';
        // EJS renders a missing cache entry as an empty suffix.
        const suffix = CacheService.getNgAppFileHash('admin-figshare-sync', name, '-') ?? '';
        const file = name + suffix + ext;
        assert.ok(response.text.includes('"' + base + file + '"'), file);
        // The backend-only test image may omit compiled apps. Where staged, exercise
        // the static middleware with the reverse proxy's deployment prefix stripped.
        if (existsSync(staged)) {
          assert.ok(statSync(staged + '/' + file).isFile(), file);
          const asset = await admin.get((base + file).slice('/repository'.length)).expect(200);
          assert.match(asset.headers['content-type'], name === 'styles' ? /text\/css/ : /javascript/);
          assert.ok(asset.text.length > 0);
        }
      }
    } finally {
      sails.config.http.rootContext = previous;
    }
  });
});
