import { createFigsharePageAccess } from '../../src/http/express/figsharePages';
import { httpPolicyFixture } from '../helpers/httpPolicyFixture';
import { FigsharePublishing } from '../../src/configmodels/FigsharePublishing';
import { selectMcp } from '../../src/application/portal/mcpOwner';
import { resolveExtensions } from '../../src/extensions/resolution';
const collaborators: any = {};
import {createSinonStubLogger} from "../logger.test";

let expect: Chai.ExpectStatic;
import("chai").then(mod => expect = mod.expect);
import * as sinon from 'sinon';
import { installRepositoryFixtures, restoreRepositoryFixtures, createDomainFixture } from './testHelper';

describe('NavigationService', function () {
  let fixture: any;
  let NavigationService: any;
  let input: any;
  function forRequest(req: any) {
    input.context = { request: req, isAuthenticated: req.isAuthenticated(), user: req.user, brand: collaborators.BrandingService.getBrand(), brandPortalPath: collaborators.BrandingService.getBrandAndPortalPath(), currentPath: req.path || '' };
    return NavigationService;
  }

  beforeEach(function () {
    fixture = createDomainFixture({
      config: {
        appPath: '/app',
        http: { rootContext: '' },
        appUrl: 'http://localhost:1500',
        auth: {
          defaultBrand: 'default',
          defaultPortal: 'portal'
        },
        appmode: {
          workspaces: true,
          dataPublication: true
        },
        brandingAware: sinon.stub().returns({
          menu: {
            items: [
              { labelKey: 'menu-home', href: '/dashboard', requiresAuth: true }
            ],
            showSearch: true
          },
          homePanels: {
            panels: []
          },
          adminSidebar: {
            sections: []
          }
        })
      },
      log: createSinonStubLogger(sinon),
    });

    installRepositoryFixtures();

    // Mock dependent services
    collaborators.BrandingService = {
      getBrandNameFromReq: sinon.stub().returns('default'),
      getBrand: sinon.stub().returns({ id: 'brand-1', name: 'default' }),
      getBrandAndPortalPath: sinon.stub().returns('/default/portal')
    };
    collaborators.RolesService = {
      getRoleByName: sinon.stub().returns({ name: 'Admin' })
    };
    collaborators.UsersService = {
      hasRole: sinon.stub().returns(true)
    };
    collaborators.TranslationService = {
      t: sinon.stub().callsFake((key: string) => key.replace(/-/g, ' '))
    };

    // Import after mocks are set up
    const { Services } = require('../../src/navigation/Navigation');
    input = { context: {}, get configuration() { return fixture.config.brandingAware(); }, appmode: fixture.config.appmode, log: fixture.log,
      translate: (key: string) => collaborators.TranslationService.t(key), hasRole: (...args: unknown[]) => collaborators.UsersService.hasRole(...args) };
    NavigationService = new Services.Navigation(input);
  });

  afterEach(function () {
    restoreRepositoryFixtures();
    delete collaborators.BrandingService;
    delete collaborators.RolesService;
    delete collaborators.UsersService;
    delete collaborators.TranslationService;
    sinon.restore();
  });

  for (const method of ['resolveMenu', 'resolveHomePanels', 'resolveAdminSidebar']) {
    it(`bounds ${method} failure diagnostics without leaking provider credentials`, async function () {
      const secret = 'private-navigation-provider-credential';
      const consoleError = sinon.stub(console, 'error');
      fixture.config.brandingAware = sinon.stub().throws(Object.assign(new Error(secret), { credentials: secret }));
      await NavigationService[method]();
      expect(fixture.log.error.calledOnce).to.equal(true);
      expect(JSON.stringify([...fixture.log.error.args, ...consoleError.args])).not.to.include(secret);
    });
  }

  describe('getDefaultMenuConfig', function () {
    it('should return the default menu configuration', function () {
      const config = NavigationService.getDefaultMenuConfig();

      expect(config).to.have.property('items');
      expect(config).to.have.property('showSearch');
      expect(config.items).to.be.an('array');
    });
  });

  describe('getDefaultHomePanelConfig', function () {
    it('should return the default home panel configuration', function () {
      const config = NavigationService.getDefaultHomePanelConfig();

      expect(config).to.have.property('panels');
      expect(config.panels).to.be.an('array');
    });
  });

  describe('getDefaultAdminSidebarConfig', function () {
    it('should return the default admin sidebar configuration', function () {
      const config = NavigationService.getDefaultAdminSidebarConfig();

      expect(config).to.have.property('sections');
      expect(config.sections).to.be.an('array');
      const recordsSection = config.sections.find((section: any) => section.id === 'records');
      expect(recordsSection?.items).to.deep.include({ id: 'harvest-runs', labelKey: 'admin-nav-harvest-runs', href: '/admin/harvest-runs' });
    });
  });

  describe('resolveMenu', function () {
    it('should resolve menu for authenticated user', async function () {
      const mockReq = {
        isAuthenticated: sinon.stub().returns(true),
        user: { id: 'user-1', roles: ['Admin'] },
        path: '/dashboard',
        params: { branding: 'default', portal: 'portal' }
      };

      const result = await forRequest(mockReq).resolveMenu();

      expect(result).to.have.property('items');
      expect(result).to.have.property('showSearch');
    });

    it('should resolve menu for unauthenticated user', async function () {
      const mockReq = {
        isAuthenticated: sinon.stub().returns(false),
        user: null,
        path: '/',
        params: { branding: 'default', portal: 'portal' }
      };

      const result = await forRequest(mockReq).resolveMenu();

      expect(result).to.have.property('items');
      expect(result.items).to.be.an('array');
    });

    it('should return empty items on error', async function () {
      // Force an error by breaking the BrandingService
      fixture.config.brandingAware = sinon.stub().throws(new Error('Test error'));

      const mockReq = {
        isAuthenticated: sinon.stub().returns(false),
        user: null,
        path: '/',
        params: {}
      };

      const result = await forRequest(mockReq).resolveMenu();

      expect(result.items).to.be.an('array');
      expect(result.items).to.have.lengthOf(0);
    });
  });

  describe('resolveHomePanels', function () {
    it('should resolve home panels for authenticated user', async function () {
      const mockReq = {
        isAuthenticated: sinon.stub().returns(true),
        user: { id: 'user-1', roles: ['Admin'] },
        path: '/home',
        params: { branding: 'default', portal: 'portal' }
      };

      const result = await forRequest(mockReq).resolveHomePanels();

      expect(result).to.have.property('panels');
      expect(result.panels).to.be.an('array');
    });

    it('should return empty panels on error', async function () {
      // Stub console.error to suppress expected error output
      const consoleErrorStub = sinon.stub(console, 'error');

      fixture.config.brandingAware = sinon.stub().throws(new Error('Test error'));

      const mockReq = {
        isAuthenticated: sinon.stub().returns(false),
        user: null,
        path: '/',
        params: {}
      };

      try {
        const result = await forRequest(mockReq).resolveHomePanels();

        expect(result.panels).to.be.an('array');
        expect(result.panels).to.have.lengthOf(0);
        sinon.assert.calledOnceWithExactly(fixture.log.error, '[NavigationService] Error resolving home panels:');
        sinon.assert.notCalled(consoleErrorStub);
      } finally {
        consoleErrorStub.restore();
      }
    });
  });

  describe('resolveAdminSidebar', function () {
    const adminRole = { id: 'admin-1', name: 'Admin', branding: 'brand-1' };
    const account = { id: 'user-1', username: 'operator', roles: [adminRole] };
    const session = { isAuthenticated: () => true, session: { authenticationVersion: 6, branding: 'default', portal: 'portal', passport: { user: account.id } }, user: account };

    let deployment: string | undefined;
    beforeEach(() => {
      deployment = undefined;
      input.appUrl = fixture.config.appUrl;
      input.showMcp = (brand: { name: string }) => {
        const mcp = fixture.config.brandingAware().mcp;
        return deployment === 'true' && mcp?.enabled === true && mcp.brand === brand.name;
      };
    });

    async function sidebar(request: object) {
      const result = await forRequest(request).resolveAdminSidebar();
      sinon.assert.notCalled(fixture.log.error);
      return result;
    }

    function enableFigshare() {
      const config = new FigsharePublishing();
      config.administrationEnabled = true;
      const reload = sinon.stub().resolves(account);
      const access = createFigsharePageAccess({
        brandById: () => collaborators.BrandingService.getBrand(),
        enabled: brand => brand.name === 'default' && config.administrationEnabled === true,
        adminId: () => adminRole.id,
        getRole: sinon.stub(),
        userById: reload,
      });
      input.showFigshare = async ({ request }: { request: typeof session & { headers?: object } }) => {
        if (!config.administrationEnabled) return false;
        const policy = httpPolicyFixture();
        Object.assign(policy.req, request);
        policy.authenticate.resolves({
          ...policy.actor, id: account.id, username: account.username,
          roles: [{ id: adminRole.id, name: adminRole.name, brandId: policy.brand.id }],
        });
        await policy.run('brandingandportal', 'browseractor');
        return await access.status(policy.req) === 200;
      };
      return { config, reload };
    }

    it('checks the active brand Admin session even for saved links without role filters or default IDs', async () => {
      const { config, reload } = enableFigshare();
      const href = '/admin/integrations/figshare/sync';
      fixture.config.brandingAware.returns({ adminSidebar: {
        sections: [], footerLinks: [{ labelKey: 'custom', href: href + '/?oid=test' }]
      } });
      const visible = async (request: object) => (await sidebar(request)).footerLinks.length > 0;
      config.administrationEnabled = false;
      expect(await visible(session)).to.equal(false);
      config.administrationEnabled = true;
      expect(await visible({ ...session, session: {} })).to.equal(false);
      expect(await visible({ ...session, headers: { authorization: 'unsupported' } })).to.equal(false);
      expect(reload.called).to.equal(false);
      expect(await visible(session)).to.equal(true);
      expect(reload.calledOnceWithExactly(account.id)).to.equal(true);
      for (const current of [null, { ...account, disabled: true }, { ...account, roles: [] },
        { ...account, roles: [{ id: 'other-admin', name: 'Admin' }] }]) {
        reload.resolves(current);
        expect(await visible(session)).to.equal(false);
      }
    });

    it('hides normalised paths to the disabled page, including saved links under a deployment prefix', async () => {
      const { config } = enableFigshare();
      config.administrationEnabled = false;
      const base = '/repository/default/portal';
      Object.assign(collaborators.BrandingService, { getBrandAndPortalPath: () => base });
      const path = '/admin/integrations/figshare/sync';
      const links = [
        '/admin/integrations/figshare/./sync',
        path + ' ',
        base + path + '/?oid=test#queue',
        fixture.config.appUrl + base + '/admin/integrations/figshare/other/../sync'
      ];
      fixture.config.brandingAware.returns({ adminSidebar: {
        sections: [], footerLinks: links.map((href, i) => ({ id: 'saved-' + i, labelKey: 'custom', href }))
      } });
      expect((await sidebar(session)).footerLinks).to.be.empty;
      config.administrationEnabled = true;
      expect((await sidebar(session)).footerLinks).to.have.lengthOf(links.length);
    });

    it('keeps unrelated origins, portal paths and query strings when Figshare administration is disabled', async () => {
      const { config, reload } = enableFigshare();
      config.administrationEnabled = false;
      const path = '/admin/integrations/figshare/sync';
      const links = [
        { id: 'figshare-sync', href: 'https://other.example/default/portal' + path, external: true },
        { href: fixture.config.appUrl + '/other/portal' + path },
        { href: '/admin/reports?returnTo=' + path },
        { href: '/admin/reports#' + path }
      ];
      fixture.config.brandingAware.returns({ adminSidebar: {
        sections: [], footerLinks: links.map(link => ({ labelKey: 'custom', ...link }))
      } });
      const result = await sidebar(session);
      expect(result.footerLinks.map((link: { href: string }) => link.href)).to.deep.equal([
        links[0].href, links[1].href, '/default/portal' + links[2].href, '/default/portal' + links[3].href
      ]);
      expect(reload.called).to.equal(false);
    });

    it('shows the MCP setup link only for an enabled deployment and the explicitly enabled active brand', async function () {
      const request = { isAuthenticated: () => true, user: { roles: ['Admin'] }, path: '/admin' };
      const hasLink = async () => (await sidebar(request)).sections
        .flatMap((section: { items: Array<{ href: string }> }) => section.items)
        .some((item: { href: string }) => item.href === '/default/portal/admin/mcp');
      fixture.config.brandingAware.returns({ mcp: { enabled: true, brand: 'default' } });
      for (const flag of [undefined, 'false', 'invalid']) {
        deployment = flag;
        expect(await hasLink()).to.equal(false);
      }
      for (const flag of ['invalid', ' TRUE ']) {
        expect(() => selectMcp(resolveExtensions([]), new Map(), flag)).to.throw(/RBPORTAL_MCP_ENABLED/);
      }
      deployment = 'true';
      expect(await hasLink()).to.equal(true);
      for (const mcp of [undefined, { enabled: false, brand: 'default' }, { enabled: true, brand: 'other' }]) {
        fixture.config.brandingAware.returns({ mcp });
        expect(await hasLink()).to.equal(false);
      }
    });

    it('uses one default layout for runtime branding and the config editor', function () {
      const { brandingConfigurationDefaults } = require('../../src/config/brandingConfigurationDefaults.config');
      expect(brandingConfigurationDefaults.adminSidebar).to.equal(NavigationService.getDefaultAdminSidebarConfig());
      expect(brandingConfigurationDefaults.adminSidebar.sections.map((section: any) => section.id))
        .to.deep.equal(['records', 'people', 'site', 'lookups', 'integrations', 'developer']);
      expect(brandingConfigurationDefaults.adminSidebar.footerLinks).to.deep.equal([]);
    });

    it('highlights every default route, including each app-config and report detail', async function () {
      enableFigshare();
      deployment = 'true';
      fixture.config.brandingAware.returns({ mcp: { enabled: true, brand: 'default' } });
      const config = NavigationService.getDefaultAdminSidebarConfig();
      for (const section of config.sections) {
        for (const item of section.items) {
          const result = await sidebar({
            ...session, path: '/default/portal' + item.href
          });
          const active = result.sections.flatMap((resolved: any) => resolved.items).filter((link: any) => link.active);
          expect(active.map((link: any) => link.href), item.href).to.deep.equal(['/default/portal' + item.href]);
        }
      }
      const result = await sidebar({
        isAuthenticated: () => true, user: { roles: ['Admin'] }, path: '/default/portal/admin/report/example'
      });
      expect(result.sections.flatMap((section: any) => section.items).filter((link: any) => link.active)
        .map((link: any) => link.href)).to.deep.equal(['/default/portal/admin/reports']);
    });

    it('highlights Parties for old bookmarks and saved legacy sidebar links', async function () {
      for (const href of ['/admin/parties', '/dashboard/party']) {
        fixture.config.brandingAware.returns({ adminSidebar: {
          sections: [{ id: 'lookups', titleKey: 'admin-nav-lookups', items: [{ id: 'party', labelKey: 'admin-nav-party', href }] }]
        } });
        for (const route of ['/admin/parties', '/dashboard/party']) {
          const result = await sidebar({
            isAuthenticated: () => true, user: { roles: ['Admin'] }, path: '/default/portal' + route
          });
          expect(result.sections[0].items[0].active).to.equal(true);
        }
      }
    });

    it('keeps records and reporting visible to other authenticated roles', async function () {
      fixture.config.brandingAware.returns({});
      collaborators.UsersService.hasRole.returns(false);
      const result = await sidebar({
        isAuthenticated: () => true, user: { roles: ['Researcher'] }, path: '/default/portal/admin/reports'
      });
      expect(result.sections.map((section: any) => section.id)).to.deep.equal(['records']);
    });

    it('preserves saved sections, footer links and external links without marking them active', async function () {
      fixture.config.brandingAware.returns({ adminSidebar: {
        sections: [{ id: 'custom', titleKey: 'custom', items: [
          { labelKey: 'custom', href: '/admin/users' },
          { labelKey: 'external', href: 'https://example.org/admin/users', external: true }
        ] }], footerLinks: [{ labelKey: 'footer', href: '/admin/branding' }]
      } });
      const result = await sidebar({
        isAuthenticated: () => true, user: { roles: ['Admin'] }, path: '/default/portal/admin/users'
      });
      expect(result.sections.map((section: any) => section.id)).to.deep.equal(['custom']);
      expect(result.sections[0].items.map((item: any) => item.active)).to.deep.equal([true, false]);
      expect(result.sections[0].items[1].target).to.equal('_blank');
      expect(result.footerLinks[0].href).to.equal('/default/portal/admin/branding');
    });

    it('should resolve admin sidebar for authenticated admin user', async function () {
      const mockReq = {
        isAuthenticated: sinon.stub().returns(true),
        user: { id: 'user-1', roles: ['Admin'] },
        path: '/admin',
        params: { branding: 'default', portal: 'portal' }
      };

      const result = await forRequest(mockReq).resolveAdminSidebar();

      expect(result).to.have.property('header');
      expect(result).to.have.property('sections');
      expect(result).to.have.property('footerLinks');
      expect(result.header).to.have.property('title');
      expect(result.header).to.have.property('iconClass');
    });

    it('should return minimal sidebar on error', async function () {
      fixture.config.brandingAware = sinon.stub().throws(new Error('Test error'));

      const mockReq = {
        isAuthenticated: sinon.stub().returns(false),
        user: null,
        path: '/',
        params: {}
      };

      const result = await forRequest(mockReq).resolveAdminSidebar();

      expect(result.header.title).to.equal('Admin');
      expect(result.sections).to.be.an('array');
    });
  });

  describe('public methods', function () {
    it('should export all public methods', function () {
      const exported = NavigationService;

      expect(exported).to.have.property('resolveMenu');
      expect(exported).to.have.property('resolveHomePanels');
      expect(exported).to.have.property('resolveAdminSidebar');
      expect(exported).to.have.property('getDefaultMenuConfig');
      expect(exported).to.have.property('getDefaultHomePanelConfig');
      expect(exported).to.have.property('getDefaultAdminSidebarConfig');
    });
  });
});
