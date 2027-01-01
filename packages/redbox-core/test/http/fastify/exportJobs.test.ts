import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyRequest, type FastifyReply } from 'fastify';
import type { ExportJobDto } from '@researchdatabox/sails-ng-common/runtime';
import { exportJobRoutes, cancelExportJobRoute } from '../../../src/api-routes/groups/export.js';
import { getMergedApiRoutes } from '../../../src/api-routes/route-registry.js';
import { auth } from '../../../src/config/auth.config.js';
import { resolveRequestBrand, resolveRequestActor } from '../../../src/http/context.js';
import { ExportReadController, type ExportReadControllerInput } from '../../../src/http/controllers/ReadControllers.js';
import { createNativeCsrf } from '../../../src/http/fastify/csrf.js';
import type { RouteBinding } from '../../../src/http/fastify/routes.js';
import { ExportServiceError, type ExportRequestContext } from '../../../src/records/Exports.js';
import type { ExportJobInput } from '../../../src/http/actions/exportJobs.js';

const id = '52ddd70e-84a7-4d54-9645-ce60c1493fb3';
const url = '/default/rdmp/export/jobs';
const token = { 'x-csrf-token': 'csrf' };
const librarian = { ...token, 'x-test-role': 'Librarians' };
const admin = { ...token, 'x-test-role': 'Admin' };
const job: ExportJobDto = {
  id,
  format: 'csv',
  status: 'queued',
  recordType: 'plan',
  filename: 'Plan - Exported Records.csv',
  createdAt: '2026-01-01T00:00:00Z',
  startedAt: null,
  completedAt: null,
  expiresAt: null,
  modifiedBefore: null,
  modifiedAfter: null,
  errorCode: null,
  errorMessage: null,
  byteLength: null,
  downloadUrl: null,
};

