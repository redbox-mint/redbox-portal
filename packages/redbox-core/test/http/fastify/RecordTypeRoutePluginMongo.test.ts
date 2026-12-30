import assert from 'node:assert/strict';
import { appendFile, readFile } from 'node:fs/promises';
import { request, type IncomingHttpHeaders } from 'node:http';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { browserFormConfigRoutes, formConfigApiRoutes } from '../../../src/api-routes/groups/form-config.js';
import { isRecord } from '../../../src/api-routes/helpers.js';
import { coreRouteName } from '../../../src/http/fastify/routes.js';
import { referenceReadDeclarations } from '../../../src/http/referenceRoutes.js';
import { recordTypeApiRoutes } from '../../../src/api-routes/groups/recordtypes.js';
import { sourcePath } from '../../support/source-paths.js';
import { referenceProductionFixture, referenceOrigin } from './referenceProductionFixture.js';

const csrfResponse = z.object({ _csrf: z.string() });
const formConfigRouteNames = new Set(
  [...formConfigApiRoutes, ...browserFormConfigRoutes].map(route => coreRouteName(route.method, route.path))
);

function wire(url: string, method: string, headers: Record<string, string>, body = '') {
  return new Promise<{ status: number; headers: IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const outgoing = request(
      url,
      { method, headers: { ...headers, ...(body ? { 'Content-Length': String(Buffer.byteLength(body)) } : {}) } },
      response => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('error', reject);
        response.on('end', () =>
          resolve({ status: response.statusCode!, headers: response.headers, body: Buffer.concat(chunks).toString() })
        );
      }
    );
    outgoing.on('error', reject);
    outgoing.end(body);
  });
}

