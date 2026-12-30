import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { firstValueFrom } from 'rxjs';
import sinon from 'sinon';
import { deletedRecordsApiRoutes } from '../../../src/api-routes/groups/deleted-records.js';
import { getResolvedRecordRoute } from '../../../src/api-routes/groups/related-records.js';
import { HttpIdentity } from '../../../src/authentication/HttpIdentity.js';
import { NativeSessionStore } from '../../../src/http/fastify/session.js';
import { recordMutationRoutes } from '../../../src/http/mutationRoutes.js';
import { formDeliveryRoutes } from '../../../src/http/referenceRoutes.js';
import { BrandingModel } from '../../../src/model/storage/BrandingModel.js';
import { getIdentityRepositories } from '../../../src/persistence/identity/runtime.js';
import { formatRecordEntityTag } from '../../../src/RecordEntityTag.js';
import { actorClearsAfterAdmission } from './authorizationActionHook.js';
import { integrationProviderFixture } from './integrationProviderFixture.js';
import { seedMutationState, session, wire, type Fixture, type Wire } from './mutationDifferentialSupport.js';
import { withoutSideEffects } from './noSideEffects.js';
import { referenceOrigin, referenceProductionFixture } from './referenceProductionFixture.js';

const require = createRequire(import.meta.url);
const bearer = { Authorization: 'Bearer pilot-api-token' };
const form = '/record/form/dataRecord/reference-record?edit=true';
const list = '/listDeletedRecords';
type Login = Awaited<ReturnType<typeof session>>;

