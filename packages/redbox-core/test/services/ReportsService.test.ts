import { queryFixture, queryOwner } from './NamedQueryFixture';
import { repositoryFixtures } from '../helpers/repositoryFixtures';
import assert from 'node:assert/strict';
import { createSinonStubLogger } from '../logger.test';

let expect: Chai.ExpectStatic;
import('chai').then(mod => (expect = mod.expect));
import * as sinon from 'sinon';
import { createQueryObject } from './testHelper';
import { of } from 'rxjs';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DateTime } from 'luxon';
import { Readable } from 'node:stream';
import csvParser = require('csv-parser');

const fx = queryFixture();

describe('ReportsService', function () {
  let owner: any;
  let ReportsService: any;
  let namedQueries: { resolveBrandScope: sinon.SinonStub; getNamedQueryConfig: sinon.SinonStub; performNamedQueryFromConfig: sinon.SinonStub };
  let mockReport: any;

  beforeEach(function () {
    owner = queryOwner({
      config: {
        appPath: '/app',
        search: {
          serviceName: 'solrsearchservice',
        },
      },
      log: createSinonStubLogger(sinon),
      services: {
        solrsearchservice: {
          searchAdvanced: sinon.stub().resolves({ response: { docs: [] } }),
        },
      },
    });

    mockReport = {
      find: sinon.stub().returns(createQueryObject([])),
      findOne: sinon.stub().returns(createQueryObject(null)),
      create: sinon.stub().returns(createQueryObject({ id: 'report-1' })),
      updateOne: sinon.stub().returns({
        set: sinon.stub().resolves({
          id: 'report-1',
          name: 'database-report',
          title: 'Updated Database Report',
          reportSource: 'database',
          databaseQuery: { queryName: 'testQuery' },
          solrQuery: null,
          filter: [],
          columns: [{ label: 'Title', property: 'title' }],
        }),
      }),
      destroyOne: sinon.stub().resolves({ id: 'report-1' }),
    };

    fx.setup(owner);
    repositoryFixtures.RBReport = mockReport;
    fx.bindings.BrandingService = {
      getFullPath: sinon.stub().returns('http://portal'),
    };
    namedQueries = {
      getNamedQueryConfig: sinon.stub().resolves({ collectionName: 'record', mongoQuery: {}, queryParams: {}, resultObjectMapping: {} }),
      resolveBrandScope: sinon.stub().returns({}),
      performNamedQueryFromConfig: sinon.stub().resolves({
        summary: { numFound: 1, start: 0, page: 1 },
        records: [{ title: 'Record 1', id: '1' }],
      }),
    };
    Object.assign(fx.bindings, { NamedQueryService: namedQueries });

    const { Services } = require('../../src/services/ReportsService');
    ReportsService = new Services.Reports(fx.reports);
    const { Services: EditorServices } = require('../../src/services/NamedQueryEditorService');
    Reflect.set(fx.bindings, 'NamedQueryEditorService', new EditorServices.NamedQueryEditor(fx.editor));
    ReportsService.searchService = owner.services.solrsearchservice;
  });

  afterEach(function () {
    fx.cleanup();
    delete repositoryFixtures.RBReport;
    delete fx.bindings.BrandingService;
    delete fx.bindings.NamedQueryService;
    Reflect.deleteProperty(fx.bindings, 'NamedQueryEditorService');
    sinon.restore();
  });

  for (const value of [undefined, '', null, '2026-01-02']) {
    it(`preserves report adapter output for text and date filters: ${JSON.stringify(value)}`, function () {
      const param = sinon.stub().returns(value);
      const params = ReportsService.buildNamedQueryParamMap({ param }, {
        filter: [
          { type: 'text', paramName: 'term' },
          { type: 'date-range', paramName: 'dates', database: { fromProperty: 'from', toProperty: 'to' } }
        ]
      });
      expect(param.args).to.deep.equal([['term'], ['dates_fromDate'], ['dates_toDate']]);
      expect(params).to.deep.equal({ term: value, from: value, to: value });
      for (const key of ['term', 'from', 'to']) expect(Object.hasOwn(params, key)).to.equal(true);
    });
  }

  describe('bootstrapData', function () {
    const stubFileOps = (fileOps: any) => sinon.stub(ReportsService, 'getBootstrapFileOps').returns(fileOps);

    it('should create a report from a file when it is absent from the DB', async function () {
      const defBrand = { id: 'brand-1' };
      stubFileOps({
        readdir: sinon.stub().resolves([{ name: 'test-report.json', isFile: () => true }]),
        readFile: sinon.stub().resolves(
          JSON.stringify({
            title: 'Test Report',
            reportSource: 'database',
            databaseQuery: { queryName: 'testQuery' },
            filter: [],
            columns: [
              { label: 'Title', property: 'title' },
              { label: 'ID', property: 'id' },
            ],
          })
        ),
      });
      mockReport.findOne.resolves(null);
      const createStub = sinon.stub(ReportsService, 'create').returns(of({ id: 'report-1' }));

      await ReportsService.bootstrapData(defBrand);

      expect(createStub.calledOnce).to.be.true;
      expect(createStub.firstCall.args[0]).to.equal(defBrand);
      expect(createStub.firstCall.args[1]).to.equal('test-report');
    });

    it('should skip a report that already exists in the DB', async function () {
      const defBrand = { id: 'brand-1' };
      stubFileOps({
        readdir: sinon.stub().resolves([{ name: 'test-report.json', isFile: () => true }]),
        readFile: sinon.stub().resolves(
          JSON.stringify({
            title: 'Test Report',
            reportSource: 'database',
            databaseQuery: { queryName: 'testQuery' },
            filter: [],
            columns: [
              { label: 'Title', property: 'title' },
              { label: 'ID', property: 'id' },
            ],
          })
        ),
      });
      mockReport.findOne.resolves({ id: 'existing', key: 'brand-1_test-report' });
      const createStub = sinon.stub(ReportsService, 'create').returns(of({ id: 'report-1' }));

      await ReportsService.bootstrapData(defBrand);

      expect(createStub.called).to.be.false;
    });

    it('repairs an unchanged stock RDMP report through bootstrap, guarded against concurrent edits', async function () {
      const definition = JSON.parse(readFileSync(resolve(__dirname, '../../../../bootstrap-data/reports/rdmpRecords.json'), 'utf8'));
      stubFileOps({ readdir: sinon.stub().resolves([{ name: 'rdmpRecords.json', isFile: () => true }]),
        readFile: sinon.stub().resolves(JSON.stringify(definition)) });
      const existing = { ...definition, name: 'rdmpRecords', key: 'brand-1_rdmpRecords', updatedAt: new Date('2026-01-01'),
        columns: definition.columns.map((column: { property: string }) => column.property === 'lastSaveDate' ? { ...column, property: 'dateModified' } : column) };
      mockReport.findOne.resolves(existing);
      await ReportsService.bootstrapData({ id: 'brand-1' });
      sinon.assert.calledOnceWithExactly(mockReport.updateOne, { key: existing.key, updatedAt: existing.updatedAt });
      sinon.assert.calledOnceWithExactly(mockReport.updateOne.firstCall.returnValue.set, { columns: definition.columns });
      expect(existing.columns.find((column: { label: string }) => column.label === 'Date Modified').property).to.equal('dateModified');
      mockReport.updateOne.resetHistory();
      mockReport.findOne.resolves({ ...existing, columns: definition.columns });
      await ReportsService.bootstrapData({ id: 'brand-1' });
      sinon.assert.notCalled(mockReport.updateOne);
    });

    for (const customisation of ['title', 'column', 'filter', 'query']) {
      it(`preserves a customized stock RDMP report (${customisation})`, async function () {
        const definition = JSON.parse(readFileSync(resolve(__dirname, '../../../../bootstrap-data/reports/rdmpRecords.json'), 'utf8'));
        stubFileOps({ readdir: sinon.stub().resolves([{ name: 'rdmpRecords.json', isFile: () => true }]),
          readFile: sinon.stub().resolves(JSON.stringify(definition)) });
        const existing = { ...definition, name: 'rdmpRecords', key: 'brand-1_rdmpRecords', updatedAt: new Date(),
          columns: definition.columns.map((column: { property: string }) => column.property === 'lastSaveDate' ? { ...column, property: 'dateModified' } : column) };
        if (customisation === 'title') existing.title = 'Custom report';
        if (customisation === 'column') existing.columns[0].label = 'Custom column';
        if (customisation === 'filter') existing.filter = [];
        if (customisation === 'query') existing.databaseQuery = { queryName: 'customQuery' };
        mockReport.findOne.resolves(existing);
        await ReportsService.bootstrapData({ id: 'brand-1' });
        sinon.assert.notCalled(mockReport.updateOne);
      });
    }

    it('should be a no-op when the bootstrap data directory is missing', async function () {
      const defBrand = { id: 'brand-1' };
      const enoent = Object.assign(new Error('not found'), { code: 'ENOENT' });
      stubFileOps({
        readdir: sinon.stub().rejects(enoent),
        readFile: sinon.stub(),
      });
      const createStub = sinon.stub(ReportsService, 'create').returns(of({ id: 'report-1' }));

      await ReportsService.bootstrapData(defBrand);

      expect(createStub.called).to.be.false;
    });
  });

  describe('create', function () {
    it('should create report model', function (done) {
      const brand = { id: 'brand-1' };
      const config = {
        title: 'New Report',
        reportSource: 'solr',
        solrQuery: {},
        databaseQuery: {},
        columns: [],
        filter: [],
      };

      ReportsService.create(brand, 'new-report', config).subscribe({
        next: (res: any) => {
          expect(mockReport.create.called).to.be.true;
          done();
        },
        error: done,
      });
    });
  });

  describe('report config management', function () {
    const brand = { id: 'brand-1' };
    const databaseConfig = {
      name: 'database-report',
      title: 'Database Report',
      reportSource: 'database',
      databaseQuery: { queryName: 'testQuery' },
      solrQuery: null,
      filter: [
        {
          type: 'date-range',
          paramName: 'dateRange',
          message: 'Date range',
          property: '',
          database: { fromProperty: 'dateFrom', toProperty: 'dateTo' },
        },
        {
          type: 'text',
          paramName: 'title',
          message: 'Title',
          property: 'title',
        },
      ],
      columns: [{ label: 'Title', property: 'title' }],
    };

    it('should list normalized report configurations with read-only flags', async function () {
      mockReport.find.returns(
        createQueryObject([
          {
            name: 'database-report',
            title: 'Database Report',
            reportSource: 'database',
            databaseQuery: { queryName: 'testQuery' },
            filter: [],
            columns: [],
          },
          {
            name: 'solr-report',
            title: 'Solr Report',
            reportSource: 'solr',
            solrQuery: { baseQuery: 'q=*:*', searchCore: 'core1' },
            filter: [],
            columns: [],
          },
        ])
      );

      const result = await ReportsService.listConfigs(brand);

      expect(result).to.have.length(2);
      expect(result[0]).to.include({
        name: 'database-report',
        readOnly: false,
        canEdit: true,
        canDelete: true,
        canPreview: true,
      });
      expect(result[1]).to.include({
        name: 'solr-report',
        readOnly: true,
        canEdit: false,
        canDelete: false,
        canPreview: false,
      });
      expect(result[1].readOnlyReason).to.equal('Solr reports are read-only in this version');
    });

    it('does not write normalized optional properties during a no-op report save', async function () {
      const existing = { ...databaseConfig, name: 'scu-rdmps',
        filter: [{ type: 'text', paramName: 'title', message: 'Filter by title' }],
        columns: [{ label: 'Title', property: 'title', customHookOption: 'retain' }],
      };
      mockReport.findOne.returns(createQueryObject(existing));
      const draft = await ReportsService.getConfig(brand, existing.name);
      const result = await ReportsService.updateConfig(brand, existing.name, draft);
      expect(result).to.deep.equal(draft);
      expect(mockReport.updateOne.called).to.be.false;
      expect(existing.columns[0]).not.to.have.property('hide');
      expect(existing.filter[0]).not.to.have.property('database');
    });

    it('should normalize the legacy filter message typo', async function () {
      mockReport.find.returns(
        createQueryObject([
          {
            name: 'database-report',
            title: 'Database Report',
            reportSource: 'database',
            databaseQuery: { queryName: 'testQuery' },
            filter: [{ type: 'text', paramName: 'title', property: 'title', messsage: 'Legacy title' }],
            columns: [],
          },
        ])
      );

      const result = await ReportsService.listConfigs(brand);

      expect(result[0].filter[0].message).to.equal('Legacy title');
    });

    it('should create a database report configuration after validating the named query', async function () {
      mockReport.findOne.returns(createQueryObject(null));
      mockReport.create.returns(
        createQueryObject({
          id: 'report-1',
          ...databaseConfig,
        })
      );

      const result = await ReportsService.createConfig(brand, databaseConfig);

      expect(namedQueries.getNamedQueryConfig.calledWith(brand, 'testQuery')).to.be.true;
      expect(mockReport.create.calledOnce).to.be.true;
      expect(mockReport.create.firstCall.args[0]).to.deep.include({
        name: 'database-report',
        branding: 'brand-1',
        title: 'Database Report',
        reportSource: 'database',
      });
      expect(result).to.include({ name: 'database-report', title: 'Database Report', readOnly: false });
    });

    it('should reject duplicate report configuration names', async function () {
      mockReport.findOne.returns(createQueryObject({ id: 'existing-report', ...databaseConfig }));

      try {
        await ReportsService.createConfig(brand, databaseConfig);
        expect.fail('Expected duplicate create to throw');
      } catch (error: any) {
        expect(error.status).to.equal(409);
      }
    });

    it('preserves legacy saves with invalid templates, unknown columns and stale parameter bindings', async function () {
      const legacy = {
        ...databaseConfig,
        filter: [{ type: 'date-range', paramName: 'dates', property: '', message: '',
          database: { fromProperty: 'deletedParameter', toProperty: 'dateCreated' } }],
        columns: [{ label: 'Hook output', property: 'metadata.hookOutput', template: '{{#each missing}}', exportTemplate: '{{broken' }],
      };
      const before = JSON.stringify(legacy);
      mockReport.create.returns(createQueryObject({ id: 'legacy', ...legacy }));
      await ReportsService.createConfig(brand, legacy);
      mockReport.findOne.returns(createQueryObject({ id: 'legacy', ...legacy }));
      await ReportsService.updateConfig(brand, legacy.name, { ...legacy, title: 'Updated legacy report' });
      expect(mockReport.create.firstCall.args[0].columns[0]).to.deep.include(legacy.columns[0]);
      expect(mockReport.updateOne.lastCall.returnValue.set.firstCall.args[0].filter).to.deep.equal(legacy.filter);
      expect(JSON.stringify(legacy)).to.equal(before);
    });

    it('should validate required fields and named query existence before persisting', async function () {
      namedQueries.getNamedQueryConfig.resolves(null);

      try {
        await ReportsService.createConfig(brand, { ...databaseConfig, databaseQuery: { queryName: 'missingQuery' } });
        expect.fail('Expected missing named query to throw');
      } catch (error: any) {
        expect(error.status).to.equal(400);
        expect(error.message).to.include("Named query 'missingQuery' not found");
      }

      expect(mockReport.create.called).to.be.false;
    });

    it('should update an existing database report and preserve the route name', async function () {
      mockReport.findOne.returns(
        createQueryObject({
          id: 'report-1',
          ...databaseConfig,
        })
      );

      const result = await ReportsService.updateConfig(brand, 'database-report', {
        ...databaseConfig,
        title: 'Updated Database Report',
      });

      expect(mockReport.updateOne.calledWith({ key: 'brand-1_database-report' })).to.be.true;
      expect(mockReport.updateOne.firstCall.returnValue.set.calledOnce).to.be.true;
      expect(result).to.include({ name: 'database-report', title: 'Updated Database Report', readOnly: false });
    });

    it('should return not found before validating a missing report update body', async function () {
      namedQueries.getNamedQueryConfig.resolves(null);

      try {
        await ReportsService.updateConfig(brand, 'missing-report', {
          ...databaseConfig,
          databaseQuery: { queryName: 'missingQuery' },
        });
        expect.fail('Expected missing report to throw');
      } catch (error: any) {
        expect(error.status).to.equal(404);
        expect(error.message).to.equal("Report 'missing-report' not found");
      }

      expect(namedQueries.getNamedQueryConfig.called).to.be.false;
      expect(mockReport.updateOne.called).to.be.false;
    });

    it('should reject attempts to rename an existing report', async function () {
      mockReport.findOne.returns(
        createQueryObject({
          id: 'report-1',
          ...databaseConfig,
        })
      );

      try {
        await ReportsService.updateConfig(brand, 'database-report', { ...databaseConfig, name: 'renamed-report' });
        expect.fail('Expected rename to throw');
      } catch (error: any) {
        expect(error.status).to.equal(400);
        expect(error.message).to.equal('Report name cannot be changed');
      }
    });

    it('should reject modification and deletion of solr reports', async function () {
      mockReport.findOne.returns(
        createQueryObject({
          id: 'report-1',
          name: 'solr-report',
          title: 'Solr Report',
          reportSource: 'solr',
          solrQuery: { baseQuery: 'q=*:*', searchCore: 'core1' },
          filter: [],
          columns: [],
        })
      );

      try {
        await ReportsService.updateConfig(brand, 'solr-report', { ...databaseConfig, name: 'solr-report' });
        expect.fail('Expected solr update to throw');
      } catch (error: any) {
        expect(error.status).to.equal(403);
      }

      try {
        await ReportsService.deleteConfig(brand, 'solr-report');
        expect.fail('Expected solr delete to throw');
      } catch (error: any) {
        expect(error.status).to.equal(403);
      }
    });

    it('should delete an existing mutable report', async function () {
      mockReport.findOne.returns(
        createQueryObject({
          id: 'report-1',
          ...databaseConfig,
        })
      );

      const result = await ReportsService.deleteConfig(brand, 'database-report');

      expect(mockReport.destroyOne.calledWith({ key: 'brand-1_database-report' })).to.be.true;
      expect(result).to.deep.equal({ deleted: true });
    });

    it('should preview a draft database report using mapped filter parameters', async function () {
      const req = {
        param: sinon.stub(),
      };
      req.param.withArgs('dateRange_fromDate').returns('2024-01-01T00:00:00.000Z');
      req.param.withArgs('dateRange_toDate').returns('2024-01-31T23:59:59.999Z');
      req.param.withArgs('title').returns('Test title');

      const result = await ReportsService.previewConfig(brand, databaseConfig, req, { portal: 'rdmp', caller: { brand, user: { username: 'author' } } });

      expect(namedQueries.performNamedQueryFromConfig.calledOnce).to.be.true;
      expect(namedQueries.performNamedQueryFromConfig.firstCall.args[1]).to.deep.equal({
        dateFrom: '2024-01-01T00:00:00.000Z',
        dateTo: '2024-01-31T23:59:59.999Z',
        title: 'Test title',
      });
      expect(namedQueries.performNamedQueryFromConfig.firstCall.args[3]).to.equal(0);
      expect(namedQueries.performNamedQueryFromConfig.firstCall.args[4]).to.equal(100);
      expect(result.success).to.equal(true);
      expect(result.records).to.deep.equal([{ title: 'Record 1', id: '1' }]);
    });
  });

  describe('get', function () {
    it('should find report by key', async function () {
      const brand = { id: 'brand-1' };
      mockReport.findOne.returns(createQueryObject({ id: 'report-1' }));

      const result = await ReportsService.get(brand, 'report-name');

      expect(mockReport.findOne.calledWith({ key: 'brand-1_report-name' })).to.be.true;
      expect(result).to.deep.equal({ id: 'report-1' });
    });
  });

  describe('GraphQL report version and caller guards', () => {
    const report = { name: 'graphql-report', title: 'GraphQL report', reportSource: 'database', databaseQuery: { queryName: 'graphql' }, columns: [], filter: [], solrQuery: null };
    const brand = { id: 'brand-1' };
    beforeEach(() => {
      namedQueries.getNamedQueryConfig.resolves({ source: 'graphql', graphql: { document: 'query { records }', variables: {}, resultPath: [] } });
      mockReport.findOne.returns(createQueryObject(report));
    });
    it('rejects unversioned definitions before create, update or preview', async () => {
      for (const operation of [() => ReportsService.createConfig(brand, report), () => ReportsService.updateConfig(brand, report.name, report), () => ReportsService.previewConfig(brand, report, { param: sinon.stub() })])
        await assert.rejects(operation, /REPORT_QUERY_CHANGED/);
      expect(namedQueries.performNamedQueryFromConfig.called).to.equal(false);
    });
    it('requires a trusted caller before rows or CSV execution', async () => {
      for (const operation of [() => ReportsService.getResults(brand, report.name, { param: sinon.stub() }), () => ReportsService.getCSVResult(brand, report.name, { param: sinon.stub() })])
        await assert.rejects(operation, /GRAPHQL_CONTEXT_REQUIRED/);
      expect(namedQueries.performNamedQueryFromConfig.called).to.equal(false);
    });
  });

  describe('getResults', function () {
    it('should get results from database', async function () {
      const brand = { id: 'brand-1' };
      const req = { param: sinon.stub() };

      const reportModel = {
        reportSource: 'database',
        databaseQuery: { queryName: 'testQuery' },
        columns: [],
      };
      mockReport.findOne.returns(createQueryObject(reportModel));

      const result = await ReportsService.getResults(brand, 'report-1', req, 0, 10, { username: 'caller' });
      expect(namedQueries.performNamedQueryFromConfig.firstCall.args[5]).to.deep.equal({ username: 'caller' });

      expect(namedQueries.performNamedQueryFromConfig.called).to.be.true;
      expect(result.total).to.equal(1);
      expect(result.records).to.have.length(1);
    });

    it('should get results from solr', async function () {
      const brand = { id: 'brand-1' };
      const req = {
        param: sinon.stub().callsFake((name: string) => (name === 'title' ? 'research & data' : undefined)),
      };

      const reportModel = {
        reportSource: 'solr',
        solrQuery: { baseQuery: 'q=*:*', searchCore: 'core1' },
        columns: [],
        filter: [{ type: 'text', paramName: 'title', property: 'metadata_title' }],
      };
      mockReport.findOne.returns(createQueryObject(reportModel));

      owner.services.solrsearchservice.searchAdvanced.resolves({
        response: { numFound: 5, start: 0, docs: [{}, {}, {}, {}, {}] },
      });

      const result = await ReportsService.getResults(brand, 'report-1', req);

      expect(owner.services.solrsearchservice.searchAdvanced.called).to.be.true;
      const params = owner.services.solrsearchservice.searchAdvanced.firstCall.args[2] as URLSearchParams;
      expect(params.getAll('fq')).to.deep.equal(['metaMetadata_brandId:brand-1', 'metadata_title:research & data*']);
      expect(result.total).to.equal(5);
      expect(result.records).to.have.length(5);
    });
  });

  describe('getCSVResult', function() {
    it('round-trips templated text through CSV while retaining formula protection and HTML escaping', async function() {
      const special = 'A "quoted", café & <study>\nsecond line';
      const template = '{{title}}';
      mockReport.findOne.returns(createQueryObject({
        reportSource: 'database',
        databaseQuery: { queryName: 'testQuery' },
        columns: [{ label: 'Title', property: 'title', exportTemplate: template }]
      }));
      namedQueries.performNamedQueryFromConfig = sinon.stub().resolves({
        summary: { numFound: 2, start: 0, page: 1 },
        records: [{ title: special }, { title: '=SUM(1,2)' }]
      });
      const escaped = 'A &quot;quoted&quot;, café &amp; &lt;study&gt;\nsecond line';
      expect(ReportsService.runTemplate({ title: special }, { template })).to.equal(escaped);

      const csv = await ReportsService.getCSVResult({ id: 'brand-1' }, 'report-1', { param: sinon.stub() });
      const rows: Record<string, string>[] = [];
      await new Promise<void>((resolve, reject) => {
        Readable.from([csv]).pipe(csvParser())
          .on('data', (row: Record<string, string>) => rows.push(row))
          .on('end', resolve).on('error', reject);
      });
      expect(rows).to.deep.equal([{ Title: special }, { Title: "'=SUM(1,2)" }]);
      expect(ReportsService.runTemplate({ title: special }, { template })).to.equal(escaped);
      // Also protect the opposite compilation order from leaking CSV options.
      const otherTemplate = '{{title}}!';
      expect(ReportsService.getDataRows({ columns: [{ label: 'Title', property: 'title', template: otherTemplate }] }, [{ title: special }], {}))
        .to.deep.equal([[special + '!']]);
      expect(ReportsService.runTemplate({ title: special }, { template: otherTemplate })).to.equal(escaped + '!');
    });

    it('should return CSV string', async function() {
      const brand = { id: 'brand-1' };
      const req = { param: sinon.stub() };

      const reportModel = {
        reportSource: 'database',
        databaseQuery: { queryName: 'testQuery' },
        columns: [
          { label: 'Title', property: 'title' },
          { label: 'ID', property: 'id' },
        ],
      };
      mockReport.findOne.returns(createQueryObject(reportModel));

      const result = await ReportsService.getCSVResult(brand, 'report-1', req, 0, 10, { username: 'caller' });
      expect(namedQueries.performNamedQueryFromConfig.firstCall.args[5]).to.deep.equal({ username: 'caller' });

      expect(result).to.be.a('string');
      expect(result).to.include('Title,ID');
      expect(result).to.include('Record 1,1');
    });
  });

  describe('runTemplate', function () {
    it('should run handlebars template', function () {
      const data = { name: 'World' };
      const config = { template: 'Hello {{name}}' };

      const result = ReportsService.runTemplate(data, config);

      expect(result).to.equal('Hello World');
    });

    it('should return JSON object if json=true', function () {
      const data = { name: 'World' };
      const config = { template: '{"message": "Hello {{name}}"}', json: true };

      const result = ReportsService.runTemplate(data, config);

      expect(result).to.deep.equal({ message: 'Hello World' });
    });
  });

  describe('getDataRows', function () {
    it('should extract data rows based on columns', function () {
      const report = {
        columns: [
          { label: 'Title', property: 'title' },
          { label: 'Count', property: 'stats.count' },
        ],
      };
      const data = [
        { title: 'A', stats: { count: 1 } },
        { title: 'B', stats: { count: 2 } },
      ];

      const result = ReportsService.getDataRows(report, data, {});

      expect(result).to.have.length(2);
      expect(result[0]).to.deep.equal(['A', 1]);
      expect(result[1]).to.deep.equal(['B', 2]);
    });
  });

  describe('extractReportTemplates', function () {
    it('should extract templates from report columns', async function () {
      const brand = { id: 'brand-1', name: 'default' };
      const reportData = {
        name: 'testReport',
        columns: [
          { label: 'Name', property: 'name', template: '{{name}}' },
          { label: 'Link', property: 'url', template: '<a href="{{url}}">Link</a>', exportTemplate: '{{url}}' },
        ],
      };

      mockReport.findOne.resolves(reportData);

      const result = await ReportsService.extractReportTemplates(brand, 'testReport');

      expect(result).to.be.an('array');
      expect(result.length).to.be.greaterThan(0);
    });

    it('should return empty array for non-existent report', async function () {
      const brand = { id: 'brand-1', name: 'default' };

      mockReport.findOne.resolves(null);

      const result = await ReportsService.extractReportTemplates(brand, 'nonexistent');

      expect(result).to.be.an('array').that.is.empty;
    });
  });

  describe('Handlebars Helpers', function() {
    it('uses the explicit Sydney zone in exported rows while preserving text and source values', function() {
      const template = '{{formatDate date_object_modified "dd/MM/yyyy hh:mm a" "Australia/Sydney"}}';
      const report = { columns: [
        { label: 'Modified', property: 'date_object_modified', template },
        { label: 'Title', property: 'title' }
      ] };
      const data = [
        { date_object_modified: '2028-01-01T00:01:00.000Z', title: 'A & B <research>, "quoted"' },
        { date_object_modified: '2028-07-01T00:01:00.000Z', title: 'July' }
      ];
      const before = JSON.stringify(data);

      expect(ReportsService.getDataRows(report, data, {})).to.deep.equal([
        ['01/01/2028 11:01 AM', 'A & B <research>, "quoted"'],
        ['01/07/2028 10:01 AM', 'July']
      ]);
      expect(JSON.stringify(data)).to.equal(before);
    });

    it('should support shared helpers like formatDate', function() {
      const report = {
        columns: [
          {
            label: 'Date Modified',
            property: 'date_object_modified',
            template: '{{formatDate date_object_modified "dd/MM/yyyy hh:mm a"}}',
          },
        ],
      };

      const data = [
        {
          id: 1,
          date_object_modified: '2023-05-18T01:30:00+10:00',
        },
      ];

      const result = ReportsService.getDataRows(report, data, {});

      const expectedModified = DateTime.fromISO('2023-05-18T01:30:00+10:00').toFormat('dd/MM/yyyy hh:mm a');
      expect(result[0][0]).to.equal(expectedModified);
    });
  });

  describe('exports', function () {
    it('should export all public methods', function () {
      const exported = ReportsService;

      expect(exported).to.have.property('bootstrapData');
      expect(exported).to.have.property('create');
      expect(exported).to.have.property('findAllReportsForBrand');
      expect(exported).to.have.property('get');
      expect(exported).to.have.property('getResults');
      expect(exported).to.have.property('getCSVResult');
      expect(exported).to.have.property('getReportDto');
      expect(exported).to.have.property('listConfigs');
      expect(exported).to.have.property('getConfig');
      expect(exported).to.have.property('createConfig');
      expect(exported).to.have.property('updateConfig');
      expect(exported).to.have.property('deleteConfig');
      expect(exported).to.have.property('previewConfig');
      expect(exported).to.have.property('extractReportTemplates');
    });
  });
});
