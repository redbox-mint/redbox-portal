import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import * as sinon from 'sinon';
import csvParser = require('csv-parser');
import { BrandingModel } from '../../src/model/storage/BrandingModel';
import { ReportModel } from '../../src/model/storage/ReportModel';
import { ReportFilterType, ReportSource } from '../../src/model/config/ReportConfig';
import express from 'express';
import { once } from 'node:events';
import { Services as ReportServices } from '../../src/queries/Reports';
import { createHttpCsrf } from '../../src/http/express/csrf';
import { createHttpPolicies } from '../../src/http/express/policies';
import { mountQueryReadRoutes, type QueryReadHttpInput } from '../../src/http/express/queryReads';
import { httpPolicyFixture } from '../helpers/httpPolicyFixture';
import { createSinonStubLogger } from '../logger.test';

interface RequestContext {
  session: { branding: string; portal?: string };
  params?: Record<string, string>;
  body?: Record<string, string>;
  rootContext?: string;
  expectedPath: string;
}

describe('ReportController CSV request context', () => {
  const defaultBrand = Object.assign(new BrandingModel(), { id: 'brand-default', name: 'default' });
  const secondBrand = Object.assign(new BrandingModel(), { id: 'brand-second', name: 'second-brand' });
  const title = 'Research, "quoted" & <literal>\nsecond line';
  const rawFilters = {
    dateObjectCreatedRange_fromDate: '2028-04-01T13:00:00.000Z',
    dateObjectCreatedRange_toDate: '2028-04-02T13:59:59.999Z',
    dateObjectModifiedRange_fromDate: '2028-06-15T10:15:30+10:00',
    dateObjectModifiedRange_toDate: '2028-06-16T00:00:00.123Z',
    title: 'literal & "quoted", <filter> + value',
  };
  const records = [
    { redboxOid: 'oid-1', metadata: { title }, date_object_created: '2028-06-15T00:00:00.000Z' },
    { redboxOid: 'oid-2', metadata: { title: '=SUM(1,2)' }, date_object_created: '2028-06-16T00:00:00.000Z' },
  ];
  const namedQueryConfig = { name: 'listRDMPRecords', collection: 'record' };

  function reportFor(brand: BrandingModel): ReportModel & { key: string; branding: string } {
    return {
      id: `${brand.id}-report`,
      key: `${brand.id}_rdmpRecords`,
      branding: brand.id,
      name: 'rdmpRecords',
      title: 'RDMP records',
      reportSource: ReportSource.database,
      databaseQuery: { queryName: 'listRDMPRecords' },
      solrQuery: null,
      filter: [
        {
          type: ReportFilterType.dateRange, paramName: 'dateObjectCreatedRange', property: '', messsage: 'Created',
          database: { fromProperty: 'dateCreatedFrom', toProperty: 'dateCreatedTo' },
        },
        {
          type: ReportFilterType.dateRange, paramName: 'dateObjectModifiedRange', property: '', messsage: 'Modified',
          database: { fromProperty: 'dateModifiedFrom', toProperty: 'dateModifiedTo' },
        },
        { type: ReportFilterType.text, paramName: 'title', property: 'metadata.title', messsage: 'Title', database: null },
      ],
      columns: [
        { label: 'Id', property: 'redboxOid', hide: false, template: '', exportTemplate: '' },
        { label: 'Title', property: 'metadata.title', hide: false, template: '{{metadata.title}}', exportTemplate: '' },
        {
          label: 'External URL', property: 'redboxOid', hide: true,
          template: '<a href="{{optTemplateData.brandingAndPortalUrl}}/record/view/{{redboxOid}}">View</a>',
          exportTemplate: '{{optTemplateData.brandingAndPortalUrl}}/record/view/{{redboxOid}}',
        },
        {
          label: 'Custom Created', property: 'date_object_created', hide: false,
          template: 'screen-only {{date_object_created}}',
          exportTemplate: 'preserved custom: {{date_object_created}}',
        },
      ],
    };
  }

  async function download(context: RequestContext, filters: Record<string, string> = rawFilters) {
    const scope = httpPolicyFixture();
    const brand = (context.params?.branding ?? context.session.branding) === secondBrand.name ? secondBrand : defaultBrand;
    const portal = context.params?.portal ?? context.session.portal ?? 'rdmp';
    const root = context.rootContext ? '/' + context.rootContext : '';
    scope.getBrand.resolves(brand);
    scope.authenticate.resolves({ ...scope.actor, username: 'csv-caller',
      roles: [{ id: 'role', name: 'Admin', brandId: brand.id }] });
    const findReport = sinon.stub().resolves(reportFor(brand));
    const getNamedQuery = sinon.stub().resolves(namedQueryConfig);
    const runNamedQuery = sinon.stub().resolves({ summary: { numFound: 2, start: 0, page: 1 }, records });
    const reports = new ReportServices.Reports({
      log: createSinonStubLogger(sinon), reports: { findByKey: findReport },
      namedQueries: { getNamedQueryConfig: getNamedQuery, performNamedQueryFromConfig: runNamedQuery },
      portalUrl: (params: { param(name: string): string }) =>
        'http://localhost:1500' + root + '/' + params.param('branding') + '/' + params.param('portal'),
    } as unknown as ConstructorParameters<typeof ReportServices.Reports>[0]);
    const csrf = createHttpCsrf({ origins: ['http://localhost:1500'], authenticateBearer: async () => false });
    const app = express();
    const router = express.Router();
    router.use((req, _res, next) => {
      Object.assign(req, { session: context.session, body: context.body, isAuthenticated: () => true });
      next();
    });
    mountQueryReadRoutes(router, {
      policies: createHttpPolicies({ ...scope.input, portals: [portal] }),
      policyConfiguration: { '*': ['noCache', 'brandingAndPortal', 'isWebServiceAuthenticated', 'brandActor', 'checkAuth'] },
      csrf: { protect: csrf.protect, apiProtect: csrf.apiProtect }, reports,
    } as unknown as QueryReadHttpInput);
    app.use(root || '/', router);
    const server = app.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const address = server.address();
      assert(address && typeof address !== 'string');
      const params = new URLSearchParams({ name: 'rdmpRecords', ...filters });
      const response = await fetch('http://127.0.0.1:' + address.port + root + '/' + brand.name + '/' + portal +
        '/admin/downloadReportCSV?' + params);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-disposition'), 'attachment; filename=rdmpRecords.csv');
      assert.equal(response.headers.get('content-type'), 'text/csv; charset=utf-8');
      const csv = await response.text();
      const resolved = getNamedQuery.firstCall.args[0];
      assert.equal(resolved.id, brand.id);
      assert.equal(resolved.name, brand.name);
      const caller = runNamedQuery.firstCall.args[5];
      assert.equal(caller.username, 'csv-caller');
      assert.equal(caller.id, scope.actor.id);
      const rows: Record<string, string>[] = [];
      for await (const row of Readable.from([csv]).pipe(csvParser())) rows.push(row);

      sinon.assert.calledOnceWithExactly(findReport, `${brand.id}_rdmpRecords`);
      sinon.assert.calledOnceWithExactly(getNamedQuery, resolved, 'listRDMPRecords');
      sinon.assert.calledOnceWithExactly(runNamedQuery, namedQueryConfig, {
        dateCreatedFrom: filters.dateObjectCreatedRange_fromDate,
        dateCreatedTo: filters.dateObjectCreatedRange_toDate,
        dateModifiedFrom: filters.dateObjectModifiedRange_fromDate,
        dateModifiedTo: filters.dateObjectModifiedRange_toDate,
        title: filters.title,
      }, resolved, 0, 1000000000, caller);
      assert.deepEqual(rows, [
        {
          Id: 'oid-1', Title: title, 'External URL': `http://localhost:1500${context.expectedPath}/record/view/oid-1`,
          'Custom Created': 'preserved custom: 2028-06-15T00:00:00.000Z',
        },
        {
          Id: 'oid-2', Title: "'=SUM(1,2)", 'External URL': `http://localhost:1500${context.expectedPath}/record/view/oid-2`,
          'Custom Created': 'preserved custom: 2028-06-16T00:00:00.000Z',
        },
      ]);
      assert.ok(csv.startsWith('Id,Title,External URL,Custom Created\n'));
      assert.ok(csv.includes('"Research, ""quoted"" & <literal>\nsecond line"'));
      assert.ok(!csv.includes('&amp;'));
      assert.ok(!csv.includes('<a href='));

      assert.equal(response.headers.get('cache-control'), 'no-store, no-cache, must-revalidate, proxy-revalidate');
    } finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  }

  it('uses the nondefault route brand and portal, including root context, ahead of body/session values', async () => {
    await download({
      session: { branding: 'second-brand', portal: 'session-portal' },
      params: { branding: 'second-brand', portal: 'second-portal' },
      body: { branding: 'default', portal: 'body-portal' },
      rootContext: 'portal-root', expectedPath: '/portal-root/second-brand/second-portal',
    });
  });

  it('preserves nondefault brand and portal from the session when route/body values are absent', async () => {
    await download({
      session: { branding: 'second-brand', portal: 'session-portal' },
      expectedPath: '/second-brand/session-portal',
    });
  });

  it('retains explicit default-brand/default-portal CSV links, raw filters, headers and text escaping', async () => {
    await download({
      session: { branding: 'default', portal: 'rdmp' }, params: { branding: 'default', portal: 'rdmp' },
      expectedPath: '/default/rdmp',
    });
  });

  it('retains the configured default portal and omitted filter values', async () => {
    await download({ session: { branding: 'default' }, expectedPath: '/default/rdmp' }, {});
  });
});
