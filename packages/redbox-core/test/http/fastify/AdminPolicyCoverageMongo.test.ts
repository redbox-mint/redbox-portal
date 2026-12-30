import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import sinon from 'sinon';
import { adminUsersApiRoutes } from '../../../src/api-routes/groups/admin-users.js';
import { testIntegrationConnectionRoute } from '../../../src/api-routes/groups/appconfig.js';
import { brandingDraftImageRoute } from '../../../src/api-routes/groups/branding.js';
import { cancelExportJobRoute } from '../../../src/api-routes/groups/export.js';
import { requestContext, resolveRequestActor, resolveRequestBrand } from '../../../src/http/context.js';
import { ExportReadController } from '../../../src/http/controllers/ReadControllers.js';
import { getIdentityRepositories } from '../../../src/persistence/identity/runtime.js';
import { actorClearsAfterAdmission } from './authorizationActionHook.js';
import { session, wire, type Fixture, type Wire } from './mutationDifferentialSupport.js';
import { withoutSideEffects } from './noSideEffects.js';
import { referenceOrigin, referenceProductionFixture } from './referenceProductionFixture.js';

const require = createRequire(import.meta.url);
const clearActor = { 'x-fm043-action-actor': 'clear' };
const adminId = '000000000000000000000015';
const researcherId = '000000000000000000000014';
const lookup = '/admin/users/get?searchBy=username&query=reader';

// The host freezes the resolved tenant. Model a lost portal only on a detached
// action input, retaining the admitted actor, brand and registered contract.
function prepareExportContext() {
  const cancel = ExportReadController.prototype.cancelJob;
  const wrapper = sinon.stub(ExportReadController.prototype, 'cancelJob').callsFake(function (
    this: ExportReadController,
    request,
    reply
  ) {
    if (request.headers['x-fm043-omit-portal'] !== '1') return cancel.call(this, request, reply);
    const { brand, actor, portal } = requestContext(request);
    assert.equal(portal, 'rdmp');
    assert(actor && actor.id === adminId);
    const detached = Object.create(request);
    resolveRequestBrand(detached, brand, '');
    resolveRequestActor(detached, actor);
    return cancel.call(this, detached, reply);
  });
  return () => wrapper.restore();
}

