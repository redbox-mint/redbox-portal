import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { Server } from 'node:http';
import { after, before, test } from 'node:test';
import express from 'express';
import { mountPrototype, prototypePolicies } from './express';
import { Services } from '../../../../packages/redbox-core/src/services/RecordsService';
import { relatedPipeline } from '../../../../packages/redbox-core/test/related-records/ownedRecords';
import { fixtureContracts, recordFor } from './fixtures';
import { metadataTypeName } from './renderer';
import type { ReadRecord } from './access';

let server: Server | undefined;
let auditCount = 0;
let origin: string;
let reads = 0;
let record: ReadRecord;
let richType: string;
const seenPolicies: string[] = [];

before(async () => {
  const contracts = await fixtureContracts();
  record = recordFor(contracts[1]);
  richType = metadataTypeName(contracts[1]);
  const recordsService = new Services.Records(relatedPipeline());
  const app = express();
  app.use(express.json());
  const router = express.Router();
  mountPrototype(router, contracts, {
    getMeta: async oid => {
      reads++;
      return oid === record.redboxOid ? record : null;
    },
    hasViewAccess: recordsService.hasViewAccess.bind(recordsService),
  }, {
    portals: ['rdmp'],
    branding: {
      async getBrand(lookup) {
        if (!('name' in lookup) || !['default', 'other'].includes(lookup.name)) return null;
        return { name: lookup.name, id: 'brand-' + lookup.name };
      },
    },
    async authenticate(req) {
      const token = req.get('authorization');
      if (!['Bearer reader', 'Bearer stranger', 'Bearer route-denied'].includes(token ?? '')) return false;
      const username = token === 'Bearer stranger' ? 'stranger' : 'reader';
      const id = token === 'Bearer route-denied' ? 'other-role' : 'viewer-role';
      return { id: username + '-id', username, roles: ['brand-default', 'brand-other'].map(brandId => ({ id, brandId })) };
    },
    defaultUnauthenticatedRole: () => ({ id: 'guest' }),
    pathRules: {
      getRulesFromPath: (_path, brand) => [{ role: 'viewer-role', branding: brand.id!, can_read: true }],
      canRead: (_rules, roles) => roles.some(role => role.id === 'viewer-role'),
    },
    async emitRequestFailure() { auditCount++; },
  }, name => seenPolicies.push(name));
  app.use(router);
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected an ephemeral HTTP port.');
  origin = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  const active = server;
  if (active?.listening) await new Promise<void>((resolve, reject) => {
    active.close(error => error ? reject(error) : resolve());
    active.closeAllConnections();
  });
});

async function request(method: string, route: string, token?: string, body?: unknown) {
  const response = await fetch(`${origin}${route}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : undefined, headers: response.headers };
}

test('dispatches Yoga through Express with the existing API policy chain and bearer authentication', async () => {
  assert.deepEqual(prototypePolicies, ['nocache', 'brandingandportal', 'iswebserviceauthenticated', 'brandactor', 'checkauth']);
  const start = reads;
  seenPolicies.length = 0;
  const response = await request('POST', '/default/rdmp/api/graphql', 'reader', {
    query: `{ record(oid: "draft") { oid metadata { ... on ${richType} { title } } } }`,
  });
  assert.equal(response.status, 200);
  assert.equal(response.body.errors, undefined, JSON.stringify(response.body));
  assert.equal(response.body.data.record.oid, 'draft');
  assert.deepEqual(seenPolicies, prototypePolicies);
  assert.equal(reads - start, 1);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
});

test('blocks unauthenticated and route-denied requests before storage access', async () => {
  for (const token of [undefined, 'route-denied']) {
    const start = reads;
    const response = await request('POST', '/default/rdmp/api/graphql', token, {
      query: '{ record(oid: "draft") { oid } }',
    });
    assert.equal(response.status, token ? 403 : 401);
    assert.equal(auditCount, token ? 1 : 0);
    assert.equal(reads, start);
  }
});

test('preserves record denial and brand isolation through GraphQL and projection HTTP routes', async () => {
  const denied = await request('POST', '/default/rdmp/api/graphql', 'stranger', {
    query: '{ record(oid: "draft") { oid } }',
  });
  assert.equal(denied.body.data.record, null);
  assert.equal(denied.body.errors[0].extensions.code, 'RECORD_FORBIDDEN');
  const crossBrand = await request('POST', '/other/rdmp/api/graphql', 'reader', {
    query: '{ record(oid: "draft") { oid } }',
  });
  assert.equal(crossBrand.body.errors[0].extensions.code, 'RECORD_NOT_FOUND');
  assert.equal((await request('GET', '/default/rdmp/api/record-metadata-projection/draft', 'stranger')).status, 403);
  assert.equal((await request('GET', '/other/rdmp/api/record-metadata-projection/draft', 'reader')).status, 404);
});

test('preserves full default metadata and applies projection only when fields is supplied', async () => {
  const start = reads;
  const full = await request('GET', '/default/rdmp/api/record-metadata-projection/draft', 'reader');
  assert.deepEqual(full.body, { data: record.metadata, meta: { oid: 'draft' } });
  const selected = await request(
    'GET',
    '/default/rdmp/api/record-metadata-projection/draft?fields=%2Ftitle,%2Fcontributors%2Fname',
    'reader'
  );
  assert.deepEqual(selected.body.data, {
    title: record.metadata.title,
    contributors: [{ name: 'Stored historical value' }, { name: 'Stored historical value' }],
  });
  assert.equal(reads - start, 2);
});

test('bounds response size and rejects malformed projection input', async () => {
  const original = record;
  record = { ...record, metadata: { ...record.metadata, title: 'x'.repeat(270_000) } };
  try {
    const graphql = await request('POST', '/default/rdmp/api/graphql', 'reader', {
      query: `{ record(oid: "draft") { metadata { ... on ${richType} { title } } } }`,
    });
    assert.equal(graphql.status, 413);
    const rest = await request('GET', '/default/rdmp/api/record-metadata-projection/draft?fields=%2Ftitle', 'reader');
    assert.equal(rest.status, 413);
  } finally {
    record = original;
  }
  assert.equal(
    (await request('GET', '/default/rdmp/api/record-metadata-projection/draft?fields=title', 'reader')).status,
    400
  );
});
