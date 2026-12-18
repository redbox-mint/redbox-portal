import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import { executeNamedQueryRoute, previewReportConfigRoute, validateReportConfigRoute } from '../../src/api-routes/groups/reports';
import { mountQueryReadRoutes, queryReadRoutes, type QueryReadHttpInput } from '../../src/http/express/queryReads';
import { httpRouteFixture } from '../helpers/httpRouteFixture';
import { GraphqlNamedQueryExecutionError } from '../../src/services/named-query/graphql-execution';
import { GraphqlNamedQueryValidationError } from '../../src/services/named-query/graphql-validation';
import { GraphqlNamedQueryInputError } from '../../src/services/named-query/graphql-input';
import { GraphqlReportError } from '../../src/services/reports/graphql';
import { NamedQueryParameterError } from '../../src/queries/namedQueryParameters';
import { NamedQueryAssistanceError } from '../../src/utilities/NamedQueryPreview';
import { FieldDescriptionError } from '../../src/services/FieldDescriptionsService';

const concrete = (path: string) => path.replace(':branding', 'default').replace(':portal', 'portal').replace(/:\w+/g, 'example');

async function readFixture() {
  const queries = { getNamedQueryConfig: sinon.stub(), performNamedQueryFromConfig: sinon.stub().resolves({ records: [] }) };
  const reports = { validateConfig: sinon.stub(), previewConfig: sinon.stub(), getResults: sinon.stub(), getCSVResult: sinon.stub() };
  let authenticated = true;
  const f = await httpRouteFixture((router, input) => {
    router.use((req, _res, next) => {
      Object.assign(req, { isAuthenticated: () => authenticated });
      next();
    });
    mountQueryReadRoutes(router, {
      ...input, queries, reports, graphqlReportError: GraphqlReportError, fieldDescriptionError: FieldDescriptionError,
      queryErrors: { execution: GraphqlNamedQueryExecutionError, validation: GraphqlNamedQueryValidationError }
    } as unknown as QueryReadHttpInput);
  });
  return { ...f, queries, reports, revoke: () => { authenticated = false; } };
}