for (const version of ['1.0', '2.0']) {
  describe(`Production admin policies in API ${version}`, function () {
    this.timeout(120000);
    let f: Fixture;
    let admin: Awaited<ReturnType<typeof session>>;
    const sandbox = sinon.createSandbox();
    before(async () => {
      f = await referenceProductionFixture(true, undefined, prepareExportContext, {
        declarations: [
          cancelExportJobRoute,
          brandingDraftImageRoute,
          testIntegrationConnectionRoute,
          ...adminUsersApiRoutes.filter(route =>
            ['getUsers', 'updateRoleDescription', 'updateUserRoles'].includes(route.action)
          ),
        ],
        hooksModule: require.resolve('./authorizationActionHook'),
        configuration: {
          auth: {
            roles: [{ name: 'Admin' }, { name: 'Researcher' }, { name: 'Guest' }],
            rules: [
              { path: '/:branding/:portal(/*)', role: 'Admin', can_update: true },
              // Admit the reader to this path so cancellation reaches its own Admin check.
              { path: cancelExportJobRoute.path, role: 'Researcher', can_read: true },
            ],
          },
        },
      });
      admin = await session(f);
    });
    afterEach(() => sandbox.restore());
    after(async () => f?.close());

    const send = (path: string, method: string, headers: Record<string, string> = {}, body?: unknown) =>
      wire(
        f.url + '/default/rdmp' + path,
        method,
        {
          ...admin,
          Origin: referenceOrigin,
          'X-Source': 'jsclient',
          'X-ReDBox-API-Version': version,
          ...headers,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body === undefined ? undefined : JSON.stringify(body)
      );
    const data = (response: Wire) => {
      assert.equal(response.status, 200, response.text);
      const body = JSON.parse(response.text);
      if (version === '1.0') return body;
      assert.deepEqual(body.meta, {});
      return body.data;
    };
    const failure = (response: Wire, status: number, detail: string, code?: string) => {
      assert.equal(response.status, status, response.text);
      assert.equal(response.headers['www-authenticate'], undefined);
      assert.match(String(response.headers['content-type']), /^application\/json/);
      assert.deepEqual(
        JSON.parse(response.text),
        version === '1.0'
          ? { message: detail, details: '' }
          : { errors: [code ? { code, detail } : { detail }], meta: {} }
      );
    };

    it('requires an actor, portal and Admin role to cancel an export', async () => {
      const reader = await session(f, 'reader');
      const id = '52ddd70e-84a7-4d54-9645-ce60c1493fb3';
      const cancelled = {
        id,
        format: 'csv',
        status: 'cancelled',
        recordType: 'dataRecord',
        filename: 'export.csv',
        createdAt: '2026-01-01T00:00:00Z',
        completedAt: '2026-01-01T00:01:00Z',
        expiresAt: '2026-01-01T00:01:00Z',
        modifiedBefore: null,
        modifiedAfter: null,
        startedAt: null,
        errorCode: null,
        errorMessage: null,
        byteLength: null,
        downloadUrl: null,
      } as const;
      const cancel = sandbox.stub(f.data.exports.get(), 'cancelJob').resolves(cancelled);
      const post = (headers: Record<string, string>) => send('/export/jobs/' + id + '/cancel', 'POST', headers);
      const denied = async (headers: Record<string, string>) => {
        const response = await withoutSideEffects(f, () => post(headers), { collections: ['exportjob'] });
        assert.equal(response.headers['cache-control'], 'private, no-store');
        sinon.assert.notCalled(cancel);
        return response;
      };
      const before = actorClearsAfterAdmission.count;
      failure(
        await denied(clearActor),
        401,
        'Sign in to prepare or download exports.',
        'export-authentication-required'
      );
      assert.equal(actorClearsAfterAdmission.count, before + 1);
      failure(await denied({ 'x-fm043-omit-portal': '1' }), 404, 'Export not found.', 'export-not-found');
      failure(
        await denied(reader),
        403,
        'Administrator permission is required to cancel exports.',
        'export-access-denied'
      );
      assert.deepEqual(data(await post(admin)), cancelled);
      sinon.assert.calledOnce(cancel);
      const [scope, selected] = cancel.firstCall.args;
      assert.deepEqual([scope.brand.id, scope.portal, scope.user.id, selected], [f.brand.id, 'rdmp', adminId, id]);
    });

    it('blocks role writes and user lookups during form preview', async () => {
      const preview = { 'x-redbox-form-preview': '1' };
      const description = 'Reviewed role';
      const write = (headers: Record<string, string>) =>
        send('/admin/roles/' + researcherId + '/description', 'POST', headers, { description });
      const read = (headers: Record<string, string>) => send(lookup, 'GET', headers);
      for (const [run, error] of [
        [write, 'form-preview-read-only'],
        [read, 'form-preview-lookups-disabled'],
      ] as const) {
        const denied = await withoutSideEffects(f, () => run(preview));
        assert.equal(denied.status, 403, denied.text);
        assert.equal(denied.headers['cache-control'], 'no-store');
        assert.deepEqual(JSON.parse(denied.text), { error });
      }
      assert.deepEqual(data(await write({})), { status: true, message: 'Save OK.' });
      assert.equal(
        (await getIdentityRepositories(f.owner).one('role', { id: researcherId }))?.description,
        description
      );
      assert.deepEqual(
        data(await read({})).map((user: { username: string }) => user.username),
        ['reader']
      );
    });

    it('rejects an unsupported browser user search field', async () => {
      const denied = await withoutSideEffects(f, () =>
        send('/admin/users/get?searchBy=department&query=reader', 'GET')
      );
      failure(denied, 400, 'Invalid user search field');
    });

    it('accepts an exact username search on the browser user list', async () => {
      const matches = data(await send(lookup, 'GET'));
      assert.deepEqual(
        matches.map((user: { id: string }) => user.id),
        ['000000000000000000000017']
      );
    });

    it('requires a matching local role for a primary account membership update', async () => {
      const identities = getIdentityRepositories(f.owner);
      const primaryUserId = '000000000000000000000018';
      const local = await identities.create('user', {
        username: 'local-member',
        name: 'Local member',
        email: 'local-member@example.invalid',
        type: 'local',
        roles: [researcherId],
      });
      // A local link makes this primary visible to requireUserInBrand even though
      // its only role belongs to the other brand. Both membership predicates run.
      await identities.create('userlink', {
        brandId: f.brand.id,
        status: 'active',
        createdBy: 'pilot-admin',
        primaryUserId,
        primaryUsername: 'foreign',
        secondaryUserId: '000000000000000000000017',
        secondaryUsername: 'reader',
      });
      const primary = await f.data.users.get().requireUserInBrand(primaryUserId, f.brand.id);
      assert(primary && primary.accountLinkState !== 'linked-alias');
      assert.equal(primary.roles?.length, 1);
      assert.partialDeepStrictEqual(primary.roles?.[0], { id: '000000000000000000000016' });
      const update = (userid: string) => send('/admin/roles/user', 'POST', {}, { userid, roles: ['Admin'] });
      const denied = await withoutSideEffects(f, () => update(primaryUserId), { collections: ['userlink'] });
      assert.deepEqual(data(denied), { status: false, message: 'User not found in this brand or is a linked account' });
      assert.deepEqual(data(await update(String(local.id))), { status: true, message: 'Save OK.' });
      const updated = await f.data.users.get().requireUserInBrand(String(local.id), f.brand.id);
      assert.equal(updated?.roles?.length, 1);
      assert.partialDeepStrictEqual(updated?.roles?.[0], { id: '000000000000000000000013' });
    });

    it('requires the admitted actor to read a branding draft image', async () => {
      const asset = { contentType: 'image/png', buffer: Buffer.from('draft logo') };
      const image = sandbox.stub(f.data.reference.branding.get(), 'draftImage').resolves(asset);
      const read = (headers: Record<string, string>) => send('/app/branding/draft/images/logo', 'GET', headers);
      const before = actorClearsAfterAdmission.count;
      const denied = await withoutSideEffects(f, () => read(clearActor), {
        collections: ['branding', 'brandingconfig'],
      });
      assert.equal(actorClearsAfterAdmission.count, before + 1);
      failure(denied, 401, 'Authentication required');
      sinon.assert.notCalled(image);
      const allowed = await read({});
      assert.equal(allowed.status, 200, allowed.text);
      assert.equal(allowed.headers['content-type'], asset.contentType);
      assert.equal(allowed.text, asset.buffer.toString());
      sinon.assert.calledOnceWithExactly(image, 'default', 'logo');
    });

    it('requires the admitted actor to test an app configuration connection', async () => {
      const result = { ok: true, status: 'ok', latencyMs: 1, message: 'Fixture connected' } as const;
      const connection = sandbox.stub(f.data.reference.appConfigs.get(), 'testConnection').resolves({ result });
      const post = (headers: Record<string, string>) =>
        send('/admin/appconfig/figsharePublishing/test-connection', 'POST', headers, { draft: {} });
      const before = actorClearsAfterAdmission.count;
      const denied = await withoutSideEffects(f, () => post(clearActor), { collections: ['appconfig'] });
      assert.equal(actorClearsAfterAdmission.count, before + 1);
      failure(denied, 401, 'Authentication required');
      sinon.assert.notCalled(connection);
      const allowed = await post({});
      assert.equal(allowed.status, 200, allowed.text);
      assert.deepEqual(JSON.parse(allowed.text), result);
      sinon.assert.calledOnceWithExactly(connection, 'default', adminId, 'figsharePublishing', {});
    });
  });
}