describe('Record policies on the production host', function () {
  this.timeout(120000);
  let f: Fixture;
  let provider: Awaited<ReturnType<typeof integrationProviderFixture>>;
  let admin: Login;
  let reader: Login;
  before(async () => {
    provider = await integrationProviderFixture();
    const defaults = provider.configuration.brandingConfigurationDefaults;
    f = await referenceProductionFixture(true, undefined, undefined, {
      declarations: [
        ...deletedRecordsApiRoutes,
        ...formDeliveryRoutes,
        recordMutationRoutes.find(route => route.action === 'update')!,
        getResolvedRecordRoute,
      ],
      hooksModule: require.resolve('./authorizationActionHook'),
      configuration: {
        auth: {
          roles: [{ name: 'Admin' }, { name: 'Researcher' }, { name: 'Guest' }],
          // Admit both local roles to the path so the action must enforce its own Admin check.
          rules: ['Admin', 'Researcher'].map(role => ({ path: '/:branding/:portal(/*)', role, can_update: true })),
        },
        brandingConfigurationDefaults: {
          ...defaults,
          figsharePublishing: { ...defaults.figsharePublishing, administrationEnabled: true },
        },
      },
    });
    admin = await session(f);
    await seedMutationState(f, admin);
    const identities = getIdentityRepositories(f.owner);
    const account = await identities.one('user', { username: 'reader' });
    const foreign = await identities.one('role', { name: 'Admin', branding: f.otherBrand.id });
    assert(account && foreign);
    await identities.addMemberships('user', account.id, [foreign.id]);
    const actor = await new HttpIdentity(identities).session(account.id);
    assert(actor && actor.roles.some(role => role.name === 'Admin' && role.brandId === f.otherBrand.id));
    reader = await session(f, 'reader');
    // Give both editors the same record permissions so only their brand roles differ.
    await f.client
      .db()
      .collection('record')
      .updateOne(
        { redboxOid: 'reference-record' },
        { $addToSet: { 'authorization.view': 'reader', 'authorization.edit': 'reader' } }
      );
    const brand = Object.assign(new BrandingModel(), f.brand);
    await firstValueFrom(
      f.data.reference.types.get().create(brand, 'plan', {
        packageType: 'plan',
        relatedTo: [
          {
            id: 'activity',
            recordType: 'dataRecord',
            localField: 'metadata.activity',
            foreignField: 'redboxOid',
            cardinality: 'one',
            resolution: { metadataFields: ['/title'] },
          },
        ],
      })
    );
    for (const [oid, type] of [
      ['related-plan', 'plan'],
      ['missing-form', 'dataRecord'],
    ] as const) {
      await f.data.storage().create(
        brand,
        {
          redboxOid: oid,
          revision: 1,
          metadata: type === 'plan' ? { activity: 'reference-record' } : { title: 'Unavailable form' },
          metaMetadata: {
            brandId: brand.id,
            type,
            ...(type === 'dataRecord' ? { form: 'absent' } : {}),
            workflow: { stage: 'draft' },
          },
          authorization: { view: ['pilot-admin'], edit: ['pilot-admin'], viewRoles: [], editRoles: [] },
        },
        type
      );
    }
  });
  after(async () => {
    try {
      await f?.close();
    } finally {
      await provider?.close();
    }
  });

  function send(version: string, path: string, headers: Record<string, string>, method = 'GET', body?: unknown) {
    return wire(
      f.url + '/default/rdmp' + path,
      method,
      {
        ...headers,
        Origin: referenceOrigin,
        'X-ReDBox-API-Version': version,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      JSON.stringify(body)
    );
  }

  it('only displays Figshare administration for a matching brand Admin session', async () => {
    for (const [credentials, roles, offered] of [
      [admin, ['Admin'], true],
      [reader, ['Researcher'], undefined],
      [bearer, ['Admin'], undefined],
      [{ ...admin, ...bearer }, ['Admin'], undefined],
    ] as const) {
      const response = await send('2.0', form, credentials);
      assert.equal(response.status, 200, response.text);
      const { meta } = JSON.parse(response.text);
      assert.equal(meta.runtimeContext.record.hasEditAccess, true);
      assert.deepEqual(meta.runtimeContext.user.roles, roles);
      assert.equal(meta.figshareAdministration, offered);
    }
  });

  for (const version of ['1.0', '2.0']) {
    const request = (path: string, headers: Record<string, string>, method?: string, body?: unknown) =>
      send(version, path, headers, method, body);
    function data(response: Wire) {
      assert.equal(response.status, 200, response.text);
      const body = JSON.parse(response.text);
      return version === '2.0' ? body.data : body;
    }
    async function refused(run: () => Promise<Wire>, status: number, detail: string) {
      const response = await withoutSideEffects(f, run);
      assert.equal(response.status, status, response.text);
      assert.equal(response.headers.etag, undefined);
      assert.deepEqual(
        JSON.parse(response.text),
        version === '2.0' ? { errors: [{ detail }], meta: {} } : { message: detail, details: '' }
      );
      return response;
    }

    it(`requires a local Admin for the deleted record list in API ${version}`, async () => {
      await refused(() => request(list, reader), 403, 'Access Denied');
      assert.equal(data(await request(list, admin)).items[0].oid, 'deleted-record');
    });

    it(`requires a browser Admin session for a deleted record batch in API ${version}`, async () => {
      const oid = 'deleted-record';
      const row = await f.client.db().collection('deletedrecord').findOne({ redboxOid: oid });
      assert(row);
      // A stale tag gives an admitted per-item response without consuming the fixture.
      const body = { action: 'restore', items: [{ oid, entityTag: formatRecordEntityTag(oid, row.revision - 1) }] };
      const bulk = (headers: Record<string, string>) => request('/admin/deletedRecords/bulk', headers, 'POST', body);
      await refused(() => bulk(reader), 403, 'Access Denied');
      await refused(() => bulk({ ...admin, ...bearer }), 403, 'Administrator session required');
      assert.deepEqual(data(await bulk(admin)).results, [{ oid, status: 'failed', reason: 'record-changed' }]);
    });

    const filtered = (mode: string) => request(list + '?filterFields=title&filter=deleted&filterMode=' + mode, admin);
    it(`applies regex and equal filters to deleted records in API ${version}`, async () => {
      const partial = data(await filtered('regex'));
      assert.equal(partial.totalItems, 1);
      assert.equal(partial.items[0].oid, 'deleted-record');
      assert.equal(data(await filtered('equal')).totalItems, 0);
    });
    it(`rejects an unsupported deleted record filter mode in API ${version}`, async () => {
      await refused(() => filtered('unsupported'), 400, 'Invalid filter mode.');
    });

    it(`refuses a save when the stored form is missing in API ${version}`, async () => {
      const lookup = sinon.spy(f.data.reference.forms.get(), 'getFormByName');
      try {
        await refused(
          () => request('/recordmeta/missing-form?formSave=true', admin, 'PUT', { title: 'Edit' }),
          409,
          'Form definition changed.'
        );
        sinon.assert.calledWithExactly(lookup, 'absent', true, f.brand.id);
      } finally {
        lookup.restore();
      }
    });

    for (const phase of ['before', 'after'] as const) {
      it(`refuses row edits on revocation ${phase} form store selection in API ${version}`, async () => {
        const delivered = await send('2.0', form + '&rowEdits=true', admin);
        assert.equal(delivered.status, 200, delivered.text);
        const { meta } = JSON.parse(delivered.text);
        assert.deepEqual(meta.rowProofs, {});
        const save = () =>
          request(
            '/recordmeta/reference-record?formSave=true&rowEdits=true',
            {
              ...admin,
              'If-Match': String(delivered.headers.etag),
              'X-ReDBox-Form-Fingerprint': meta.formFingerprint,
            },
            'PUT',
            { metadata: { title: 'Reference' }, rowEdits: {} }
          );

        const sandbox = sinon.createSandbox();
        try {
          const store = NativeSessionStore.prototype;
          const selected = sandbox.spy(store, 'routeForms');
          // Revoke only the request-local native session, leaving login and CSRF intact.
          const isRevoked = sandbox.stub(store, 'isRevoked');
          isRevoked.callsFake(function (this: NativeSessionStore, current) {
            if (phase === 'before' || selected.called) this.revoke(current);
            return isRevoked.wrappedMethod.call(this, current);
          });
          await refused(save, 403, 'A session is required to edit repeatable rows.');
          assert.equal(selected.callCount, phase === 'before' ? 0 : 1);
        } finally {
          sandbox.restore();
        }
        const saved = await save();
        assert.equal(saved.status, 200, saved.text);
        assert.equal(saved.headers.etag, formatRecordEntityTag('reference-record', meta.revision + 1));
      });
    }

    it(`refuses related records when the admitted actor is cleared in API ${version}`, async () => {
      const url = '/api/records/resolved/related-plan?relations=activity';
      const clears = actorClearsAfterAdmission.count;
      const denied = await refused(
        () => request(url, { ...bearer, 'x-fm043-action-actor': 'clear' }),
        401,
        'Related metadata could not be resolved.'
      );
      assert.equal(actorClearsAfterAdmission.count, clears + 1);
      assert.equal(denied.headers['www-authenticate'], undefined);
      assert.equal(denied.headers['cache-control'], 'private, no-store');
      const related = data(await request(url, bearer)).relatedMetadata;
      assert.deepEqual(related.activity.records[0].metadata, { title: 'Reference' });
    });
  }
});
