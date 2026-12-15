import assert from 'node:assert/strict';
import path from 'node:path';
import * as ejs from 'ejs';
import { JSDOM } from 'jsdom';
import { policies, type ControllerPolicies } from '../../src/config/policies.config';
import { routes } from '../../src/config/routes.config';
import { DEFAULT_ADMIN_SIDEBAR_CONFIG } from '../../src/configmodels/AdminSidebarConfig';
import { FigsharePublishing } from '../../src/configmodels/FigsharePublishing';

describe('Figshare synchronisation page', () => {
  const href = '/admin/integrations/figshare/sync';

  it('protects the branded GET with the session policy before portal policies and excludes bearer authentication', () => {
    assert.deepEqual(routes['get /:branding/:portal' + href], {
      controller: 'AdminController', action: 'figshareSyncIndex'
    });
    const chain = (policies.AdminController as ControllerPolicies).figshareSyncIndex;
    assert.ok(Array.isArray(chain));
    assert.deepEqual(chain.slice(0, 2), ['noCache', 'figshareAdminSession']);
    assert.ok(!chain.includes('isWebServiceAuthenticated'));
    for (const policy of ['brandingAndPortal', 'menuResolver', 'checkAuth', 'contentSecurityPolicy'])
      assert.ok(chain.includes(policy));
  });

  it('defaults administration and migration off and registers an Admin-only Integrations link', () => {
    const config = new FigsharePublishing();
    assert.equal(config.administrationEnabled, false);
    assert.equal(config.migrationEnabled, false);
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
      contentSecurityPolicyNonce: 'test-nonce', migrationEnabled: false
    });
    const dom = new JSDOM(html);
    try {
      const document = dom.window.document;
      const mount = document.querySelector('main .rb-admin-wrap > admin-figshare-sync')!;
      assert.equal(mount.getAttribute('ngCspNonce'), 'test-nonce');
      assert.equal(mount.getAttribute('data-migration-enabled'), 'false');
      assert.equal(mount.querySelector('img')?.src, '/repository/images/loading.svg');
      const base = '/repository/angular/admin-figshare-sync/browser/';
      assert.deepEqual(Array.from(document.querySelectorAll('script[type=module]'), node => node.getAttribute('src')),
        [base + 'polyfills-POLYFILLS.js', base + 'main-MAIN.js']);
      assert.equal(document.querySelector('link[rel=stylesheet]')?.getAttribute('href'), base + 'styles-STYLES.css');
    } finally {
      dom.window.close();
    }
  });
});
