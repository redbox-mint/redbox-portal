import assert from 'node:assert/strict';
import path from 'node:path';
import * as ejs from 'ejs';
import { JSDOM } from 'jsdom';
import { once } from 'node:events';
import express from 'express';
import { portalHttpPolicies } from '../../src/application/portal/httpPolicies';
import { createFigsharePageAccess } from '../../src/http/express/figsharePages';
import { createHttpPolicies } from '../../src/http/express/policies';
import { mountPageRoutes, pageRoutes } from '../../src/http/express/pages';
import { BrandingModel } from '../../src/model/storage/BrandingModel';
import { UserModel } from '../../src/model/storage/UserModel';
import { RoleModel } from '../../src/model/storage/RoleModel';
import { pageInputFixture } from '../helpers/pageInputFixture';
import { httpPolicyFixture } from '../helpers/httpPolicyFixture';
import { DEFAULT_ADMIN_SIDEBAR_CONFIG } from '../../src/configmodels/AdminSidebarConfig';
import { FigsharePublishing } from '../../src/configmodels/FigsharePublishing';

describe('Figshare synchronisation page', () => {
  const href = '/admin/integrations/figshare/sync';

  it('protects the branded GET with a browser session and path rules and rejects bearer credentials', async () => {
    const route = pageRoutes.find(item => item.path === '/:branding/:portal' + href);
    assert.equal(route?.method, 'get');
    assert.equal(route?.controller, 'AdminController');
    assert.equal(route?.action, 'figshareSyncIndex');
    assert.equal(route?.view, href.slice(1));

    const policy = httpPolicyFixture();
    const page = await pageInputFixture();
    const brand = Object.assign(new BrandingModel(), policy.brand);
    const role = Object.assign(new RoleModel(), { id: 'admin-id', name: 'Admin', branding: Object.assign(new BrandingModel(), policy.brand) });
    brand.roles = [role];
    const actor = { ...policy.actor, roles: [{ id: role.id, name: role.name, brandId: brand.id }] };
    policy.authenticate.resolves(actor);
    const account = Object.assign(new UserModel(), { id: actor.id, username: actor.username, roles: [role] });
    const session = { branding: brand.name, portal: 'portal', authenticationVersion: 6, passport: { user: actor.id } };
    const figshareAccess = createFigsharePageAccess({
      enabled: current => current === brand,
      brandById: id => id === brand.id ? brand : undefined,
      adminId: () => role.id,
      userById: async id => id === actor.id ? account : null,
      getRole: (current, name) => current.roles.find(item => item.name === name),
    });
    const app = express();
    app.use((req, _res, next) => {
      Object.assign(req, { session: structuredClone(session), user: actor, isAuthenticated: () => !!session.passport.user });
      next();
    });
    const router = express.Router();
    mountPageRoutes(router, {
      ...page.input, figshareAccess, policies: createHttpPolicies(policy.input), policyConfiguration: portalHttpPolicies(),
      pathRules: { ...page.input.pathRules, ...policy.input.pathRules },
    });
    app.use(router);
    await page.input.artifacts.initialize();
    const server = app.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const address = server.address();
      assert.ok(address && typeof address !== 'string');
      const destination = '/default/portal' + href;
      const url = 'http://127.0.0.1:' + address.port + destination;
      const get = async (status: number, headers: Record<string, string> = {}) => {
        const response = await fetch(url, { headers, redirect: 'manual' });
        const body = await response.text();
        assert.equal(response.status, status);
        assert.match(response.headers.get('cache-control') ?? '', /no-store/);
        if (status === 200) assert.match(body, /<admin-figshare-sync /);
        else assert.doesNotMatch(body, /<admin-figshare-sync /);
      };
      session.passport.user = '';
      await get(401);
      session.passport.user = actor.id;
      await get(401, { authorization: 'Bearer ignored' });
      assert.equal(policy.authenticate.callCount, 0);
      await get(200);
      account.roles = [];
      await get(403);
      account.roles = [role];
      policy.getRulesFromPath.withArgs(destination).returns({ restricted: true });
      policy.canRead.returns(false);
      await get(403);
      assert.ok(policy.canRead.called);
    } finally {
      server.close();
      await once(server, 'close');
      await page.input.artifacts.close();
    }
  });

  it('defaults administration off and registers an Admin-only Integrations link', () => {
    const config = new FigsharePublishing();
    assert.equal(config.administrationEnabled, false);
    assert.ok(!FigsharePublishing.getFieldOrder().includes('migrationEnabled'));
    const section = DEFAULT_ADMIN_SIDEBAR_CONFIG.sections.find(s => s.id === 'integrations');
    assert.deepEqual(section?.items.find(item => item.id === 'figshare-sync'), {
      id: 'figshare-sync', labelKey: 'admin-nav-figshare-sync', requiredRoles: ['Admin'], href
    });
  });

  it('renders a CSP-aware admin shell with hashed assets under a deployment prefix', async () => {
    const file = path.resolve(__dirname, '../../../../views/default/default' + href + '.ejs');
    const html = await ejs.renderFile(file, {
      req: { path: '/repository/brand/research' + href },
      BrandingService: { getRootContext: () => '/repository', getBrandAndPortalPath: () => '/repository/brand/research' },
      TranslationService: { t: (key: string) => key },
      CacheService: { getNgAppFileHash: (app: string, file: string, prefix: string) => {
        assert.equal(app, 'admin-figshare-sync');
        return prefix + file.toUpperCase();
      } },
      contentSecurityPolicyNonce: 'test-nonce'
    });
    const dom = new JSDOM(html);
    try {
      const document = dom.window.document;
      const mount = document.querySelector('main .rb-admin-wrap > admin-figshare-sync')!;
      assert.equal(mount.getAttribute('ngCspNonce'), 'test-nonce');
      assert.ok(!mount.hasAttribute('data-migration-enabled'));
      assert.equal(mount.querySelector('img')?.src, '/repository/images/loading.svg');
      const base = '/repository/angular/admin-figshare-sync/browser/';
      assert.deepEqual(Array.from(document.querySelectorAll('script[type=module]'), node => node.getAttribute('src')),
        [base + 'main-MAIN.js']);
      assert.equal(document.querySelector('link[rel=stylesheet]')?.getAttribute('href'), base + 'styles-STYLES.css');
    } finally {
      dom.window.close();
    }
  });
});
