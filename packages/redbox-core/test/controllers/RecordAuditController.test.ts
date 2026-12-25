import assert from 'node:assert/strict';
import express from 'express';
import * as sinon from 'sinon';
import { FieldDescriptionError } from '../../src/queries/FieldDescriptions';
import { Services as Reports } from '../../src/queries/Reports';
import { GraphqlNamedQueryExecutionError } from '../../src/services/named-query/owned-execution';
import { GraphqlNamedQueryValidationError } from '../../src/services/named-query/owned-validation';
import { GraphqlReportError } from '../../src/services/reports/owned';
import { RecordAuditViews } from '../../src/queries/RecordAuditViews';
import { mountQueryReadRoutes, type QueryReadHttpInput } from '../../src/http/express/queryReads';
import { createHttpPolicies } from '../../src/http/express/policies';
import { httpRouteFixture } from '../helpers/httpRouteFixture';
import { httpPolicyFixture } from '../helpers/httpPolicyFixture';
import { httpPagesFixture } from '../helpers/httpPagesFixture';

describe('Record audit admission, links and integration scope', () => {
  async function fixture(mount = '', branding = 'default', portal = 'portal') {
    const policy = httpPolicyFixture();
    policy.getBrand.resolves({ ...policy.brand, name: branding });
    policy.authenticate.resolves({ ...policy.actor, roles: [{ id: 'admin', brandId: policy.brand.id, name: 'Admin' }] });
    const getMeta = sinon.stub().resolves({
      redboxOid: 'oid-1', metaMetadata: { type: 'dataset', brandId: policy.brand.id }, metadata: {},
    });
    const getRecordAudit = sinon.stub().resolves([]);
    const summary = sinon.stub().resolves([]);
    const traces = sinon.stub().resolves({ total: 0, rows: [] });
    const role = sinon.stub().returns({ id: 'site-reviewer' });
    const recordType = sinon.stub().resolves({ integrationStatus: { roles: ['Reviewer'], action: 'export' } });
    const audit = new RecordAuditViews({
      records: { getMeta, getRecordAudit, getResolvedPermissionsSummary: sinon.stub() },
      forms: { getFormByName: sinon.stub() },
      compareRecords: sinon.stub().returns([]),
      integrations: { getAuditLog: sinon.stub(), getTraceAuditLog: traces, getStatusSummaryWithOutcomes: summary },
      role, recordType, configuration: () => ({}), figshareStatus: async () => null, canView: async () => true,
    });
    const f = await httpRouteFixture((router, input) => {
      const target = express.Router();
      const policies = createHttpPolicies({ ...policy.input, portals: [portal] });
      const unexpected = (): never => assert.fail('Unexpected non-audit query');
      const routes: QueryReadHttpInput = {
        ...input, policies, audit,
        queryErrors: { validation: GraphqlNamedQueryValidationError, execution: GraphqlNamedQueryExecutionError },
        graphqlReportError: GraphqlReportError,
        fieldDescriptionError: FieldDescriptionError,
        reportConfigError: Reports.ReportConfigServiceError,
        explorerSources: unexpected,
        queries: {
          list: unexpected, getSupportedCollections: unexpected, getNamedQueryConfig: unexpected,
          performNamedQueryFromConfig: unexpected, getUsage: unexpected,
        },
        reports: {
          get: unexpected, getReportDto: unexpected, getResults: unexpected, getCSVResult: unexpected,
          listConfigs: unexpected, getConfig: unexpected, previewConfig: unexpected, validateConfig: unexpected,
        },
        harvest: {
          listRuns: unexpected, getRun: unexpected, runExists: unexpected, listRunEvents: unexpected,
          getStatistics: unexpected, listRunChunks: unexpected,
        },
        siem: { queryEvents: unexpected, getDeliveryStatus: unexpected },
        siemConfig: unexpected,
        search: { searchFuzzy: unexpected },
        recordTypes: { get: unexpected },
        returnFields: [],
      };
      mountQueryReadRoutes(target, routes);
      router.use(mount || '/', target);
    });
    return { ...f, policy, getMeta, getRecordAudit, summary, traces, role, recordType };
  }

  it('rejects a dispatched blank audit page identifier before reading metadata', async () => {
    const load = sinon.stub();
    const f = await httpPagesFixture(input => { input.loadRecord = load; });
    try {
      assert.equal((await f.request('/default/portal/record/viewAudit/%20')).status, 400);
      sinon.assert.notCalled(load);
    } finally {
      await f.close();
    }
  });

  for (const { rootContext, expectedPrefix } of [
    { rootContext: '', expectedPrefix: '' },
    { rootContext: '/', expectedPrefix: '' },
    { rootContext: 'research', expectedPrefix: '/research' },
    { rootContext: '/research/', expectedPrefix: '/research' },
    { rootContext: 'research/portal/', expectedPrefix: '/research/portal' },
    { rootContext: '/research/portal', expectedPrefix: '/research/portal' },
  ]) {
    it(`serializes the raw audit URL with configured root ${JSON.stringify(rootContext)}`, async () => {
      // Express consumes a normalized mount. Assert on the URL emitted by the actual route.
      const mount = '/' + rootContext.split('/').filter(Boolean).join('/');
      const f = await fixture(mount, 'test-brand_2', 'data_portal-2');
      try {
        const oid = 'ark:/123/a b?query#fragment%2F/\u00e9';
        f.getMeta.resolves({ redboxOid: oid, metaMetadata: { brandId: f.policy.brand.id }, metadata: {} });
        const result = await f.request(expectedPrefix + '/test-brand_2/data_portal-2/record/viewAudit/' +
          encodeURIComponent(oid) + '/audit');
        assert.equal(result.status, 200);
        sinon.assert.calledOnceWithExactly(f.getMeta, oid);
        sinon.assert.calledOnce(f.getRecordAudit);
        const url = result.body.rawAuditUrl;
        assert.equal(
          url,
          `${expectedPrefix}/test-brand_2/data_portal-2/api/records/audit/ark%3A%2F123%2Fa%20b%3Fquery%23fragment%252F%2F%C3%A9`
        );
        assert.equal(decodeURIComponent(url.slice(url.lastIndexOf('/') + 1)), oid);
      } finally {
        await f.close();
      }
    });
  }

  it('denies raw integration audits for foreign and unbranded records before querying traces', async () => {
    const f = await fixture();
    try {
      for (const brandId of ['brand-2', undefined]) {
        f.getMeta.resolves({ redboxOid: 'oid-1', metaMetadata: { brandId } });
        const result = await f.request('/default/portal/record/viewAudit/oid-1/integration-audit');
        assert.equal(result.status, 403);
      }
      sinon.assert.calledTwice(f.getMeta);
      sinon.assert.notCalled(f.traces);
    } finally {
      await f.close();
    }
  });

  it('requires a role ID in the record brand and applies its configured task action', async () => {
    const f = await fixture();
    try {
      const url = '/default/portal/record/integrationStatus/oid-1?integrationName=storage&integrationAction=other-action';
      const reviewer = (id: string) => ({ ...f.policy.actor, roles: [{ id, name: 'Reviewer', brandId: f.policy.brand.id }] });
      f.policy.authenticate.resolves(reviewer('foreign-reviewer'));
      assert.equal((await f.request(url)).status, 403);
      sinon.assert.notCalled(f.summary);
      f.policy.authenticate.resolves(reviewer('site-reviewer'));
      assert.equal((await f.request(url)).status, 200);
      sinon.assert.calledWithExactly(f.role, sinon.match({ id: f.policy.brand.id }), 'Reviewer');
      sinon.assert.calledWithExactly(f.recordType, sinon.match({ id: f.policy.brand.id }), 'dataset');
      sinon.assert.calledOnce(f.summary);
      const params = f.summary.firstCall.args[0];
      assert.equal(params.oid, 'oid-1');
      assert.equal(params.brandId, f.policy.brand.id);
      assert.equal(params.integrationName, 'storage');
      assert.equal(params.integrationAction, 'export');
    } finally {
      await f.close();
    }
  });
});
