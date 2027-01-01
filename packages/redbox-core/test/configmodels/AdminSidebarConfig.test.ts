let expect: Chai.ExpectStatic;
import('chai').then(mod => (expect = mod.expect));
import {
  AdminSidebarConfig,
  DEFAULT_ADMIN_SIDEBAR_CONFIG,
  ADMIN_SIDEBAR_CONFIG_SCHEMA,
} from '../../src/configmodels/AdminSidebarConfig.js';
import { brandingConfigurationDefaults } from '../../src/config/brandingConfigurationDefaults.config.js';

describe('AdminSidebarConfig', function () {
  it('should have default empty sections', function () {
    const config = new AdminSidebarConfig();
    expect(config.sections).to.be.an('array').that.is.empty;
  });

  it('should have getFieldOrder', function () {
    const order = AdminSidebarConfig.getFieldOrder();
    expect(order).to.deep.equal(['header', 'sections', 'footerLinks']);
  });

  it('should have default config export', function () {
    expect(DEFAULT_ADMIN_SIDEBAR_CONFIG.sections).to.be.an('array');
    expect(DEFAULT_ADMIN_SIDEBAR_CONFIG.sections.length).to.be.greaterThan(0);
  });

  it('should export schema', function () {
    expect(ADMIN_SIDEBAR_CONFIG_SCHEMA).to.have.property('type', 'object');
  });

  it('shares canonical sections with branding and includes email and form management', function () {
    const sidebar = brandingConfigurationDefaults.adminSidebar!;
    expect(sidebar).to.deep.equal(DEFAULT_ADMIN_SIDEBAR_CONFIG);
    expect(sidebar.sections.map(section => section.id)).to.deep.equal([
      'records',
      'people',
      'site',
      'lookups',
      'integrations',
      'developer',
    ]);
    const integrations = sidebar.sections.find(section => section.id === 'integrations')!;
    expect(integrations.requiredRoles).to.deep.equal(['Admin', 'Librarians']);
    expect(integrations.items.find(item => item.id === 'mcp-connect')).to.deep.include({
      href: '/admin/mcp',
      requiredRoles: ['Admin', 'Librarians'],
    });
    for (const item of integrations.items.filter(item => item.id !== 'mcp-connect')) {
      expect(item.requiredRoles).to.deep.equal(['Admin']);
    }
    const site = sidebar.sections.find(section => section.id === 'site')!;
    expect(site.items.map(item => item.href)).to.include.members(['/admin/form-config', '/admin/email-templates']);
  });

  it('should expose SIEM in the effective branding sidebar after the sidebar editor', function () {
    const navigation = brandingConfigurationDefaults.adminSidebar!.sections.find(section => section.id === 'site');
    const sidebarEditorIndex = navigation!.items.findIndex(item => item.id === 'adminsidebar');
    const contractSiem = DEFAULT_ADMIN_SIDEBAR_CONFIG.sections
      .flatMap(section => section.items)
      .find(item => item.id === 'siem');

    expect(navigation!.requiredRoles).to.deep.equal(['Admin']);
    expect(sidebarEditorIndex).to.be.at.least(0);
    expect(navigation!.items[sidebarEditorIndex + 1]).to.deep.equal(contractSiem);
    expect(contractSiem).to.deep.equal({ id: 'siem', labelKey: 'menu-siemconfiguration', href: '/admin/siem' });
    expect(navigation!.items.filter(item => item.id === 'siem')).to.have.length(1);
  });
});
