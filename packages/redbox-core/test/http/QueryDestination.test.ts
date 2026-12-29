import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import * as sinon from 'sinon';
import { portalHttpPolicies } from '../../src/application/portal/httpPolicies';
import { queryDestination } from '../../src/application/portal/queryDestination';
import { PathRules } from '../../src/authorization/PathRules';
import { createHttpCsrf } from '../../src/http/express/csrf';
import { createHttpPolicies } from '../../src/http/express/policies';
import { explorerParser, mountQueryExplorer } from '../../src/http/express/queryExplorer';
import { mountQueryWriteRoutes, type QueryWriteHttpInput } from '../../src/http/express/queryWrites';
import { createQueryExplorer } from '../../src/queries/QueryExplorer';
import { SavedGridError } from '../../src/queries/savedGrid';
import { httpPolicyFixture } from '../helpers/httpPolicyFixture';

const destination = '/default/portal/api/named-query';
const saved = { id: '000000000000000000000001', revision: 1 };
const visual = { version: 1, name: 'Plan', recordType: 'plan', columns: ['record:oid'], filters: [], sort: null, pageSize: 50 };

describe('Router-relative named-query destination permission', () => {
  for (const root of ['', '/context']) {
    for (const grant of ['relative', 'read-only', 'absent', 'prefixed-only']) {
      it('checks ' + grant + ' permission inside ' + (root || '/'), async () => {
        const policy = httpPolicyFixture();
        const role = { id: 'admin', brandId: policy.brand.id, name: 'Admin' };
        const actor = { ...policy.actor, roles: [role] };
        policy.authenticate.resolves(actor);
        const rule = { branding: policy.brand, role, can_read: true };
        const pathRules = new PathRules(async () => [
          { ...rule, path: destination + '/editor/*' },
          ...(grant === 'absent' ? [] : [{ ...rule, path: destination, can_update: grant === 'relative' }]),
          ...(grant === 'prefixed-only' ? [{ ...rule, path: '/context' + destination, can_update: true }] : []),
        ]);
        await pathRules.loadRules();
        const canCreate = sinon.spy(queryDestination(pathRules));
        const csrf = createHttpCsrf({ origins: ['https://portal.example'] });
        const shared = { canCreate, csrf, pathRules, savedGridError: SavedGridError,
          policies: createHttpPolicies({ ...policy.input, pathRules }), policyConfiguration: portalHttpPolicies() };
        const router = express.Router();
        router.use(explorerParser);
        router.use(express.json());
        router.use((req, res, next) => {
          Reflect.set(req, 'user', actor);
          Reflect.set(req, 'isAuthenticated', () => true);
          Reflect.set(req, 'session', { branding: 'default', portal: 'portal', passport: { user: actor.id }, authenticationVersion: 6 });
          req.headers['x-csrf-token'] = csrf.generateToken(req);
          next();
        });
        const list = sinon.stub().resolves([]);
        const read = sinon.stub().resolves({ ...saved, brandId: policy.brand.id, portal: 'portal', definition: visual });
        const execute = sinon.stub().resolves({ status: 200, data: { data: { recordFields: { fields: [{
          id: 'record:oid', scalarType: 'STRING', selectable: true, filterable: true, repeating: false,
          cardinality: 'SCALAR', availableInAllVariants: true, operators: ['EQ'], sortable: true,
          selections: [{ selection: 'oid', responsePath: ['oid'] }],
        }] } } } });
        const explorer = createQueryExplorer({ grids: () => ({ read, list }), label: type => type,
          listForBrand: async () => [], graph: { execute } });
        mountQueryExplorer(router, { ...shared, explorer, adminId: () => role.id });
        const create = sinon.stub().resolves(), audit = sinon.stub().resolves();
        mountQueryWriteRoutes(router, { ...shared, queries: { create }, audit } as unknown as QueryWriteHttpInput);
        const server = express().use(root || '/', router).listen(0, '127.0.0.1');
        try {
          await once(server, 'listening');
          const address = server.address();
          assert(address && typeof address !== 'string');
          const request = async (suffix: string, body?: unknown) => {
            const response = await fetch('http://127.0.0.1:' + address.port + root + destination + suffix, {
              method: body ? 'POST' : 'GET', body: JSON.stringify(body),
              headers: { 'content-type': 'application/json', origin: 'https://portal.example' },
            });
            await response.text();
            return response.status;
          };
          const allowed = grant === 'relative';
          assert.equal(await request('/editor/saved-queries'), 200);
          sinon.assert.calledOnce(list);
          sinon.assert.notCalled(canCreate);
          assert.equal(await request('/editor/from-saved-query', saved), allowed ? 200 : 403);
          assert.equal(read.callCount, allowed ? 1 : 0);
          assert.equal(execute.callCount, allowed ? 1 : 0);
          assert.equal(await request('/editor/from-explorer', { exploration: visual }), allowed ? 200 : 403);
          assert.equal(execute.callCount, allowed ? 2 : 0);
          sinon.assert.notCalled(create);
          assert.equal(await request('', { name: 'plans', collectionName: 'record' }), allowed ? 201 : 403);
          sinon.assert.calledThrice(canCreate);
          assert.deepEqual(canCreate.returnValues, [allowed, allowed, allowed]);
          assert.equal(create.callCount, allowed ? 1 : 0);
          assert.equal(audit.callCount, allowed ? 1 : 0);
        } finally {
          server.closeAllConnections();
          await new Promise<void>(resolve => server.close(() => resolve()));
        }
      });
    }
  }
});
