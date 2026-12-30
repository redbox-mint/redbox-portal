import { expect } from 'chai';
import sinon from 'sinon';
import { createRequire } from 'node:module';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { SolrReads } from '../../src/queries/SolrReads.js';
import { solr, SOLR_EXACT_ACL_VERSION } from '../../src/config/solr.config.js';
import { ReportingError } from '../../src/reporting/types.js';
import { reportingQuerySchema } from '../../src/reporting/query.js';
import { principal } from './fixtures.js';

const axios: typeof import('axios').default = createRequire(import.meta.url)('axios');
describe('Reporting query and Solr adapters', () => {
  afterEach(() => sinon.restore());
  const readySolr = () =>
    new SolrReads({
      config: structuredClone(solr),
      log: nothingLogger,
      exactAclSchemaReady: new Set(['default']),
      hasEditAccess: () => false,
    });
  it('uses strict reporting contracts to reject caller identities and raw queries', () => {
    for (const body of [
      { operation: 'count', recordType: 'rdmp', brand: 'other' },
      { operation: 'count', recordType: 'rdmp', pipeline: [{ $where: 'x' }] },
    ]) {
      expect(reportingQuerySchema.safeParse(body).success).to.equal(false);
    }
  });
  it('quotes hostile text as a literal phrase and selects only bounded IDs with tenant and ACL filters', async () => {
    const get = sinon.stub(axios, 'get').resolves({
      data: {
        response: {
          docs: [
            { storage_id: ['mongo-internal-id'], redboxOid: 'record-1' },
            { storage_id: ['another-internal-id'], redboxOid: ['record-2'] },
            { storage_id: ['internal-id-without-public-oid'] },
          ],
        },
      },
    });
    const service = readySolr();
    expect(
      await service.searchReportingText(principal, 'default', 'rdmp', 'machine learning" OR *:*', 0, 21)
    ).to.deep.equal(['record-1', 'record-2']);
    const options = get.firstCall.args[1];
    const params = options!.params as URLSearchParams;
    expect(params.get('q')).to.equal('full_text:"machine learning\\" OR *:*"');
    expect(params.get('fl')).to.equal('redboxOid');
    expect(params.get('rows')).to.equal('21');
    // Mongo's unique storage ID keeps timestamp ties stable across offset pages.
    expect(params.get('sort')).to.equal('date_object_modified desc,storage_id asc');
    expect(params.getAll('fq')).to.include('metaMetadata_brandId:"brand-a"');
    expect(params.get('rbAclVersion')).to.equal(SOLR_EXACT_ACL_VERSION);
    expect(params.get('rbAclUser')).to.equal(principal.user.username);
    expect(params.get('rbAclRole0')).to.equal('Reporter');
    expect(params.getAll('fq').at(-1)).to.include('f=redbox_acl2_view_roles v=$rbAclRole0');
    try {
      await service.searchReportingText(principal, 'default', 'rdmp', 'text', 0, 1000);
      throw new Error('Expected limit');
    } catch (error) {
      expect(error).to.be.instanceOf(ReportingError);
    }
    expect(get.calledOnce).to.equal(true);
  });
  for (const partialResults of [true, 'true', 'omitted']) {
    it(`rejects incomplete Solr reporting pages when partialResults is ${JSON.stringify(partialResults)}`, async () => {
      const get = sinon.stub(axios, 'get').resolves({
        data: {
          responseHeader: { partialResults, details: 'private Solr query details' },
          response: { numFound: 42, docs: [{ redboxOid: 'incomplete-record' }] },
        },
      });
      const service = readySolr();
      let failure: unknown;
      try {
        await service.searchReportingText(principal, 'default', 'rdmp', 'text', 0, 21);
      } catch (error) {
        failure = error;
      }
      expect(get.calledOnce).to.equal(true);
      expect(failure).to.be.instanceOf(ReportingError);
      expect(failure).to.have.property('code', 'UNAVAILABLE');
      expect(failure).to.have.property('message', 'UNAVAILABLE');
      expect(JSON.stringify(failure)).not.to.include('private');
    });
  }
  it('accepts a complete Solr reporting page with an explicit false partial-results flag', async () => {
    sinon.stub(axios, 'get').resolves({
      data: {
        responseHeader: { partialResults: false },
        response: { numFound: 1, docs: [{ redboxOid: 'complete-record' }] },
      },
    });
    const service = readySolr();
    expect(await service.searchReportingText(principal, 'default', 'rdmp', 'text', 0, 21)).to.deep.equal([
      'complete-record',
    ]);
  });
});
