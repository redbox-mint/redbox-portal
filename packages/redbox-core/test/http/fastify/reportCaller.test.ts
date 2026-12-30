import assert from 'node:assert/strict';
import sinon from 'sinon';
import { previewReportConfigRoute } from '../../../src/api-routes/groups/reports.js';
import { validateApiRouteRequest } from '../../../src/api-routes/validation.js';
import { NamedQueryEditor } from '../../../src/queries/NamedQueryEditor.js';
import { Services as Reports } from '../../../src/queries/Reports.js';
import { assist, downloadCSV, queryReadFailure } from '../../../src/http/actions/queryReads.js';
import { GraphqlReportError } from '../../../src/services/reports/graphql.js';
import type { ReferenceRequest } from '../../../src/http/actions/reference.js';

describe('GraphQL report download', () => {
  const params = { name: 'example' };
  const body = { user: { username: 'other' }, roles: [{ name: 'Admin' }], portal: 'another' };
  const request: ReferenceRequest = {
    context: {
      brand: { id: 'one', name: 'default' },
      actor: { id: 'viewer', username: 'viewer', roles: [{ id: 'reader', brandId: 'one', name: 'Researcher' }] },
      portal: 'rdmp',
    },
    params,
    body,
    query: {},
  };
  const valid = { params, body, query: {}, files: {} };

  it('uses server-resolved identity and portal for CSV reads', async () => {
    const result = await downloadCSV(
      {
        reports: {
          async getCSVResult(brand, name, parameters, _start, _rows, _user, caller) {
            assert.equal(caller?.user.username, 'viewer');
            assert.equal(caller?.portal, 'rdmp');
            assert.equal(caller?.brand.id, brand.id);
            assert.deepEqual(
              caller?.roles.map(role => Reflect.get(role, 'id')),
              ['reader']
            );
            assert.equal(parameters.param('portal'), 'rdmp');
            assert.equal(name, 'example');
            return 'row';
          },
        },
      },
      request,
      valid
    );
    assert.equal(result.status, 200);
    assert.match(result.headers['Content-Disposition'], /example.csv/);
  });

  it('returns the limit error without attaching a partial CSV', async () => {
    const result = await downloadCSV(
      {
        reports: {
          async getCSVResult() {
            throw new GraphqlReportError('REPORT_EXPORT_ROW_LIMIT', 413);
          },
        },
      },
      request,
      valid
    ).catch(error => queryReadFailure(request, error, true, true));
    assert.equal(result.status, 413);
    assert.equal(result.headers['Content-Disposition'], undefined);
    assert.deepEqual(result.body, { status: false, message: 'REPORT_EXPORT_ROW_LIMIT' });
  });
});

describe('unsaved report preview filters', () => {
  async function preview(query: Record<string, unknown>) {
    const request: ReferenceRequest = {
      context: {
        brand: { id: 'one', name: 'default' },
        actor: { id: 'admin', username: 'admin', roles: [{ id: 'admin', brandId: 'one', name: 'Admin' }] },
        portal: 'rdmp',
      },
      params: { branding: 'default', portal: 'rdmp' },
      query,
      body: {
        name: 'draft',
        title: 'Report title',
        reportSource: 'database',
        databaseQuery: { queryName: 'listRDMPRecords' },
        filter: [{ type: 'text', paramName: 'title' }],
        columns: [{ label: 'Title', property: 'title' }],
        canEdit: true,
        owner: 'body-owner',
        changed_fromDate: '2026-01-02',
        portal: 'body-portal',
      },
    };
    const valid = validateApiRouteRequest(request, previewReportConfigRoute);
    assert(valid.valid);
    const reports = sinon.createStubInstance(Reports.Reports);
    await assist({ editor: sinon.createStubInstance(NamedQueryEditor), reports }, request, valid, 'previewConfig');
    assert.equal(reports.previewConfig.callCount, 1);
    const [, config, parameters] = reports.previewConfig.firstCall.args;
    assert.equal(config.title, 'Report title');
    return parameters;
  }

  it('uses query filters independently from the draft title and other configuration fields', async () => {
    const filters = await preview({ title: 'Owned record', name: 'query-name', columns: 'query-columns' });
    assert.equal(filters.param('title'), 'Owned record');
    assert.equal(filters.param('name'), 'query-name');
    assert.equal(filters.param('columns'), 'query-columns');
    assert.equal(filters.param('canEdit'), undefined);
    assert.equal(filters.param('databaseQuery'), undefined);
    assert.equal((await preview({})).param('title'), undefined);
  });

  it('keeps path and custom body filters ahead of query values', async () => {
    const filters = await preview({ owner: 'query-owner', portal: 'query-portal' });
    assert.equal(filters.param('portal'), 'rdmp');
    assert.equal(filters.param('owner'), 'body-owner');
    assert.equal(filters.param('changed_fromDate'), '2026-01-02');
  });

  it('rejects structured title filters even when the draft has a scalar title', async () => {
    const filters = await preview({ title: ['one', 'two'] });
    assert.throws(() => filters.param('title'), /Invalid parameter: title/);
  });
});
