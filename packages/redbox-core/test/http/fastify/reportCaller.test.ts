import assert from 'node:assert/strict';
import { downloadCSV, queryReadFailure } from '../../../src/http/actions/queryReads.js';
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
