import { adminDashboard as defaults } from '../src/config/adminDashboard.config';
import * as fs from 'fs';
import * as path from 'path';
const ejs = require('ejs');
let expect: Chai.ExpectStatic;

describe('Admin lookup dashboard template', () => {
  before(async () => { expect = (await import('chai')).expect; });
  const filename = path.resolve(__dirname, '../../../views/default/rdmp/dashboard.ejs');
  const template = fs.readFileSync(filename, 'utf8');
  const header = fs.readFileSync(path.resolve(__dirname, '../../../views/default/default/admin/layout/page-header.ejs'), 'utf8');
  const translations = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../language-defaults/en/translation.json'), 'utf8'));
  const TranslationService = { t: (key: string) => translations[key] || key };
  const render = (locals: object = {}, query: object = {}) => ejs.render(template, {
    req: { query }, recordType: 'party', packageType: 'party', dashboardType: 'standard', adminDashboard: true, adminDashboardOptions: defaults.party, adminDashboardTitleKey: defaults.party.titleKey, TranslationService,
    BrandingService: { getBrandAndPortalPath: () => '/custom/rdmp', getRootContext: () => '', hasActiveCustomTypeface: () => false, getBrandNameFromReq: () => 'custom' },
    CacheService: { getNgAppFileHash: () => '' },
    // Exercise the real shared header; the shell's navigation has separate tests.
    include: (name: string, data: object) => name.endsWith('page-header.ejs') ? ejs.render(header, { TranslationService, ...data }) : `<div data-shell="${name}"></div>`,
    ...locals,
  });

  for (const recordType of ['party', 'activity', 'funding']) {
    it(`renders ${recordType} in the shared shell without leaking Party actions`, () => {
      const options = defaults[recordType];
      const html = render({ recordType, packageType: recordType, adminDashboardOptions: options, adminDashboardTitleKey: options.titleKey || `${recordType}-name-plural` });
      expect(html).to.contain('rb-admin-page-header').and.contain('rb-admin-crumbs');
      expect(html).to.contain(`recordType="${recordType}" packageType="${recordType}"`);
      expect(html).to.contain('adminDashboard="true"');
      expect(html.includes('returnTo=parties')).to.equal(!!options.addAction);
      expect(html.includes('/admin/parties?import=csv')).to.equal(!!options.importAction);
      expect(html).not.to.contain('fonts.googleapis.com');
      expect(html).to.contain(`<h1>${translations[options.titleKey || recordType + '-name-plural']}</h1>`);
      if (!options.descriptionKey) expect(html).not.to.contain(translations['admin-parties-description']);
    });
  }

  for (const showAdd of [true, false]) {
    for (const showImport of [true, false]) {
      it(`renders independent actions Add=${showAdd}, Import=${showImport}`, () => {
        const html = render({ adminDashboardOptions: { ...defaults.party, showAdd, showImport } });
        expect(html.includes('/record/party/edit?returnTo=parties')).to.equal(showAdd);
        expect(html.includes('/admin/parties?import=csv')).to.equal(showImport);
      });
    }
  }

  it('preserves the Party import view and back link only when Import is enabled', () => {
    const html = render({}, { import: 'csv' });
    expect(html).to.contain('adminImportComponent="party-csv-import"').and.contain('href="/custom/rdmp/admin/parties"');
    expect(html).not.to.contain('returnTo=parties');
    expect(render({ adminDashboardOptions: { ...defaults.party, showImport: false } }, { import: 'csv' })).to.contain('adminImportComponent=""');
    expect(render({ recordType: 'funding', adminDashboardOptions: defaults.funding }, { import: 'csv' })).to.contain('adminImportComponent=""');
  });

  it('renders configured actions for an arbitrary record type without workflow assumptions', () => {
    const html = render({ recordType: 'customLookup', adminDashboardTitleKey: 'Custom lookup', adminDashboardOptions: {
      addAction: { labelKey: 'Create lookup', path: '/record/customLookup/edit' },
      importAction: { labelKey: 'Import lookup', path: '/dashboard/customLookup?import=csv', component: 'party-csv-import', backLabelKey: 'Back', backPath: '/dashboard/customLookup' },
    } });
    expect(html).to.contain('href="/custom/rdmp/record/customLookup/edit"');
    expect(html).to.contain('href="/custom/rdmp/dashboard/customLookup?import=csv"');
    expect(html).not.to.contain('/admin/parties');
  });

  it('preserves the resolved package, dashboard type and title in the admin view', () => {
    const html = render({ recordType: 'activity', packageType: 'custom-package', dashboardType: 'workspace',
      adminDashboardTitleKey: 'Custom title', adminDashboardOptions: defaults.activity });
    expect(html).to.contain('recordType="activity" packageType="custom-package" dashboardType="workspace"');
    expect(html).to.contain('<h1>Custom title</h1>');
  });

  it('keeps the public dashboard outside the admin shell', () => {
    const html = render({ adminDashboard: false, recordType: 'rdmp', packageType: 'rdmp', titleLabel: 'Plans' });
    expect(html).to.contain('class="default-page"').and.contain('fonts.googleapis.com');
    expect(html).not.to.contain('rb-admin-page-header').and.not.to.contain('adminDashboard="true"');
  });
});