async function observe(policy: 'default' | 'reduced' | 'csrf') {
  const configuration = policy === 'reduced' ? { '*': ['noCache', 'brandingAndPortal'] } : undefined;
  const fixture = await referenceProductionFixture(true, configuration, undefined, {
    declarations: policy === 'default' ? referenceReadDeclarations : recordTypeApiRoutes,
    artifacts:
      policy === 'csrf'
        ? async (_directory, provider) => {
            const [get] = recordTypeApiRoutes;
            const replacement = {
              name: coreRouteName(get.method, get.path),
              method: get.method,
              path: get.path,
              controller: get.controller,
              action: get.action,
              replaces: true,
              access: {
                kind: 'policies',
                names: ['nocache', 'brandingandportal', 'iswebserviceauthenticated', 'brandactor', 'checkauth'],
              },
              csrf: true,
            };
            await appendFile(
              join(provider, 'index.cjs'),
              `
const register = exports.registerRedboxExtension;
const { getRecordTypeRoute } = require(${JSON.stringify(fileURLToPath(new URL('../../../src/api-routes/groups/recordtypes.js', import.meta.url)))});
const route = { ...${JSON.stringify(replacement)}, api: { ...getRecordTypeRoute, csrf: true } };
exports.registerRedboxExtension = () => ({ ...register(), routes: [route] });
`
            );
          }
        : undefined,
  });
  try {
    const responses: Record<string, Awaited<ReturnType<typeof wire>>> = {};
    const observeRequest = async (
      label: string,
      path: string,
      method = 'GET',
      headers: Record<string, string> = { Authorization: 'Bearer pilot-api-token' }
    ) => {
      const response = await wire(fixture.url + path, method, headers);
      for (const name of ['date', 'connection', 'keep-alive', 'x-request-id']) delete response.headers[name];
      if (Array.isArray(response.headers['set-cookie']))
        response.headers['set-cookie'] = response.headers['set-cookie'].map(cookie =>
          cookie.replace(/^([^=]+)=[^;]*/, '$1=<session>').replace(/Expires=[^;]+/i, 'Expires=<time>')
        );
      response.body = response.body.replace(/"(createdAt|updatedAt)":"[^"]*"/g, '"$1":"<time>"');
      responses[label] = response;
    };
    const list = '/default/rdmp/api/recordtypes';
    const get = list + '/get';
    const valid = get + '?name=dataRecord';
    const invalid = get + '?name[toString]=dataRecord';
    const bearer = { Authorization: 'Bearer pilot-api-token' };
    await observeRequest('valid', valid);
    await observeRequest('missing', get + '?name=missing');
    await observeRequest('invalid', invalid);
    await observeRequest('anonymous', invalid, 'GET', {});
    await observeRequest('unknown-brand', invalid.replace('/default/', '/missing/'), 'GET', {});
    if (policy === 'reduced') await observeRequest('anonymous-valid', valid, 'GET', {});
    if (policy === 'default') {
      await observeRequest('list-v1', list);
      await observeRequest('list-v2', list + '?apiVersion=2.0');
      await observeRequest('get-v2', valid, 'GET', { ...bearer, 'X-ReDBox-API-Version': '2.0' });
      await observeRequest('head', valid, 'HEAD');
      await observeRequest('options', valid, 'OPTIONS', {});
      await observeRequest('malformed-capture', valid.replace('/default/', '/%FF/'), 'OPTIONS', {});
      for (const method of ['GET', 'HEAD']) {
        await observeRequest('conditional-' + method, valid, method, { ...bearer, 'If-None-Match': '*' });
        await observeRequest('conditional-error-' + method, invalid, method, { ...bearer, 'If-None-Match': '*' });
        await observeRequest('modified-since-' + method, valid, method, {
          ...bearer,
          'If-Modified-Since': 'Wed, 01 Jan 2100 00:00:00 GMT',
        });
      }
    }
    if (policy !== 'reduced') {
      const token = await wire(fixture.url + '/csrfToken', 'GET', {});
      assert(token.headers['set-cookie']?.[0]);
      const { _csrf } = csrfResponse.parse(JSON.parse(token.body));
      const login = await wire(
        fixture.url + '/user/login_local',
        'POST',
        {
          Cookie: token.headers['set-cookie'][0].split(';')[0],
          Origin: referenceOrigin,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        new URLSearchParams({ username: 'pilot-admin', password: 'pilot-password', _csrf }).toString()
      );
      assert.equal(login.status, 302, login.body);
      assert(login.headers['set-cookie']?.[0]);
      const cookie = { Cookie: login.headers['set-cookie'][0].split(';')[0], Origin: referenceOrigin };
      await observeRequest('session-without-csrf', invalid, 'GET', cookie);
      const refreshed = await wire(fixture.url + '/csrfToken', 'GET', cookie);
      const { _csrf: csrf } = csrfResponse.parse(JSON.parse(refreshed.body));
      await observeRequest('session-with-csrf', invalid, 'GET', { ...cookie, 'X-CSRF-Token': csrf });
      await observeRequest('session-brand-first', invalid.replace('/default/', '/missing/'), 'GET', cookie);
    }
    // The golden records the order of the historical reference routes within the live host.
    const bindings = fixture.portal.installation.routePlan.bindings
      .filter(binding => !formConfigRouteNames.has(binding.route.declaration.name))
      .map(binding => ({
        name: binding.route.declaration.name,
        method: binding.method,
        url: binding.path.url,
        kind: binding.kind,
      }));
    const registered = fixture.host.registeredRoutes().filter(route => !formConfigRouteNames.has(route.name));
    return { responses, bindings, registered };
  } finally {
    await fixture.close();
  }
}

// The golden predates six optional RecordType fields. The seeded row leaves them
// unset, so Prisma emits nulls in field order. Keep the rest of the wire bytes intact.
function includeRecordTypeFields(responses: Record<string, unknown>) {
  const valid = responses.valid;
  assert(isRecord(valid) && typeof valid.body === 'string');
  const original = valid.body;
  const record = original
    .replace('"dashboard":null,', '"dashboard":null,"definitionSettings":null,"deleteRoles":null,')
    .replace('"hooks":null,', '"hooks":null,"integrationStatus":null,"packageName":null,')
    .replace('"recordValidation":null,', '"recordValidation":null,"refreshManaged":null,')
    .replace('"transferResponsibility":null,', '"transferResponsibility":null,"workflowGuards":null,');
  const extraBytes = Buffer.byteLength(record) - Buffer.byteLength(original);
  for (const [label, response] of Object.entries(responses)) {
    assert(isRecord(response) && typeof response.body === 'string' && isRecord(response.headers));
    // HEAD carries the corresponding GET length without a body.
    if (label !== 'head' && label !== 'modified-since-HEAD' && !response.body.includes(original)) continue;
    response.body = response.body.replace(original, record);
    response.headers['content-length'] = String(Number(response.headers['content-length']) + extraBytes);
  }
}

const goldenPath = sourcePath(import.meta.dirname, 'fixtures/golden/recordTypeRoutePlugin.json');
const digest = (ordered: readonly object[]) => createHash('sha256').update(JSON.stringify(ordered)).digest('hex');
describe('MOD-12 RecordTypes route plugin production parity', function () {
  this.timeout(30000);

  for (const policy of ['default', 'reduced', 'csrf'] as const)
    it('retains bytes and registration order under ' + policy + ' policies', async function () {
      if (!process.env.HTTP_PILOT_TEST_MONGO_URL || !process.env.HTTP_READ_SOLR_PORT) this.skip();
      const actual = await observe(policy);
      const golden: unknown = JSON.parse(await readFile(goldenPath, 'utf8'));
      assert(isRecord(golden) && isRecord(golden.cases));
      const expected = golden.cases[policy];
      assert(isRecord(expected) && isRecord(expected.responses));
      includeRecordTypeFields(expected.responses);
      assert.deepEqual(actual.responses, expected.responses);
      assert.equal(digest(actual.bindings), expected.bindingsDigest);
      assert.equal(digest(actual.registered), expected.registeredDigest);
      const corruptions = [
        { status: 201 },
        { headers: { ...actual.responses.valid.headers, 'content-length': '0' } },
        { body: actual.responses.valid.body + ' ' },
      ];
      for (const change of corruptions) {
        const corrupted = { ...actual.responses, valid: { ...actual.responses.valid, ...change } };
        assert.throws(() => assert.deepEqual(corrupted, expected.responses), { code: 'ERR_ASSERTION' });
      }
      assert.notEqual(digest(actual.bindings.toReversed()), expected.bindingsDigest);
      assert.notEqual(digest(actual.registered.toReversed()), expected.registeredDigest);
    });
});
