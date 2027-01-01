import assert from 'node:assert/strict';
import { recordPdfStatus } from '../../../src/queries/RecordPdfStatus.js';
import type { RecordRenditionJobKey } from '../../../src/record-rendition-job.js';
import { portalHttpPolicies } from '../../../src/application/portal/httpPolicies.js';
import { pdfStatusController } from '../../../src/http/controllers/ReadControllers.js';
import { pdfStatusRoute } from '../../../src/http/readRoutes.js';
import { createNativeCsrf } from '../../../src/http/fastify/csrf.js';
import {
  bindNativeRouteSecurity,
  createNativePolicies,
  nativePolicyNames,
} from '../../../src/http/fastify/policies.js';
import { apiRouteRegistrations, composeRoutes, createPortalRouter } from '../../../src/http/fastify/routes.js';

describe('GET record PDF status', () => {
  const url = '/default/rdmp/record/pdfStatus/plan%2F1?revision=0&prefix=plan-pdf';
  const app = createPortalRouter();
  const calls: RecordRenditionJobKey[] = [];
  const reads: string[] = [];
  const acl = { edit: [], view: ['reader'], editRoles: [], viewRoles: [], editPending: [], viewPending: [] };
  const unexpected = async (): Promise<never> => {
    throw new Error('Unexpected rendition write');
  };

  before(async () => {
    const plan = await composeRoutes(
      apiRouteRegistrations({ declarations: [pdfStatusRoute], configuration: portalHttpPolicies(), provider: 'core' }),
      { policyNames: nativePolicyNames }
    );
    assert.deepEqual(plan.routes[0].effectivePolicies, [
      'nocache',
      'brandingandportal',
      'iswebserviceauthenticated',
      'brandactor',
      'checkauth',
    ]);
    const policies = createNativePolicies({
      portals: ['rdmp'],
      branding: { getBrand: async () => ({ id: 'brand', name: 'default' }) },
      authenticate: async request =>
        request.headers['x-actor'] === 'anonymous'
          ? false
          : {
              id: 'user',
              username: 'reader',
              roles: [
                { id: 'other', name: 'Admin', brandId: 'other-brand' },
                ...(request.headers['x-actor'] === 'foreign'
                  ? []
                  : [{ id: 'local', name: 'Researcher', brandId: 'brand' }]),
              ],
            },
      pathRules: { getRulesFromPath: () => null, canRead: () => false },
      defaultUnauthenticatedRole: () => undefined,
      emitRequestFailure: async () => {},
    });
    const controller = pdfStatusController.create(request =>
      recordPdfStatus(
        {
          records: {
            async getMeta(oid) {
              reads.push(oid);
              if (oid === 'error') throw new Error('PRIVATE storage error');
              return {
                id: oid,
                redboxOid: oid,
                revision: 0,
                harvestId: '',
                dateCreated: '',
                lastSaveDate: '',
                metadata: {},
                workflow: { stage: 'draft', stageLabel: 'Draft' },
                authorization: { ...acl, stored: acl },
                metaMetadata: {
                  brandId: oid === 'foreign' ? 'other-brand' : 'brand',
                  createdBy: 'owner',
                  attachmentFields: [],
                  type: 'plan',
                  searchCore: 'default',
                  form: 'plan',
                },
              };
            },
            hasViewAccess(_brand, user, roles, record) {
              assert.equal(user.username, 'reader');
              assert.deepEqual(
                roles.map(role => Reflect.get(role, 'name')),
                ['Researcher']
              );
              return record.redboxOid !== 'private' && !(record.redboxOid === 'revoked' && reads.length > 1);
            },
            getAttachments: async () => [],
          },
          datastreams: { listDatastreams: async () => [] },
          storage: {
            renditions: {
              register: unexpected,
              change: unexpected,
              claim: unexpected,
              get: async key => {
                calls.push(key);
                return undefined;
              },
              previous: async () => [],
            },
          },
        },
        request
      )
    );
    const csrf = createNativeCsrf({ origins: ['https://portal.example'] });
    plan.install(
      app,
      { action: () => controller.status.bind(controller) },
      bindNativeRouteSecurity(plan, policies, csrf)
    );
  });
  beforeEach(() => {
    calls.length = 0;
    reads.length = 0;
  });
  after(async () => {
    await app.close();
  });

  it('passes only resolved brand roles and preserves the raw revision, prefix and decoded OID', async () => {
    for (const version of ['1.0', '2.0']) {
      const response = await app.inject({ url, headers: { 'x-redbox-api-version': version } });
      assert.equal(response.statusCode, 200);
      assert.equal(response.headers['cache-control'], 'no-store');
      const data = { pdf: { status: 'untracked' } };
      assert.deepEqual(response.json(), version === '2.0' ? { data, meta: {} } : data);
      assert.deepEqual(calls.at(-1), { brandId: 'brand', oid: 'plan/1', revision: 0, rendition: 'pdf:plan-pdf' });
    }
  });

  it('rejects anonymous, foreign-role and mismatched-brand requests before lookup', async () => {
    assert.equal((await app.inject({ url, headers: { 'x-actor': 'anonymous' } })).statusCode, 401);
    assert.equal((await app.inject({ url, headers: { 'x-actor': 'foreign' } })).statusCode, 403);
    assert.equal((await app.inject(url.replace('/default/', '/other/'))).statusCode, 404);
    assert.equal(reads.length, 0);
  });

  it('checks access again after loading the PDF status', async () => {
    const response = await app.inject(url.replace('plan%2F1', 'revoked'));
    assert.equal(response.statusCode, 403);
    assert.equal(calls.length, 1);
    assert.deepEqual(reads, ['revoked', 'revoked']);
  });

  it('keeps repeated parameters invalid and never caches refusals or exposes internal errors', async () => {
    for (const [target, status] of [
      [url + '&revision=1', 400],
      [url.replace('plan%2F1', 'private'), 403],
      [url.replace('plan%2F1', 'foreign'), 404],
      [url.replace('revision=0', 'revision=9007199254740992'), 400],
      [url.replace('plan-pdf', 'invalid.prefix'), 400],
      [url.replace('plan%2F1', 'error'), 500],
    ] as const) {
      const response = await app.inject(target + '&apiVersion=2.0');
      assert.equal(response.statusCode, status);
      assert.equal(response.headers['cache-control'], 'no-store');
      assert(Array.isArray(response.json().errors));
      assert.doesNotMatch(response.body, /PRIVATE/);
    }
    assert.equal(calls.length, 0);
  });
});
