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
    req: { query }, recordType: 'party', adminDashboard: true, TranslationService,
    BrandingService: { getBrandAndPortalPath: () => '/custom/rdmp', getRootContext: () => '', hasActiveCustomTypeface: () => false, getBrandNameFromReq: () => 'custom' },
    CacheService: { getNgAppFileHash: () => '' },
    // Exercise the real shared header; the shell's navigation has separate tests.
    include: (name: string, data: object) => name.endsWith('page-header.ejs') ? ejs.render(header, { TranslationService, ...data }) : `<div data-shell="${name}"></div>`,
    ...locals,
  });

  for (const recordType of ['party', 'activity', 'funding']) {
    it(`renders ${recordType} in the shared shell without leaking Party actions`, () => {
      const html = render({ recordType });
      expect(html).to.contain('rb-admin-page-header').and.contain('rb-admin-crumbs');
      expect(html).to.contain(`recordType="${recordType}" packageType="${recordType}"`);
      expect(html).to.contain('adminDashboard="true"');
      expect(html.includes('returnTo=parties')).to.equal(recordType === 'party');
      expect(html.includes('/admin/parties?import=csv')).to.equal(recordType === 'party');
      expect(html).not.to.contain('fonts.googleapis.com');
      expect(html).to.contain(`<h1>${recordType === 'party' ? 'Parties' : translations[recordType + '-name-plural']}</h1>`);
      if (recordType !== 'party') expect(html).not.to.contain(translations['admin-parties-description']);
    });
  }

  for (const showAdd of [true, false]) {
    for (const showImport of [true, false]) {
      it(`renders independent actions Add=${showAdd}, Import=${showImport}`, () => {
        const html = render({ dashboardShowAdd: showAdd, dashboardShowImport: showImport });
        expect(html.includes('/record/party/edit?returnTo=parties')).to.equal(showAdd);
        expect(html.includes('/admin/parties?import=csv')).to.equal(showImport);
      });
    }
  }

  it('preserves the Party import view and back link only when Import is enabled', () => {
    const html = render({}, { import: 'csv' });
    expect(html).to.contain('adminPartyImport="true"').and.contain('href="/custom/rdmp/admin/parties"');
    expect(html).not.to.contain('returnTo=parties');
    expect(render({ dashboardShowImport: false }, { import: 'csv' })).to.contain('adminPartyImport="false"');
    expect(render({ recordType: 'funding' }, { import: 'csv' })).to.contain('adminPartyImport="false"');
  });

  it('keeps the public dashboard outside the admin shell', () => {
    const html = render({ adminDashboard: false, recordType: 'rdmp', packageType: 'rdmp', titleLabel: 'Plans' });
    expect(html).to.contain('class="default-page"').and.contain('fonts.googleapis.com');
    expect(html).not.to.contain('rb-admin-page-header').and.not.to.contain('adminDashboard="true"');
  });
});
