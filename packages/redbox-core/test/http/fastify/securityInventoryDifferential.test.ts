import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { nativePolicyNames } from '../../../src/http/fastify/policies';
import { inventory, inventoryRegistration, type InventoryRoute } from './inventory-fixture';
import { securityFixture, observation } from './securityFixture';
import { productionSecurityFixture } from './securityProductionFixture';

const ordering = JSON.parse(
  readFileSync(
    path.resolve(__dirname, '../../../../../support/specs/fastify-migration/evidence/FM-004.ordering.json'),
    'utf8'
  )
);
export function inventoryUrl(pattern: string) {
  return pattern
    .replace('{/:oid}', '')
    .replace('{*tail}', '')
    .replace(/:[A-Za-z_][A-Za-z0-9_]*/g, name =>
      name === ':branding' ? 'default' : name === ':portal' ? 'rdmp' : 'value'
    )
    .replace(/\*[A-Za-z_][A-Za-z0-9_]*/g, 'value');
}
function assertPrivateExport(response: Response) {
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.equal(response.headers.get('pragma'), 'no-cache');
  assert.equal(response.headers.get('expires'), '0');
}

async function exportControls(
  native: Awaited<ReturnType<typeof securityFixture>>,
  row: InventoryRoute,
  calls: string[],
  oracleUrl: string,
  anonymous: { cookie: string; token: string }
) {
  const login = await fetch(native.url + '/__export-login', {
    method: 'POST',
    headers: { Cookie: anonymous.cookie, 'X-CSRF-Token': anonymous.token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'pilot-admin', password: 'pilot-password' }),
  });
  assert.equal(login.status, 200);
  await login.text();
  const rotated = login.headers.get('set-cookie')!.split(';')[0];
  assert.notEqual(rotated, anonymous.cookie);
  const fresh = await fetch(native.url + '/csrfToken', { headers: { Cookie: rotated } });
  assert.equal(fresh.status, 200);
  const cookie = fresh.headers.get('set-cookie')?.split(';')[0] ?? rotated;
  const token = (await fresh.json())._csrf;
  const target = native.url + inventoryUrl(row.original.path.replace(':id', '148547a6-3833-4a32-8ca7-974063a985b2'));
  const send = async (extra: Record<string, string>, method = row.method.toUpperCase()) => {
    const response = await fetch(target, {
      method,
      redirect: 'manual',
      headers: { Cookie: cookie, ...extra },
      ...(row.action === 'createJob' ? { body: JSON.stringify({ format: 'csv', recType: 'value' }) } : {}),
    });
    assertPrivateExport(response);
    return response;
  };
  const valid = { 'X-CSRF-Token': token, ...(row.action === 'createJob' ? { 'Content-Type': 'application/json' } : {}) };
  const start = calls.length;
  if (row.action === 'createJob') {
    // The parser runs before authentication. Keep the native browser cookie local
    // and exercise the mounted Express parser independently without credentials.
    const marker = 'private-export-parser-input';
    const json = JSON.stringify({ format: 'csv', recType: marker });
    const oversized = json.padEnd(1024 * 1024 + 1, ' ');
    for (const [status, type, body] of [
      [400, 'application/json', '{'],
      [400, 'application/json', json.slice(0, -1)],
      [413, 'application/json', oversized],
      [415, 'application/json; charset=iso-8859-1', json],
    ] as const) {
      for (const [url, credentials] of [
        [target, { Cookie: cookie, 'X-CSRF-Token': token }],
        [oracleUrl + inventoryUrl(row.original.path), {}],
      ] as const) {
        const rejected = await fetch(url, {
          method: 'POST',
          redirect: 'manual',
          headers: { ...credentials, 'Content-Type': type },
          body,
        });
        const text = await rejected.text();
        assert.equal(rejected.status, status);
        assertPrivateExport(rejected);
        assert.match(rejected.headers.get('content-type') ?? '', /^application\/json\b/i);
        assert(!text.includes(marker), 'Export parser reflected caller data in the body');
        rejected.headers.forEach(value => assert(!value.includes(marker), 'Export parser reflected a header value'));
        assert.deepEqual(JSON.parse(text), { message: 'Invalid request', details: '' });
        assert.equal(calls.length, start, 'Rejected export input must not reach the domain service');
      }
    }
  }
  const mixed = await send({ ...valid, Authorization: 'Bearer pilot-api-token' });
  assert.equal(mixed.status, 403);
  assert.equal(await mixed.text(), '');
  if (row.method !== 'get') {
    const denied = await send({ ...valid, 'X-CSRF-Token': 'invalid' });
    assert.equal(denied.status, 403);
    assert.match(await denied.text(), /Invalid CSRF token/);
  }
  assert.equal(calls.length, start);
  const admitted = await send(valid);
  assert.equal(admitted.status, row.action === 'createJob' ? 202 : row.action === 'deleteJob' ? 204 : 200);
  const body = await admitted.text();
  assert.deepEqual(calls.slice(start), [row.action === 'downloadJob' ? 'openDownload' : row.action]);
  if (row.action === 'downloadJob') {
    assert.equal(body, 'id\n1\n');
    assert.match(admitted.headers.get('content-disposition')!, /jobs\.csv/);
    const head = await send(valid, 'HEAD');
    assert.equal(head.status, 200);
    assert.equal(await head.text(), '');
    assert.deepEqual(calls.slice(start), ['openDownload', 'openDownload']);
  }
  if (row.action === 'cancelJob') {
    const mongo = native.mongo!;
    await mongo.identities.update('user', { id: mongo.user.id }, { roles: [mongo.reader.id] });
    for (const value of [token, 'invalid']) {
      const reader = await send({ 'X-CSRF-Token': value });
      assert.equal(reader.status, 403);
      assert.equal(await reader.text(), '');
    }
    assert.deepEqual(calls.slice(start), ['cancelJob']);
  }
}