async function fixture(max = 16) {
  const calls: string[] = [];
  const owned = (context: ExportRequestContext, selected = id) => {
    assert.equal(context.brand.id, 'brand');
    assert.equal(context.portal, 'rdmp');
    assert.equal(context.user.id, 'user');
    assert.equal(selected, id);
  };
  const input: ExportJobInput = {
    translate: (key, brand) => (key === 'plan-title' && brand === 'default' ? 'Plan' : 'Unknown'),
    exports: {
      async createJob(context, request, filename) {
        owned(context);
        assert.deepEqual(request, { format: 'csv', recType: 'plan' });
        assert.equal(filename, job.filename);
        calls.push('create');
        return job;
      },
      async listJobs(context) {
        owned(context);
        return [job];
      },
      async getJob(context, selected) {
        if (selected === 'unknown') throw new ExportServiceError(404, 'export-not-found', 'Export not found.');
        if (selected === 'broken') throw new Error('Internal failure detail');
        owned(context, selected);
        return job;
      },
      async deleteJob(context, selected) {
        owned(context, selected);
        calls.push('delete');
      },
      async cancelJob(context, selected) {
        owned(context, selected);
        calls.push('cancel');
        return { ...job, status: 'cancelled' };
      },
      async openDownload(context, selected) {
        owned(context, selected);
        return { stream: Readable.from(['a,b\n', '1,2\n']), filename: job.filename, byteLength: 8 };
      },
    },
  };
  const controller = new ExportReadController(input as ExportReadControllerInput);
  const handlers = new Map<string, (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>>([
    ['createJob', controller.createJob.bind(controller)],
    ['listJobs', controller.listJobs.bind(controller)],
    ['getJob', controller.getJob.bind(controller)],
    ['downloadJob', controller.downloadJob.bind(controller)],
    ['deleteJob', controller.deleteJob.bind(controller)],
    ['cancelJob', controller.cancelJob.bind(controller)],
  ]);
  const server = Fastify();
  const csrf = createNativeCsrf({ origins: ['https://example.test'] });
  await server.register(rateLimit, { max, timeWindow: 60_000 });
  server.addHook('preHandler', async request => {
    resolveRequestBrand(request, { name: 'default', id: 'brand' }, 'rdmp');
    const role = request.headers['x-test-role'];
    if (typeof role === 'string')
      resolveRequestActor(request, {
        id: 'user',
        username: 'test',
        roles: [
          { id: 'local', brandId: 'brand', name: role },
          { id: 'foreign', brandId: 'other', name: 'Admin' },
        ],
      });
    request.session = { get: () => 'csrf' } as unknown as FastifyRequest['session'];
  });
  for (const declaration of exportJobRoutes) {
    const binding = { route: { declaration: { api: declaration } } } as RouteBinding;
    server.route({
      method: declaration.method.toUpperCase() as 'GET' | 'POST' | 'DELETE',
      url: declaration.path,
      config: { redboxRoute: binding },
      preHandler: declaration.csrf ? csrf.apiProtect : undefined,
      handler: handlers.get(declaration.action)!,
    });
  }
  return { server, calls };
}

describe('Fastify background export jobs', () => {
  it('limits repeated job requests before creating another export', async () => {
    const { server, calls } = await fixture(1);
    try {
      const options = { method: 'POST' as const, url, headers: librarian, payload: { format: 'csv', recType: 'plan' } };
      assert.equal((await server.inject(options)).statusCode, 202);
      assert.equal((await server.inject(options)).statusCode, 429);
      assert.deepEqual(calls, ['create']);
    } finally {
      await server.close();
    }
  });

  it('queues a CSV for the authenticated scope and serves the v1 and v2 job representations', async () => {
    const { server, calls } = await fixture();
    try {
      assert.equal((await server.inject({ method: 'GET', url })).statusCode, 401);
      const payload = { format: 'csv', recType: 'plan', userId: 'ignored', brandId: 'ignored' };
      const options = { method: 'POST' as const, url, payload, headers: librarian };
      assert.equal((await server.inject({ ...options, headers: { 'x-test-role': 'Librarians' } })).statusCode, 403);
      assert.equal((await server.inject({ ...options, payload: { ...payload, format: 'json' } })).statusCode, 400);
      const created = await server.inject({ ...options, url: url + '?debug=1' });
      assert.equal(created.statusCode, 202, created.body);
      assert.equal(created.headers.location, url + '/' + id);
      assert.equal(created.headers['cache-control'], 'private, no-store');
      assert.deepEqual(created.json(), job);
      assert.deepEqual((await server.inject({ url, headers: librarian })).json(), [job]);
      assert.deepEqual(
        (await server.inject({ url: url + '/' + id, headers: { ...librarian, 'x-redbox-api-version': '2.0' } })).json(),
        { data: job, meta: {} }
      );
      const deletion = { method: 'DELETE' as const, url: url + '/' + id };
      assert.equal((await server.inject({ ...deletion, headers: { 'x-test-role': 'Librarians' } })).statusCode, 403);
      const deleted = await server.inject({ ...deletion, headers: librarian });
      assert.equal(deleted.statusCode, 204);
      assert.equal(deleted.body, '');
      assert.deepEqual(calls, ['create', 'delete']);
    } finally {
      await server.close();
    }
  });

  it('requires CSRF, a UUID and local Admin access for cancellation', async () => {
    const { server, calls } = await fixture();
    try {
      const cancel = { method: 'POST' as const, url: url + '/' + id + '/cancel', headers: admin };
      assert.equal((await server.inject({ ...cancel, headers: { 'x-test-role': 'Admin' } })).statusCode, 403);
      assert.equal((await server.inject({ ...cancel, headers: librarian })).statusCode, 403);
      assert.equal((await server.inject({ ...cancel, url: url + '/bad/cancel' })).statusCode, 400);
      const result = await server.inject(cancel);
      assert.equal(result.statusCode, 200, result.body);
      assert.equal(result.json().status, 'cancelled');
      assert.deepEqual(calls, ['cancel']);
      const published = getMergedApiRoutes({ auth }).filter(route => route.path.includes('/export/jobs'));
      assert.deepEqual(published, [cancelExportJobRoute]);
      assert.deepEqual(published[0].extensions?.['x-redbox-roles'], ['Admin']);
    } finally {
      await server.close();
    }
  });

  it('delivers a bounded CSV attachment and returns safe job errors', async () => {
    const { server } = await fixture();
    try {
      const get = (suffix: string) =>
        server.inject({ url: url + '/' + suffix, headers: { ...librarian, 'x-redbox-api-version': '2.0' } });
      const download = await get(id + '/download');
      assert.equal(download.statusCode, 200);
      assert.equal(download.body, 'a,b\n1,2\n');
      assert.equal(download.headers['content-length'], '8');
      assert.match(String(download.headers['content-disposition']), /attachment.*Plan - Exported Records\.csv/);
      assert.equal(download.headers['content-type'], 'text/csv; charset=utf-8');
      const missing = await get('unknown');
      assert.equal(missing.statusCode, 404);
      assert.equal(missing.json().errors[0].code, 'export-not-found');
      const failed = await get('broken');
      assert.equal(failed.statusCode, 500);
      assert.doesNotMatch(failed.body, /Internal failure detail/);
    } finally {
      await server.close();
    }
  });
});
