const { portalFixture: fixture } = require('../../helpers/portalFixture.cjs');
import { fixtureRemove, fixtureRow, fixtureCreate } from '../../helpers/persistenceFixtures';
import supertest from 'supertest';
import { csrf } from '../../helpers/csrf';

describe('ReportsService report configuration integration', function () {
  const mutableReportName = 'report-config-integration';
  const solrReportName = 'report-config-integration-solr';

  let brand: any;

  const cleanupReports = async () => {
    if (!brand) {
      return;
    }
    await fixtureRemove('RBReport', {
      branding: brand.id,
      name: [mutableReportName, solrReportName],
    });
  };

  const createConfig = (overrides: Record<string, unknown> = {}) => ({
    name: mutableReportName,
    title: 'Integration report config',
    reportSource: 'database',
    databaseQuery: { queryName: 'listRDMPRecords' },
    solrQuery: null,
    filter: [
      {
        type: 'date-range',
        paramName: 'modified',
        message: 'Modified range',
        property: 'dateModified',
        database: {
          fromProperty: 'dateModifiedAfter',
          toProperty: 'dateModifiedBefore',
        },
      },
      {
        type: 'text',
        paramName: 'title',
        message: 'Title',
        property: 'title',
      },
    ],
    columns: [
      { label: 'Title', property: 'title' },
      { label: 'Date Modified', property: 'dateModified' },
    ],
    ...overrides,
  });

  before(async function () {
    brand = fixture.services.BrandingService.getBrand('default');
    await cleanupReports();
  });

  afterEach(async function () {
    await cleanupReports();
  });

  it('creates, reads, lists, updates, and deletes mutable database report configs in RBReport', async function () {
    const created = await fixture.services.ReportsService.createConfig(brand, createConfig());

    expect(created).to.include({
      name: mutableReportName,
      title: 'Integration report config',
      reportSource: 'database',
      readOnly: false,
      canEdit: true,
      canDelete: true,
      canPreview: true,
    });

    const persisted = await fixtureRow('RBReport', { key: `${brand.id}_${mutableReportName}` });
    expect(persisted).to.exist;
    expect(persisted).to.include({
      name: mutableReportName,
      title: 'Integration report config',
      branding: brand.id,
      reportSource: 'database',
    });
    expect(persisted.databaseQuery).to.deep.equal({ queryName: 'listRDMPRecords' });
    expect(persisted.columns).to.deep.equal([
      { label: 'Title', property: 'title', hide: false, exportTemplate: '', template: '', multivalue: false },
      {
        label: 'Date Modified',
        property: 'dateModified',
        hide: false,
        exportTemplate: '',
        template: '',
        multivalue: false,
      },
    ]);

    const fetched = await fixture.services.ReportsService.getConfig(brand, mutableReportName);
    expect(fetched).to.include({ name: mutableReportName, title: 'Integration report config' });

    const listed = await fixture.services.ReportsService.listConfigs(brand);
    expect(listed.map((report: any) => report.name)).to.include(mutableReportName);

    const updated = await fixture.services.ReportsService.updateConfig(
      brand,
      mutableReportName,
      createConfig({
        title: 'Updated integration report config',
        columns: [{ label: 'Record OID', property: 'oid' }],
      })
    );
    expect(updated).to.include({ name: mutableReportName, title: 'Updated integration report config' });
    expect(updated.columns).to.deep.equal([
      { label: 'Record OID', property: 'oid', hide: false, exportTemplate: '', template: '', multivalue: false },
    ]);

    const persistedUpdate = await fixtureRow('RBReport', { key: `${brand.id}_${mutableReportName}` });
    expect(persistedUpdate.title).to.equal('Updated integration report config');
    expect(persistedUpdate.columns).to.deep.equal([
      { label: 'Record OID', property: 'oid', hide: false, exportTemplate: '', template: '', multivalue: false },
    ]);

    const deleted = await fixture.services.ReportsService.deleteConfig(brand, mutableReportName);
    expect(deleted).to.deep.equal({ deleted: true });
    expect(await fixtureRow('RBReport', { key: `${brand.id}_${mutableReportName}` })).to.not.exist;
  });

  it('previews a draft database report through the named-query execution path', async function () {
    const agent = supertest.agent(fixture.server);
    const loginCsrf = await csrf(agent);
    await agent
      .post('/user/login_local')
      .set('X-CSRF-Token', loginCsrf)
      .set('X-Source', 'jsclient')
      .send({ username: 'admin', password: 'rbadmin', branding: 'default', portal: 'rdmp' })
      .expect(200);

    const previewCsrf = await csrf(agent);
    const { body: result } = await agent
      .post('/default/rdmp/admin/report-config/preview')
      .set('X-Source', 'jsclient')
      .set('X-CSRF-Token', previewCsrf)
      .query({
        modified_fromDate: '2000-01-01T00:00:00.000Z',
        modified_toDate: '2999-12-31T23:59:59.999Z',
        title: '',
      })
      .send(createConfig())
      .expect(200);

    expect(result).to.include({ success: true });
    expect(result.total).to.be.a('number');
    expect(result.records).to.be.an('array');
  });

  it('rejects invalid configs before writing to RBReport', async function () {
    try {
      await fixture.services.ReportsService.createConfig(brand, createConfig({ name: 'not url safe' }));
      expect.fail('Expected invalid name to throw');
    } catch (error: any) {
      expect(error.status).to.equal(400);
    }

    try {
      await fixture.services.ReportsService.createConfig(
        brand,
        createConfig({ databaseQuery: { queryName: 'does-not-exist' } })
      );
      expect.fail('Expected missing named query to throw');
    } catch (error: any) {
      expect(error.status).to.equal(400);
      expect(error.message).to.include("Named query 'does-not-exist' not found");
    }

    expect(await fixtureRow('RBReport', { key: `${brand.id}_${mutableReportName}` })).to.not.exist;
  });

  it('keeps solr report configs read-only for mutation APIs', async function () {
    await fixtureCreate('RBReport', {
      name: solrReportName,
      key: `${brand.id}_${solrReportName}`,
      branding: brand.id,
      title: 'Read-only solr integration report',
      reportSource: 'solr',
      solrQuery: { baseQuery: 'q=*:*', searchCore: 'record' },
      databaseQuery: null,
      filter: [],
      columns: [{ label: 'Title', property: 'title' }],
    });

    const report = await fixture.services.ReportsService.getConfig(brand, solrReportName);
    expect(report).to.include({
      name: solrReportName,
      readOnly: true,
      canEdit: false,
      canDelete: false,
      canPreview: false,
    });

    try {
      await fixture.services.ReportsService.updateConfig(brand, solrReportName, createConfig({ name: solrReportName }));
      expect.fail('Expected solr update to throw');
    } catch (error: any) {
      expect(error.status).to.equal(403);
    }

    try {
      await fixture.services.ReportsService.deleteConfig(brand, solrReportName);
      expect.fail('Expected solr delete to throw');
    } catch (error: any) {
      expect(error.status).to.equal(403);
    }

    expect(await fixtureRow('RBReport', { key: `${brand.id}_${solrReportName}` })).to.exist;
  });
});
