import { expect } from 'chai';
import * as sinon from 'sinon';
import axios from 'axios';
import express from 'express';
import { once } from 'node:events';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { portalHttpPolicies } from '../../src/application/portal/httpPolicies';
import { PathRules } from '../../src/authorization/PathRules';
import { auth } from '../../src/config/auth.config';
import { createHttpAuthentication } from '../../src/http/express/authentication';
import { createHttpCsrf } from '../../src/http/express/csrf';
import { HttpIdentity } from '../../src/http/express/identity';
import { createHttpPolicies } from '../../src/http/express/policies';
import { mountReporting, reportingParser } from '../../src/http/express/reporting';
import { Services } from '../../src/queries/Solr';
import { httpPolicyFixture } from '../helpers/httpPolicyFixture';
import { configuration, principal, recordTypes, reportingFixture, role, user } from './fixtures';
import { solr, SOLR_EXACT_ACL_FIELDS, SOLR_EXACT_ACL_VERSION } from '../../src/config/solr.config';
import { ReportingError } from '../../src/reporting/types';

describe('Reporting REST and Solr adapters', () => {
  const execute = sinon.stub();
  const schema = sinon.stub();
  const count = { operation: 'count', recordType: 'rdmp' };
  let server: ReturnType<express.Express['listen']> | undefined;

  async function mounted() {
    const policy = httpPolicyFixture();
    const brand = { id: principal.brand.id, name: principal.brand.name };
    policy.getBrand.resolves(brand);
    const actor = {
      id: user.id, username: user.username, type: user.type,
      roles: [{ id: role.id, brandId: brand.id, name: role.name }],
    };
    const runtime = reportingFixture({
      reporting: configuration, recordtype: recordTypes, reusableFormDefinitions: {},
      recordContractContributorState: { registrations: [], registrationIssues: [], componentTypes: [] },
    });
    runtime.ports.stored.callsFake(async () => user);
    runtime.ports.effective.callsFake(async () => user);
    const identity = sinon.createStubInstance(HttpIdentity);
    identity.bearer.resolves(false);
    const authentication = createHttpAuthentication(identity);
    const csrf = createHttpCsrf({ origins: ['https://portal.example'], authenticateBearer: token => identity.bearer(token) });
    const grants = auth.rules.filter(rule => rule.path.includes('/api/reporting') && rule.role === 'Researcher')
      .map(rule => ({ ...rule, role: role.id, branding: brand }));
    const pathRules = new PathRules(async () => grants);
    await pathRules.loadRules();
    const app = express();
    app.use(reportingParser);
    app.use((req, _res, next) => {
      const signedIn = !req.get('anonymous');
      Reflect.set(req, 'session', {
        branding: brand.name, portal: 'portal', authenticationVersion: 6,
        passport: signedIn ? { user: actor.id } : {},
      });
      if (signedIn) Reflect.set(req, 'user', actor);
      Reflect.set(req, 'isAuthenticated', () => signedIn);
      req.headers['x-csrf-token'] = csrf.generateToken(req);
      next();
    });
    mountReporting(app, {
      policies: createHttpPolicies({ ...policy.input, pathRules, authenticate: req => authentication.authenticate(req) }),
      policyConfiguration: portalHttpPolicies(), csrf, pathRules, translate: key => key,
      reporting: { resolvePrincipal: runtime.resolveReportingPrincipal, service: { execute, getReportingSchema: schema } },
    });
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing reporting fixture address');
    const base = `http://127.0.0.1:${address.port}/${brand.name}/portal/api/reporting/`;
    const query = (body: unknown = count, anonymous = false) => fetch(base + 'query', {
      method: 'POST', headers: { 'content-type': 'application/json', ...(anonymous ? { anonymous: '1' } : {}) },
      body: JSON.stringify(body),
    });
    return { query, schema: () => fetch(base + 'schema/rdmp'), ports: runtime.ports };
  }

  beforeEach(() => {
    execute.reset();
    execute.resolves({ count: 10 });
    schema.reset();
    schema.resolves({ fields: [] });
  });
  afterEach(async () => {
    sinon.restore();
    const active = server;
    server = undefined;
    if (active) await new Promise<void>((resolve, reject) => active.close(error => error ? reject(error) : resolve()));
  });
  class ReadySolrService extends Services.SolrSearchService {
    public async verifyReportingSchema(): Promise<void> {
      Reflect.set(this, 'waitForSolr', async () => undefined);
      Reflect.set(this, 'getSchema', async () => ({
        schema: {
          fields: [
            ...(this.input.config.cores.default.schema['add-field'] ?? []),
            ...structuredClone(SOLR_EXACT_ACL_FIELDS),
            this.input.config.cores.default.initSchemaFlag,
          ],
          fieldTypes: [{ name: 'string', class: 'solr.StrField' }],
          dynamicFields: this.input.config.cores.default.schema['add-dynamic-field'],
          copyFields: this.input.config.cores.default.schema['add-copy-field'],
        },
      }));
      await this.buildSchema();
    }
  }
  async function readySolr(): Promise<ReadySolrService> {
    const service = new ReadySolrService({
      config: structuredClone(solr), log: nothingLogger, hasEditAccess: () => false, retainFollowup: work => work,
    });
    await service.verifyReportingSchema();
    return service;
  }
  it('refreshes the authenticated identity and invokes the shared reporting service', async () => {
    const http = await mounted();
    const response = await http.query();
    expect(response.status).to.equal(200);
    expect(http.ports.stored.firstCall.args).to.deep.equal([user.id]);
    expect(http.ports.effective.firstCall.args).to.deep.equal([user]);
    expect(execute.firstCall.args[0]).to.deep.equal(principal);
    expect(execute.firstCall.args[1]).to.deep.equal(count);
    expect(execute.firstCall.args[2]).to.deep.equal({ channel: 'rest' });
    expect(await response.json()).to.deep.equal({ count: 10 });
    expect(response.headers.get('cache-control')).to.include('no-cache');
    const result = await http.schema();
    expect(result.status).to.equal(200);
    expect(await result.json()).to.deep.equal({ fields: [] });
    expect(schema.firstCall.args[1]).to.deep.equal({ recordType: 'rdmp' });
    expect(schema.firstCall.args[2]).to.deep.equal({ channel: 'rest' });
  });
  it('does not execute without authentication and sanitizes errors', async () => {
    const http = await mounted();
    expect((await http.query(count, true)).status).to.equal(401);
    expect(execute.called).to.equal(false);
    execute.rejects(new ReportingError('FORBIDDEN'));
    expect((await http.query()).status).to.equal(403);
    execute.rejects(new Error('private database details'));
    const response = await http.query();
    expect(response.status).to.equal(503);
    expect(await response.text()).not.to.include('database');
  });
  it('uses strict route contracts to reject caller identities and raw queries', async () => {
    const http = await mounted();
    for (const body of [
      { operation: 'count', recordType: 'rdmp', brand: 'other' },
      { operation: 'count', recordType: 'rdmp', pipeline: [{ $where: 'x' }] },
    ]) {
      expect((await http.query(body)).status).to.equal(400);
    }
    expect(execute.called).to.equal(false);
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
    const service = await readySolr();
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
      const service = await readySolr();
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
    const service = await readySolr();
    expect(await service.searchReportingText(principal, 'default', 'rdmp', 'text', 0, 21)).to.deep.equal([
      'complete-record',
    ]);
  });
});
