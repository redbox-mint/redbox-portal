import { fixtureBuild } from '../../helpers/fixtureBuild';
const { portalFixture: fixture } = require('../../helpers/portalFixture.cjs');
declare var _: any;

describe('NavigationService', function () {
  let navigationService;
  let originalBrandingAware;
  let originalTranslationT;
  let originalAppmode;
  let translationMap;
  let mockReq;
  let mockBrand;

  const { Services } = fixtureBuild(
    'redbox-core',
    'navigation/Navigation'
  ) as typeof import('../../../packages/redbox-core/dist/navigation/Navigation');
  type NavigationInput = ConstructorParameters<typeof Services.Navigation>[0];
  function navigationFor(req = mockReq) {
    const brand = fixture.services.BrandingService.getBrand(req?.params?.branding ?? fixture.config.auth.defaultBrand);
    return new Services.Navigation({
      get context() {
        return {
          isAuthenticated: req?.isAuthenticated?.() === true,
          user: req?.user,
          brand,
          brandPortalPath:
            fixture.config.server.rootContext +
            '/' +
            (brand?.name ?? fixture.config.auth.defaultBrand) +
            '/' +
            (req?.params?.portal ?? fixture.config.auth.defaultPortal),
          currentPath: req?.path ?? '',
        };
      },
      configuration: fixture.config.brandingAware(brand?.name),
      appmode: fixture.config.appmode,
      log: fixture.log,
      translate: key => fixture.services.TranslationService.t(key),
      hasRole: (user, brand, role) =>
        !!fixture.services.UsersService.hasRole(user, fixture.services.RolesService.getRole(brand, role)),
    });
  }
  beforeEach(() => {
    originalBrandingAware = fixture.config.brandingAware;

    // Setup mock brand
    mockBrand = fixture.services.BrandingService.getDefault();

    // Setup mock request object
    mockReq = {
      params: { branding: 'default', portal: 'rdmp' },
      session: { branding: 'default' },
      path: '/default/rdmp/researcher/home',
      isAuthenticated: () => true,
      user: {
        id: 'test-user-id',
        name: 'Test User',
        roles: mockBrand.roles || [],
      },
    };

    translationMap = {};
    originalTranslationT = fixture.services.TranslationService.t;
    fixture.services.TranslationService.t = (key: string) => translationMap[key] || key;

    originalAppmode = fixture.config.appmode;
    fixture.config.appmode = { ...(originalAppmode || {}) };
  });

  afterEach(() => {
    // Restore original branding aware function
    fixture.config.brandingAware = originalBrandingAware;
    fixture.services.TranslationService.t = originalTranslationT;
    fixture.config.appmode = originalAppmode;
  });

  describe('getDefaultMenuConfig', function () {
    it('should return the default menu configuration', function () {
      const defaultConfig = navigationFor().getDefaultMenuConfig();

      expect(defaultConfig).to.have.property('items');
      expect(defaultConfig).to.have.property('showSearch', true);
      expect(defaultConfig.items).to.be.an('array');
      expect(defaultConfig.items.length).to.be.greaterThan(0);
    });
  });

  describe('getDefaultHomePanelConfig', function () {
    it('should return the default home panel configuration', function () {
      const defaultConfig = new Services.Navigation({
        configuration: {},
        log: fixture.log,
      } as NavigationInput).getDefaultHomePanelConfig();

      expect(defaultConfig).to.have.property('panels');
      expect(defaultConfig.panels).to.be.an('array');
      expect(defaultConfig.panels.length).to.equal(4); // Plan, Organise, Manage, Publish
    });

    it('should have Plan panel with correct structure', function () {
      const defaultConfig = new Services.Navigation({
        configuration: {},
        log: fixture.log,
      } as NavigationInput).getDefaultHomePanelConfig();
      const planPanel = defaultConfig.panels.find(p => p.id === 'plan');

      expect(planPanel).to.exist;
      expect(planPanel.titleKey).to.equal('menu-plan');
      expect(planPanel.iconClass).to.equal('icon-checklist icon-3x');
      expect(planPanel.items).to.be.an('array');
      expect(planPanel.items.length).to.be.greaterThan(0);
    });

    it('should have Organise panel with correct structure', function () {
      const defaultConfig = new Services.Navigation({
        configuration: {},
        log: fixture.log,
      } as NavigationInput).getDefaultHomePanelConfig();
      const organisePanel = defaultConfig.panels.find(p => p.id === 'organise');

      expect(organisePanel).to.exist;
      expect(organisePanel.titleKey).to.equal('menu-organise-worspace');
      expect(organisePanel.iconClass).to.equal('fa fa-sitemap fa-3x');
    });

    it('should have Manage panel with correct structure', function () {
      const defaultConfig = new Services.Navigation({
        configuration: {},
        log: fixture.log,
      } as NavigationInput).getDefaultHomePanelConfig();
      const managePanel = defaultConfig.panels.find(p => p.id === 'manage');

      expect(managePanel).to.exist;
      expect(managePanel.titleKey).to.equal('menu-manage');
      expect(managePanel.iconClass).to.equal('fa fa-laptop fa-3x');
    });

    it('should have Publish panel with correct structure', function () {
      const defaultConfig = new Services.Navigation({
        configuration: {},
        log: fixture.log,
      } as NavigationInput).getDefaultHomePanelConfig();
      const publishPanel = defaultConfig.panels.find(p => p.id === 'publish');

      expect(publishPanel).to.exist;
      expect(publishPanel.titleKey).to.equal('menu-publish');
      expect(publishPanel.iconClass).to.equal('fa fa-rocket fa-3x');
    });
  });

  describe('getDefaultAdminSidebarConfig', function () {
    it('should return the default admin sidebar configuration', function () {
      const defaultConfig = navigationFor().getDefaultAdminSidebarConfig();

      expect(defaultConfig).to.have.property('header');
      expect(defaultConfig).to.have.property('sections');
      expect(defaultConfig).to.have.property('footerLinks');
      expect(defaultConfig.sections).to.be.an('array');
      expect(defaultConfig.footerLinks).to.be.an('array');
    });
  });

  describe('resolveMenu', function () {
    it('should return resolved menu with items and showSearch', async function () {
      const resolvedMenu = await navigationFor(mockReq).resolveMenu();

      expect(resolvedMenu).to.have.property('items');
      expect(resolvedMenu).to.have.property('showSearch');
      expect(resolvedMenu.items).to.be.an('array');
    });

    it('should filter items based on authentication for authenticated users', async function () {
      const resolvedMenu = await navigationFor(mockReq).resolveMenu();

      // Home item for authenticated users should be present (researcher/home)
      const homeAuthItem = resolvedMenu.items.find(item => item.href && item.href.includes('/researcher/home'));
      expect(homeAuthItem).to.exist;
    });

    it('should filter out auth-required items for unauthenticated users', async function () {
      const unauthReq = {
        ...mockReq,
        isAuthenticated: () => false,
        user: null,
      };

      const resolvedMenu = await navigationFor(unauthReq).resolveMenu();

      // Most items require auth, so should be filtered out
      // Only home-anon (requiresAuth: false, hideWhenAuth: true) should show
      const authHomeItem = resolvedMenu.items.find(item => item.href && item.href.includes('/researcher/home'));
      expect(authHomeItem).to.not.exist;
    });

    it('should respect custom menu config and showSearch false', async function () {
      translationMap['custom-label'] = 'Custom Label';
      fixture.config.brandingAware = () => ({
        menu: {
          showSearch: false,
          items: [{ id: 'custom', labelKey: 'custom-label', href: '/custom', requiresAuth: true }],
        },
      });

      const resolvedMenu = await navigationFor(mockReq).resolveMenu();

      expect(resolvedMenu.showSearch).to.equal(false);
      expect(resolvedMenu.items).to.have.length(1);
      expect(resolvedMenu.items[0].label).to.equal('Custom Label');
      expect(resolvedMenu.items[0].href).to.equal('/default/rdmp/custom');
    });

    it('should mark parent items active when a child matches the current path', async function () {
      translationMap.parent = 'Parent';
      translationMap.child = 'Child';

      fixture.config.brandingAware = () => ({
        menu: {
          items: [
            {
              id: 'parent',
              labelKey: 'parent',
              href: '#',
              children: [{ id: 'child', labelKey: 'child', href: '/child' }],
            },
          ],
        },
      });

      const req = { ...mockReq, path: '/default/rdmp/child' };
      const resolvedMenu = await navigationFor(req).resolveMenu();

      expect(resolvedMenu.items[0].active).to.equal(true);
      expect(resolvedMenu.items[0].children).to.have.length(1);
      expect(resolvedMenu.items[0].children[0].active).to.equal(true);
    });

    it('should hide items when feature flag is disabled', async function () {
      fixture.config.appmode = { features: { menuItem: false } };
      fixture.config.brandingAware = () => ({
        menu: {
          items: [{ id: 'flagged', labelKey: 'flagged', href: '/flagged', featureFlag: 'features.menuItem' }],
        },
      });

      const resolvedMenu = await navigationFor(mockReq).resolveMenu();

      expect(resolvedMenu.items).to.have.length(0);
    });

    it('should hide items when translation missing and visibleWhenTranslationExists is true', async function () {
      fixture.config.brandingAware = () => ({
        menu: {
          items: [
            {
              id: 'needs-translation',
              labelKey: 'missing-translation',
              href: '/missing',
              visibleWhenTranslationExists: true,
            },
          ],
        },
      });

      const resolvedMenu = await navigationFor(mockReq).resolveMenu();
      expect(resolvedMenu.items).to.have.length(0);

      translationMap['missing-translation'] = 'Translated';
      const resolvedWithTranslation = await navigationFor(mockReq).resolveMenu();
      expect(resolvedWithTranslation.items).to.have.length(1);
    });

    it('should return empty menu on error', async function () {
      const badReq = {
        ...mockReq,
        isAuthenticated: () => {
          throw new Error('Test error');
        },
      };

      const resolvedMenu = await navigationFor(badReq).resolveMenu();

      expect(resolvedMenu.items).to.have.length(0);
      expect(resolvedMenu.showSearch).to.equal(true);
    });
  });

  describe('resolveHomePanels', function () {
    it('should return resolved home panels', async function () {
      const resolvedPanels = await navigationFor(mockReq).resolveHomePanels();

      expect(resolvedPanels).to.have.property('panels');
      expect(resolvedPanels.panels).to.be.an('array');
    });

    it('should resolve panel titles from translation keys', async function () {
      fixture.config.brandingAware = () => ({
        homePanels: new Services.Navigation({
          configuration: {},
          log: fixture.log,
        } as NavigationInput).getDefaultHomePanelConfig(),
      });

      const resolvedPanels = await navigationFor(mockReq).resolveHomePanels();

      expect(resolvedPanels.panels.length).to.be.greaterThan(0);

      // Titles should be translated (not equal to keys)
      for (const panel of resolvedPanels.panels) {
        expect(panel.title).to.be.a('string');
        // The title should not be the raw key (unless translation service returns the key)
        expect(panel.iconClass).to.be.a('string');
        expect(panel.columnClass).to.be.a('string');
      }
    });

    it('should resolve panel items with proper URLs', async function () {
      fixture.config.brandingAware = () => ({
        homePanels: new Services.Navigation({
          configuration: {},
          log: fixture.log,
        } as NavigationInput).getDefaultHomePanelConfig(),
      });

      const resolvedPanels = await navigationFor(mockReq).resolveHomePanels();

      expect(resolvedPanels.panels.length).to.be.greaterThan(0);

      for (const panel of resolvedPanels.panels) {
        expect(panel.items).to.be.an('array');
        for (const item of panel.items) {
          expect(item.label).to.be.a('string');
          expect(item.href).to.be.a('string');
          // URLs should be prefixed with brand/portal path
          expect(item.href).to.include('/default/rdmp/');
        }
      }
    });

    it('should include Plan panel with RDMP items', async function () {
      fixture.config.brandingAware = () => ({
        homePanels: new Services.Navigation({
          configuration: {},
          log: fixture.log,
        } as NavigationInput).getDefaultHomePanelConfig(),
      });

      const resolvedPanels = await navigationFor(mockReq).resolveHomePanels();

      const planPanel = resolvedPanels.panels.find(p => p.id === 'plan');
      expect(planPanel).to.exist;
      expect(planPanel.items.length).to.be.greaterThan(0);

      // Should have create RDMP link
      const createRdmpItem = planPanel.items.find(item => item.href && item.href.includes('/record/rdmp/edit'));
      expect(createRdmpItem).to.exist;
    });

    it('should include Manage panel with data record items', async function () {
      fixture.config.brandingAware = () => ({
        homePanels: new Services.Navigation({
          configuration: {},
          log: fixture.log,
        } as NavigationInput).getDefaultHomePanelConfig(),
      });

      const resolvedPanels = await navigationFor(mockReq).resolveHomePanels();

      const managePanel = resolvedPanels.panels.find(p => p.id === 'manage');
      expect(managePanel).to.exist;
      expect(managePanel.items.length).to.be.greaterThan(0);

      // Should have create data record link
      const createDataRecordItem = managePanel.items.find(
        item => item.href && item.href.includes('/record/dataRecord/edit')
      );
      expect(createDataRecordItem).to.exist;
    });

    it('should include Publish panel with publication items', async function () {
      fixture.config.brandingAware = () => ({
        homePanels: new Services.Navigation({
          configuration: {},
          log: fixture.log,
        } as NavigationInput).getDefaultHomePanelConfig(),
      });

      const resolvedPanels = await navigationFor(mockReq).resolveHomePanels();

      const publishPanel = resolvedPanels.panels.find(p => p.id === 'publish');
      expect(publishPanel).to.exist;
      expect(publishPanel.items.length).to.be.greaterThan(0);

      // Should have create publication link
      const createPubItem = publishPanel.items.find(
        item => item.href && item.href.includes('/record/dataPublication/edit')
      );
      expect(createPubItem).to.exist;
    });

    it('should return empty panels on error', async function () {
      // Create a bad request that will cause an error
      const badReq = {
        params: {},
        session: {},
        path: null,
        isAuthenticated: () => {
          throw new Error('Test error');
        },
      };

      const resolvedPanels = await navigationFor(badReq).resolveHomePanels();

      expect(resolvedPanels).to.have.property('panels');
      expect(resolvedPanels.panels).to.be.an('array');
      expect(resolvedPanels.panels.length).to.equal(0);
    });

    it('should filter out panels when all items are hidden', async function () {
      fixture.config.brandingAware = () => ({
        homePanels: {
          panels: [
            {
              id: 'private',
              titleKey: 'private-panel',
              iconClass: 'fa fa-lock',
              items: [{ labelKey: 'private-item', href: '/private', requiresAuth: true }],
            },
          ],
        },
      });

      const req = {
        ...mockReq,
        isAuthenticated: () => false,
        user: null,
      };

      const resolvedPanels = await navigationFor(req).resolveHomePanels();

      expect(resolvedPanels.panels).to.have.length(0);
    });
  });

  describe('custom branding configuration', function () {
    it('should use custom home panel config from brandingAware', async function () {
      // Setup custom config
      const customConfig = {
        homePanels: {
          panels: [
            {
              id: 'custom',
              titleKey: 'custom-title',
              iconClass: 'fa fa-custom fa-3x',
              items: [{ labelKey: 'custom-item', href: '/custom/path' }],
            },
          ],
        },
      };

      fixture.config.brandingAware = () => customConfig;

      const resolvedPanels = await navigationFor(mockReq).resolveHomePanels();

      expect(resolvedPanels.panels.length).to.equal(1);
      expect(resolvedPanels.panels[0].id).to.equal('custom');
    });
  });

  describe('resolveAdminSidebar', function () {
    it('should resolve header, sections, and footer links with URL prefixing', async function () {
      translationMap['menu-admin'] = 'Admin';
      translationMap['admin-section'] = 'Admin Section';
      translationMap['admin-item'] = 'Admin Item';
      translationMap['help-link'] = 'Help';

      fixture.config.brandingAware = () => ({
        adminSidebar: {
          header: { titleKey: 'menu-admin', iconClass: 'fa fa-star' },
          sections: [
            {
              id: 'admin',
              titleKey: 'admin-section',
              requiredRoles: ['Admin'],
              items: [{ id: 'roles', labelKey: 'admin-item', href: '/admin/roles' }],
            },
          ],
          footerLinks: [{ id: 'help', labelKey: 'help-link', href: '/help' }],
        },
      });

      const adminRole = mockBrand.roles.find((role: any) => role.name === 'Admin') || mockBrand.roles[0];
      const req = {
        ...mockReq,
        user: { ...mockReq.user, roles: [adminRole] },
      };

      const resolvedSidebar = await navigationFor(req).resolveAdminSidebar();

      expect(resolvedSidebar.header.title).to.equal('Admin');
      expect(resolvedSidebar.sections).to.have.length(1);
      expect(resolvedSidebar.sections[0].items[0].href).to.equal('/default/rdmp/admin/roles');
      expect(resolvedSidebar.footerLinks[0].href).to.equal('/default/rdmp/help');
    });

    it('should filter sections based on roles and feature flags', async function () {
      fixture.config.appmode = { flags: { showSection: false } };
      fixture.config.brandingAware = () => ({
        adminSidebar: {
          header: { titleKey: 'menu-admin', iconClass: 'fa fa-cog' },
          sections: [
            {
              id: 'admin',
              titleKey: 'admin-section',
              requiredRoles: ['Admin'],
              items: [{ id: 'roles', labelKey: 'admin-item', href: '/admin/roles' }],
            },
            {
              id: 'flagged',
              titleKey: 'flagged-section',
              featureFlag: 'flags.showSection',
              items: [{ id: 'flagged', labelKey: 'flagged-item', href: '/flagged' }],
            },
          ],
          footerLinks: [],
        },
      });

      const researcherRole = mockBrand.roles.find((role: any) => role.name === 'Researcher') || mockBrand.roles[0];
      const req = {
        ...mockReq,
        user: { ...mockReq.user, roles: [researcherRole] },
      };

      const resolvedSidebar = await navigationFor(req).resolveAdminSidebar();

      expect(resolvedSidebar.sections).to.have.length(0);
    });
  });

  describe('Additional MenuService Tests', function () {
    describe('getDefaultMenuConfig', function () {
      it('should have authenticated home item in default config', function () {
        const defaultConfig = navigationFor().getDefaultMenuConfig();
        const homeAuth = defaultConfig.items.find((item: any) => item.id === 'home-auth');
        expect(homeAuth).to.exist;
        expect(homeAuth.labelKey).to.equal('menu-home');
        expect(homeAuth.href).to.equal('/researcher/home');
        expect(homeAuth.requiresAuth).to.equal(true);
      });
      it('should have anonymous home item in default config', function () {
        const defaultConfig = navigationFor().getDefaultMenuConfig();
        const homeAnon = defaultConfig.items.find((item: any) => item.id === 'home-anon');
        expect(homeAnon).to.exist;
        expect(homeAnon.labelKey).to.equal('menu-home');
        expect(homeAnon.href).to.equal('/home');
        expect(homeAnon.requiresAuth).to.equal(false);
        expect(homeAnon.hideWhenAuth).to.equal(true);
      });
      it('should have admin item with required roles', function () {
        const defaultConfig = navigationFor().getDefaultMenuConfig();
        const adminItem = defaultConfig.items.find((item: any) => item.id === 'admin');
        expect(adminItem).to.exist;
        expect(adminItem.requiredRoles).to.include('Admin');
        expect(adminItem.requiredRoles).to.include('Librarians');
      });
    });

    describe('resolveMenu', function () {
      it('should filter out anonymous-only items for authenticated user', async function () {
        const resolvedMenu = await navigationFor(mockReq).resolveMenu();
        // Home item for authenticated users should be present (researcher/home)
        const homeItems = resolvedMenu.items.filter(
          (item: any) => item.label === fixture.services.TranslationService.t('menu-home')
        );
        // Should only have authenticated home, not anonymous home
        homeItems.forEach((item: any) => {
          expect(item.href).to.not.equal('/default/rdmp/home');
        });
      });
      it('should show only anonymous items for unauthenticated user', async function () {
        // Create unauthenticated request
        const unauthReq = {
          ...mockReq,
          isAuthenticated: () => false,
          user: null,
        };
        const resolvedMenu = await navigationFor(unauthReq).resolveMenu();
        // Should have items (at minimum the anonymous home)
        expect(resolvedMenu.items.length).to.be.greaterThan(0);
        // Verify no items require authentication
        resolvedMenu.items.forEach((item: any) => {
          // Items shown to anonymous users should not have requiresAuth: true
          // (this is already filtered by the service, but we verify the result)
          expect(item.href).to.not.include('/researcher/home');
        });
      });
      it('should resolve URLs with brand/portal prefix', async function () {
        const resolvedMenu = await navigationFor(mockReq).resolveMenu();
        // Find home item
        const homeItem = resolvedMenu.items.find((item: any) => item.href && item.href.includes('/researcher/home'));
        expect(homeItem).to.exist;
        expect(homeItem.href).to.include('/default/rdmp');
      });
      it('should handle dropdown menus with children', async function () {
        fixture.config.brandingAware = () => ({
          menu: new Services.Navigation({
            configuration: {},
            log: fixture.log,
          } as NavigationInput).getDefaultMenuConfig(),
        });

        const resolvedMenu = await navigationFor(mockReq).resolveMenu();
        // Find an item with children (dropdown)
        const dropdownItem = resolvedMenu.items.find((item: any) => item.children && item.children.length > 0);
        // There should be at least one dropdown (Plan, Organisation, Manage, or Publish)
        expect(dropdownItem).to.exist;
        expect(dropdownItem.children).to.be.an('array');
        expect(dropdownItem.children.length).to.be.greaterThan(0);
      });
      it('should return empty menu on error', async function () {
        // Create a request that will cause an error
        const badReq = null;
        const resolvedMenu = await navigationFor(badReq).resolveMenu();
        expect(resolvedMenu).to.have.property('items');
        expect(resolvedMenu.items).to.be.an('array');
        expect(resolvedMenu).to.have.property('showSearch', true);
      });
      it('should use custom menu config from brandingAware when available', async function () {
        // Set up custom menu config via brandingAware
        const customMenuConfig = {
          items: [
            {
              id: 'custom-item',
              labelKey: 'menu-home',
              href: '/custom-path',
              requiresAuth: true,
            },
          ],
          showSearch: false,
        };
        fixture.config.brandingAware = (brandName: string) => ({
          menu: customMenuConfig,
        });
        const resolvedMenu = await navigationFor(mockReq).resolveMenu();
        expect(resolvedMenu.showSearch).to.equal(false);
        // Should have only the custom item
        expect(resolvedMenu.items.length).to.equal(1);
        expect(resolvedMenu.items[0].href).to.include('/custom-path');
      });
    });

    describe('active state computation', function () {
      it('should mark current path item as active', async function () {
        // Set path to match researcher home
        mockReq.path = '/default/rdmp/researcher/home';
        const resolvedMenu = await navigationFor(mockReq).resolveMenu();
        // Find home item - it should be marked as active
        const homeItem = resolvedMenu.items.find((item: any) => item.href && item.href.includes('/researcher/home'));
        expect(homeItem).to.exist;
        expect(homeItem.active).to.equal(true);
      });
      it('should bubble active state to parent dropdown', async function () {
        fixture.config.brandingAware = () => ({
          menu: new Services.Navigation({
            configuration: {},
            log: fixture.log,
          } as NavigationInput).getDefaultMenuConfig(),
        });

        // Set path to match a child item (e.g., dashboard/rdmp)
        mockReq.path = '/default/rdmp/dashboard/rdmp';
        const resolvedMenu = await navigationFor(mockReq).resolveMenu();
        // Find Plan dropdown - should be active because child is active
        const planDropdown = resolvedMenu.items.find(
          (item: any) =>
            item.children && item.children.some((child: any) => child.href && child.href.includes('/dashboard/rdmp'))
        );
        expect(planDropdown).to.exist;
        expect(planDropdown.active).to.equal(true);
      });
    });

    describe('external links', function () {
      it('should not prefix external URLs', async function () {
        const customMenuConfig = {
          items: [
            {
              id: 'external-link',
              labelKey: 'menu-home',
              href: 'https://example.com',
              requiresAuth: true,
              external: true,
            },
          ],
          showSearch: true,
        };
        fixture.config.brandingAware = (brandName: string) => ({
          menu: customMenuConfig,
        });
        const resolvedMenu = await navigationFor(mockReq).resolveMenu();
        expect(resolvedMenu.items[0].href).to.equal('https://example.com');
        expect(resolvedMenu.items[0].external).to.equal(true);
        expect(resolvedMenu.items[0].target).to.equal('_blank');
      });
    });
  });
});