const execute = concrete(executeNamedQueryRoute.path) + '?queryName=sample';
describe('Express query owner contracts', () => {
  it('delegates GraphQL paging with scoped identity and keeps database bounds', async () => {
    const f = await readFixture();
    try {
      const run = f.queries.performNamedQueryFromConfig;
      f.queries.getNamedQueryConfig.resolves({ source: 'graphql' });
      for (const [suffix, offset, size] of [['', 0, 25], ['&start=3&rows=140', 3, 140], ['&rows=0', 0, 0]] as const) {
        assert.equal((await f.request(execute + suffix)).status, 200);
        const args = run.lastCall.args;
        assert.deepEqual(args.slice(3, 5), [offset, size]);
        assert.equal(args[7].brand.id, f.brand.id);
        assert.equal(args[7].user.id, f.actor.id);
        assert.deepEqual(args[7].roles, args[5].roles);
        assert.ok(args[7].portal);
      }
      f.revoke();
      f.queries.getNamedQueryConfig.resolves({ source: 'database' });
      assert.equal((await f.request(execute)).status, 200);
      assert.deepEqual(run.lastCall.args.slice(3, 5), [0, 10]);
      assert.equal(run.lastCall.args[7], undefined);
      assert.equal((await f.request(execute + '&rows=101')).status, 400);
      assert.equal(run.callCount, 4);
    } finally { await f.close(); }
  });

  for (const version of ['1.0', '2.0']) {
    const headers = { 'x-redbox-api-version': version };
    it('keeps safe execution and report refusals in ' + version, async () => {
      const f = await readFixture();
      try {
        f.queries.getNamedQueryConfig.resolves({ source: 'graphql' });
        for (const [error, status] of [
          [new GraphqlNamedQueryExecutionError('UNAVAILABLE', 503), 503],
          [new GraphqlNamedQueryValidationError([]), 422],
          [new GraphqlNamedQueryInputError('field'), 400],
          [new NamedQueryParameterError('hidden'), 400],
          [Object.assign(new Error('hidden'), { status: 403 }), 500]
        ] as const) {
          f.queries.performNamedQueryFromConfig.rejects(error);
          const response = await f.request(execute, { headers });
          assert.equal(response.status, status);
          assert.ok(!response.text.includes('hidden'));
          if (status !== 500) assert.equal(version === '2.0' ? response.body.errors[0].code : response.body.message,
            'code' in error ? error.code : 'invalid-query-params');
        }
        for (const [action, owner] of [['getResults', f.reports.getResults], ['downloadCSV', f.reports.getCSVResult]] as const) {
          owner.rejects(new GraphqlReportError('REPORT_REFUSED', 422));
          const route = queryReadRoutes.find(r => r.action === action)!;
          const response = await f.request(concrete(route.path) + '?name=sample', { headers });
          assert.equal(response.status, 422);
          assert.equal(version === '2.0' ? response.body.errors[0].code : response.body.message, 'REPORT_REFUSED');
          assert.equal(owner.firstCall.args[6].user.id, f.actor.id);
          const invalid = new GraphqlNamedQueryInputError('field');
          owner.rejects(invalid);
          const legacy = await f.request(concrete(route.path) + '?name=sample', { headers });
          assert.equal(legacy.status, 200);
          assert.deepEqual(version === '2.0' ? legacy.body.data : legacy.body, { status: false, message: invalid.code });
        }
      } finally { await f.close(); }
    });

    it('bounds UTF-8 assistance and preserves preview parameter ownership in ' + version, async () => {
      const f = await readFixture();
      try {
        const body = { name: 'sample', title: 'Sample', reportSource: 'database', marker: 'body' };
        for (const [route, owner] of [[previewReportConfigRoute, f.reports.previewConfig], [validateReportConfigRoute, f.reports.validateConfig]] as const) {
          const request = () => f.request(concrete(route.path) + '?marker=query', { method: 'POST', headers, body });
          for (const bareControl of [false, true]) {
            for (const delta of [-1, 0, 1]) {
              const target = 524288 + delta;
              const value = 'é' + 'a'.repeat(target - 4 - (bareControl ? 0 : 9));
              const bytes = Buffer.byteLength(JSON.stringify({ data: value }), 'utf8');
              assert.equal(bytes, target + (bareControl ? 9 : 0));
              assert.equal(Buffer.byteLength(JSON.stringify(value), 'utf8'), bytes - 9);
              owner.resolves(value);
              const response = await request();
              assert.equal(response.status, bytes > 524288 ? 413 : 200);
              assert.match(response.headers.get('cache-control') ?? '', /no-store/);
              if (bytes <= 524288) {
                assert.equal(version === '2.0' ? response.body.data : response.body, value);
              } else {
                assert.ok(response.text.length < 1024);
                assert.equal(version === '2.0' ? response.body.errors[0].code : response.body.message, 'RESPONSE_LIMIT');
                if (version === '2.0') assert.equal(response.body.errors[0].status, '413');
              }
            }
          }
          for (const [error, status] of [[new NamedQueryAssistanceError('RESPONSE_LIMIT', 413), 413],
            [new FieldDescriptionError('FORBIDDEN'), 403], [new GraphqlNamedQueryInputError('field'), 422],
            [new Error('hidden'), 500]] as const) {
            owner.rejects(error);
            const response = await request();
            assert.equal(response.status, status);
            assert.ok(!response.text.includes('hidden'));
            if ('code' in error) assert.equal(version === '2.0' ? response.body.errors[0].code : response.body.message, error.code);
          }
        }
        const preview = f.reports.previewConfig;
        assert.equal(preview.firstCall.args[2].param('marker'), 'query');
        assert.equal(preview.firstCall.args[3].graphqlCaller.user.id, f.actor.id);
        const browser = queryReadRoutes.find(r => r.action === previewReportConfigRoute.action && r.controller !== previewReportConfigRoute.controller)!;
        const oversized = 'é'.repeat(262144);
        preview.resolves(oversized);
        const response = await f.request(concrete(browser.path) + '?marker=query', { method: 'POST', headers, body });
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        assert.equal(version === '2.0' ? response.body.data : response.body, oversized);
        assert.equal(preview.lastCall.args[1].marker, 'body');
        assert.equal(preview.lastCall.args[2].param('marker'), 'query');
      } finally { await f.close(); }
    });
  }
});