// Page caching is a later task. Compare all security headers and exact body/status.
async function securityObservation(response: Response) {
  const value = await observation(response);
  delete (value.headers as any)['cache-control'];
  return value;
}
describe('FM-016 FM-002 inventory differential against production PortalHttp composition', function () {
  this.timeout(45000);
  let oracle: Awaited<ReturnType<typeof productionSecurityFixture>>;
  let oracleToken: { cookie: string; token: string };
  let openOracle: Awaited<ReturnType<typeof productionSecurityFixture>>;
  it('covers every ordered declaration and requires native support for each named policy', () => {
    assert.equal(inventory.routes.length, 450);
    const ordered = new Set<string>(ordering.routes.map((row: { name: string }) => row.name));
    assert.equal(ordered.size, ordering.routes.length);
    assert.equal(ordered.size, inventory.routes.length);
    const supported = new Set<string>(nativePolicyNames);
    for (const row of inventory.routes) {
      assert(ordered.delete(row.name), row.name);
      for (const policy of row.access.effectivePolicies)
        if (policy !== false) assert(supported.has(policy), row.name + ' requires ' + policy);
    }
    assert.equal(ordered.size, 0);
  });

  it('covers the complete private export job family', () => {
    assert.deepEqual(inventory.routes.filter(row => row.implementation.file.endsWith('/exportJobs.ts'))
      .map(row => row.action).sort(), ['cancelJob', 'createJob', 'deleteJob', 'downloadJob', 'getJob', 'listJobs']);
  });

  before(async () => {
    oracle = await productionSecurityFixture();
    openOracle = await productionSecurityFixture(undefined, true);
    const response = await fetch(openOracle.url + '/csrfToken');
    oracleToken = { cookie: response.headers.get('set-cookie')!.split(';')[0], token: (await response.json())._csrf };
  });
  after(async () => {
    await openOracle?.close();
    await oracle?.close();
  });
  it('asserts independent production denials for anonymous, invalid, foreign-brand and same-brand wrong-role actors', async () => {
    const statuses = [];
    for (const token of [undefined, 'invalid-token', 'foreign-token', 'wrong-role-token', 'pilot-api-token']) {
      const response = await fetch(oracle.url + '/default/rdmp/api/named-query', {
        headers: token ? { Authorization: 'Bearer ' + token } : undefined,
      });
      statuses.push(response.status);
      await response.text();
    }
    assert.deepEqual(statuses, [401, 401, 403, 403, 200]);
  });
  for (const path of ['/home', '/user/login'])
    it(`retains the real public-page foreign-brand action denial on ${path}`, async () => {
      const response = await fetch(openOracle.url + '/default/rdmp' + path, {
        headers: { Authorization: 'Bearer foreign-token' },
      });
      assert.equal(response.status, 403);
      assert.equal(await response.text(), '');
    });
  it('reaches the named-query action Admin check with open path rules', async () => {
    const before = openOracle.domainCalls.length;
    const response = await fetch(openOracle.url + '/default/rdmp/api/named-query/value', {
      method: 'DELETE',
      headers: { Authorization: 'Bearer wrong-role-token' },
    });
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { message: 'Access Denied', details: '' });
    assert.equal(openOracle.domainCalls.length, before, 'Action denial must precede domain collaborators');
  });
  for (const [family, action, query, body] of [
    ['pages', 'view', '', undefined],
    ['pages', 'edit', '', undefined],
    ['recordReads', 'getMeta', '', undefined],
    ['datastreamReads', 'listDatastreams', '', undefined],
    ['datastreamWrites', 'addDataStreams', '', undefined],
    ['recordMutations', 'deleteRecord', '', undefined],
    ['pageAssets', 'getFormCompiledItems', '', undefined],
    ['configuredActions', 'callService', '', {}],
  ] as const)
    it(`retains ${family}/${action} object or configured authorization with open path rules`, async () => {
      const row = inventory.routes.find(
        row => row.implementation.file.endsWith('/' + family + '.ts') && row.action === action
      )!;
      assert(row, family + '/' + action);
      const native = await securityFixture(true, {
        routes: [inventoryRegistration(row)],
        mongo: true,
        productionRules: true,
        openPaths: true,
        action: openOracle.action(row),
      });
      try {
        const acquired = await fetch(native.url + '/csrfToken');
        const nativeToken = {
          cookie: acquired.headers.get('set-cookie')!.split(';')[0],
          token: (await acquired.json())._csrf,
        };
        for (const token of ['foreign-token', 'wrong-role-token']) {
          const responses = [];
          for (const [fixture, csrf] of [
            [openOracle, oracleToken],
            [native, nativeToken],
          ] as const) {
            const response = await fetch(fixture.url + inventoryUrl(row.original.path) + query, {
              method: row.method === 'all' ? 'GET' : row.method.toUpperCase(),
              redirect: 'manual',
              headers: {
                Authorization: 'Bearer ' + token,
                Cookie: csrf.cookie,
                'X-CSRF-Token': csrf.token,
                ...(body ? { 'Content-Type': 'application/json' } : {}),
              },
              ...(body ? { body: JSON.stringify(body) } : {}),
            });
            responses.push(await securityObservation(response));
          }
          assert.equal(responses[0].status, 403);
          assert.deepEqual(responses[1], responses[0]);
        }
      } finally {
        await native.close();
      }
    });

  for (const openPaths of [false, true])
    for (const row of inventory.routes)
      it(`${openPaths ? 'unrestricted path rules' : 'Admin path rule'} ${row.name} ${row.method.toUpperCase()} ${row.path}`, async () => {
        const selectedOracle = openPaths ? openOracle : oracle;
        const exportJob = row.implementation.file.endsWith('/exportJobs.ts');
        const registration = inventoryRegistration(row);
        const order = ordering.routes.find((route: any) => route.name === row.name);
        assert(order);
        assert.deepEqual(registration.effectivePolicies, order.policies);
        const native = await securityFixture(true, {
          routes: [registration],
          mongo: true,
          productionRules: true,
          openPaths,
          action: selectedOracle.action(row),
          defaults: order.beforePolicies !== 'None beyond shared prefix and route matching.',
        });
        try {
          const response = openPaths ? await fetch(native.url + '/csrfToken') : undefined;
          const nativeToken = response && {
            cookie: response.headers.get('set-cookie')!.split(';')[0],
            token: (await response.json())._csrf,
          };
          const oracleResponse = openPaths ? await fetch(selectedOracle.url + '/csrfToken') : undefined;
          const rowOracleToken = oracleResponse && {
            cookie: oracleResponse.headers.get('set-cookie')!.split(';')[0],
            token: (await oracleResponse.json())._csrf,
          };
          for (const token of [undefined, 'invalid-token', 'foreign-token', 'wrong-role-token', 'pilot-api-token']) {
            const request = {
              method: row.method === 'all' ? 'POST' : row.method.toUpperCase(),
              headers: token ? { Authorization: 'Bearer ' + token } : undefined,
              redirect: 'manual' as const,
            };
            const route = inventoryUrl(row.original.path);
            const credentials = (value: { cookie: string; token: string } | undefined) => ({
              ...request,
              headers: { ...request.headers, ...(value ? { Cookie: value.cookie, 'X-CSRF-Token': value.token } : {}) },
            });
            const callsBefore = selectedOracle.domainCalls.length;
            const exportStart = selectedOracle.exportCalls.length;
            const expectedResponse = await fetch(selectedOracle.url + route, credentials(rowOracleToken || undefined));
            if (exportJob) assertPrivateExport(expectedResponse);
            const expected = await securityObservation(expectedResponse);
            const actualResponse = await fetch(native.url + route, credentials(nativeToken || undefined));
            if (exportJob) {
              assertPrivateExport(actualResponse);
              assert.equal(selectedOracle.exportCalls.length, exportStart, 'Neither host may call the export service');
              if (token === 'pilot-api-token' || (openPaths && token === 'wrong-role-token')) {
                assert.equal(expected.status, 403);
                assert.equal(expected.text, '');
              }
            }
            const actual = await securityObservation(actualResponse);
            const adminFamilies = [
              'adminOperations',
              'brandingOperations',
              'brandingUploads',
              'figshareAdministration',
              'identityLinks',
              'queryWrites',
              'siemWrites',
              'vocabularyAdministration',
              'vocabularyIntegrations',
              'integrationOperations',
            ];
            const family = row.implementation.file.split('/').at(-1)!.replace('.ts', '');
            if (
              openPaths &&
              token === 'wrong-role-token' &&
              (adminFamilies.includes(family) ||
                (family === 'identityAdministration' && row.controller !== 'UserController'))
            ) {
              assert.equal(expected.status, 403, 'Independent action-level Admin denial');
              assert.equal(
                selectedOracle.domainCalls.length,
                callsBefore,
                'Admin action denial must precede domain work'
              );
            }
            // Token entropy is not deterministic; retain the real save/origin check.
            if (row.path === '/csrfToken' && actual.status === 200 && expected.status === 200) {
              assert.match(JSON.parse(actual.text)._csrf, /^[a-f0-9]{64}$/);
              assert.match(JSON.parse(expected.text)._csrf, /^[a-f0-9]{64}$/);
              actual.text = expected.text;
            }
            assert.deepEqual(actual, expected, `${row.name}: ${token ?? 'anonymous'}`);
          }
          if (exportJob && openPaths) {
            assert(nativeToken);
            await exportControls(native, row, selectedOracle.exportCalls, selectedOracle.url, nativeToken);
          }
        } finally {
          await native.close();
        }
      });

  for (const mutation of ['mount', 'policy'] as const)
    it(`rejects the ${mutation} negative control in a physical temporary production copy`, async () => {
      const altered = await productionSecurityFixture(mutation);
      try {
        const target = '/default/rdmp/api/named-query';
        const request = {
          redirect: 'manual' as const,
          headers: { Authorization: 'Bearer ' + (mutation === 'mount' ? 'pilot-api-token' : 'wrong-role-token') },
        };
        const baseline = await securityObservation(await fetch(oracle.url + target, request));
        const changed = await securityObservation(await fetch(altered.url + target, request));
        assert.equal(baseline.status, mutation === 'mount' ? 200 : 403);
        assert.notDeepEqual(changed, baseline, 'The inventory comparison must reject a changed production binding');
        assert.equal(changed.status, mutation === 'mount' ? 404 : 200);
      } finally {
        await altered.close();
      }
    });
});
