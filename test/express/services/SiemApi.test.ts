const { portalFixture: fixture, current } = require('../../helpers/portalFixture.cjs');
import { mongoDatabase } from '@researchdatabox/redbox-core/dist/persistence/runtime';
import { escapeRegExp } from 'lodash';
import { prismaDatabase } from '@researchdatabox/redbox-core/dist/persistence/runtime';
import { prismaModelFilter } from '@researchdatabox/redbox-core/dist/persistence/prisma/modelFilter';

async function model(name: string): Promise<any> {
  const client = name === 'IntegrationAudit'
    ? await prismaDatabase(current().owner, 'redboxStorage')
    : await prismaDatabase(current().owner, 'mongodb');
  return (client.orm as any)[name.toLowerCase()];
}
function predicate(input: any = {}): any {
  if (typeof input === 'string') return { _id: input };
  return Object.fromEntries(
    Object.entries(input.where ?? input).map(([key, value]: [string, any]) => {
      if (['or', 'and'].includes(key)) return ['$' + key, value.map(predicate)];
      if (Array.isArray(value)) value = { $in: value };
      else if (value && typeof value.startsWith === 'string') value = { $regex: '^' + escapeRegExp(value.startsWith) };
      else if (value && typeof value === 'object' && typeof value.contains === 'string')
        value = { $regex: escapeRegExp(value.contains) };
      else if (value && typeof value === 'object' && !(value instanceof Date))
        value = Object.fromEntries(
          Object.entries(value).map(([op, v]) => [
            { in: '$in', nin: '$nin', '!=': '$ne', '>': '$gt', '>=': '$gte', '<': '$lt', '<=': '$lte' }[op] ?? op,
            v,
          ])
        );
      return [key === 'id' ? '_id' : key, value];
    })
  );
}
function snapshot(row: any): any {
  if (!row) return null;
  const { _id, ...values } = row;
  return { ...values, id: _id };
}
function order(value: any): any {
  if (!value) return undefined;
  const parts =
    typeof value === 'string'
      ? value.split(',').map((v: string) => {
          const [field, direction = 'ASC'] = v.trim().split(/\s+/);
          return { [field]: direction };
        })
      : Array.isArray(value)
        ? value
        : [value];
  return Object.assign(
    {},
    ...parts.map((part: any) =>
      Object.fromEntries(
        Object.entries(part).map(([k, v]) => [k === 'id' ? '_id' : k, v === 'DESC' || v === -1 ? -1 : 1])
      )
    )
  );
}
async function fixtureRows(name: string, where: any = {}, options: any = {}): Promise<any[]> {
  let query = (await model(name)).where(prismaModelFilter(predicate(where)));
  if (options.sort ?? where.sort) query = query.orderBy(order(options.sort ?? where.sort));
  if (options.skip) query = query.offset(options.skip);
  if (options.limit) query = query.limit(options.limit);
  return (await query.all().toArray()).map(snapshot);
}
async function fixtureCreate(name: string, values: any): Promise<any> {
  const { id, ...data } = values;
  return snapshot(
    await (
      await model(name)
    ).create({
      ...data,
      ...(id ? { _id: id } : {}),
      createdAt: data.createdAt ?? new Date().toISOString(),
      updatedAt: data.updatedAt ?? new Date().toISOString(),
    })
  );
}
async function fixtureRemove(name: string, where: any): Promise<any[]> {
  const rows = await fixtureRows(name, where),
    entity = await model(name);
  for (const row of rows) await entity.where(prismaModelFilter({ _id: row.id })).delete();
  return rows;
}
import { randomUUID } from 'node:crypto';
import { expect } from 'chai';
import { firstValueFrom } from 'rxjs';
import { normalizeSiemConfiguration } from '@researchdatabox/sails-ng-common';

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function object(value: unknown): Record<string, unknown> {
  if (!isObject(value)) throw new Error('Expected API object');
  return value;
}

describe('SIEM authenticated HTTP API', function () {
  const prefix = `siem-api-${randomUUID()}`;
  const eventIds = Array.from({ length: 4 }, (_, index) => `${prefix}-${index}`);
  // Keep failed monitoring fixtures out of the live retry worker's eligible set.
  const nextEligibleAt = new Date(Date.now() + 86400000).toISOString();
  let token: string;
  let brand: ReturnType<typeof fixture.services.BrandingService.getDefault>;
  let attemptedSave = false;
  let collection: any, query: any, originalConfig: any[] | undefined;
  let adminId: string, nativeAdminId: any;
  let originalAdminToken: string | null | undefined;

  async function request(path: string, method = 'GET', body?: unknown) {
    const response = await fetch(`http://127.0.0.1:${fixture.config.port}/default/rdmp/api/siem/${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'X-ReDBox-Api-Version': '2.0', 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json: unknown = await response.json();
    const envelope = object(json);
    return { status: response.status, data: object(envelope.data ?? envelope) };
  }

  before(async function () {
    brand = fixture.services.BrandingService.getDefault();
    const db = await mongoDatabase(current().owner, 'mongodb');
    const nativeBrand = await db.collection('brandingconfig').findOne({ name: brand.name });
    if (!nativeBrand) throw new Error('Missing SIEM brand');
    collection = db.collection('appconfig');
    query = { branding: nativeBrand._id, configKey: 'siem' };
    originalConfig = await collection.find(query).toArray();
    // Install a per-suite credential through the real bearer-key service.
    const configuredToken = randomUUID();
    if (typeof configuredToken !== 'string' || !configuredToken) throw new Error('Missing integration admin token');
    const adminUsername = process.env.REDBOX_ADMIN_USER ?? current().config.brandingConfigurationDefaults.auth.local.default.adminUser;
    if (typeof adminUsername !== 'string' || !adminUsername) throw new Error('Missing configured admin username');
    const admin = await db.collection('user').findOne({ username: adminUsername });
    if (!admin) throw new Error('Missing bootstrapped integration admin');
    nativeAdminId = admin._id;
    originalAdminToken = admin.token;
    adminId = String(nativeAdminId);
    await firstValueFrom(fixture.services.UsersService.setUserKey(adminId, configuredToken));
    token = configuredToken;
    for (const [index, eventId] of eventIds.entries()) {
      await fixtureCreate("SecurityEvent", {
        eventId,
        brandId: brand.id,
        eventType: prefix,
        category: 'authentication',
        severity: 'warning',
        occurredAt: `2026-01-01T00:00:0${index}.000Z`,
        source: 'SiemApi.test',
        deliveryState: 'failed',
        nextEligibleAt,
      });
      await fixtureCreate("SiemDeliveryAttempt", {
        eventId: eventIds[0],
        brandId: brand.id,
        destinationId: prefix,
        adapterType: 'cef',
        attemptNumber: index + 1,
        status: 'failed',
        startedAt: `2026-01-01T00:00:0${index}.000Z`,
      });
    }
    await fixtureCreate("SecurityEvent", {
      eventId: `${prefix}-foreign`,
      brandId: 'foreign-brand',
      eventType: prefix,
      category: 'authentication',
      severity: 'warning',
      occurredAt: '2026-01-01T00:00:09.000Z',
      source: 'SiemApi.test',
      deliveryState: 'failed',
      nextEligibleAt,
    });
  });

  after(async function () {
    const errors: unknown[] = [];
    for (const restore of [
      () => fixtureRemove("SecurityEvent", { eventId: [...eventIds, prefix + '-foreign'] }),
      () => fixtureRemove("SiemDeliveryAttempt", { eventId: eventIds[0] }),
      async () => {
        if (!attemptedSave || !originalConfig) return;
        await collection.deleteMany(query);
        if (originalConfig.length) await collection.insertMany(originalConfig);
        await fixture.services.AppConfigService.bootstrap();
      },
      async () => {
        if (!adminId) return;
        const users = (await mongoDatabase(current().owner, 'mongodb')).collection('user');
        // Restore the stored hash without rehashing, including absent and null values.
        const result = await users.updateOne({ _id: nativeAdminId }, originalAdminToken === undefined
          ? { $unset: { token: '' } } : { $set: { token: originalAdminToken } });
        expect(result.matchedCount).to.equal(1);
      },
    ]) {
      try { await restore(); } catch (error) { errors.push(error); }
    }
    if (errors.length) throw new AggregateError(errors, 'SIEM cleanup failed');
  });

  it('denies HTTP API access without a bearer token', async function () {
    const response = await fetch(`http://127.0.0.1:${fixture.config.port}/default/rdmp/api/siem/config`, {
      headers: { 'X-ReDBox-Api-Version': '2.0', 'Content-Type': 'application/json' },
    });
    expect(response.status).to.equal(401);
    expect(response.headers.get('www-authenticate')).to.equal('Bearer');
    expect(await response.json()).to.deep.equal({ message: 'Authentication required', details: '' });
  });

  it('returns disjoint event pages for the failed filter and enforces request brand', async function () {
    const pages = [];
    for (const offset of [0, 2]) {
      const result = await request(
        `events?eventType=${prefix}&deliveryState=failed&limit=2&offset=${offset}&brandId=foreign-brand`
      );
      expect(result.status).to.equal(200);
      expect(result.data.total).to.equal(4);
      const rows = result.data.rows;
      if (!Array.isArray(rows)) throw new Error('Expected events');
      expect(rows).to.have.length(2);
      expect(rows.every(row => object(row).brandId === brand.id)).to.equal(true);
      pages.push(rows.map(row => object(row).eventId));
    }
    expect(pages.flat()).to.deep.equal([...eventIds].reverse());
  });

  it('returns disjoint persisted delivery-attempt pages', async function () {
    const numbers: unknown[] = [];
    for (const offset of [0, 2]) {
      const result = await request(`delivery-status?eventId=${eventIds[0]}&status=failed&limit=2&offset=${offset}`);
      expect(result.status).to.equal(200);
      expect(result.data.total).to.equal(4);
      const rows = result.data.rows;
      if (!Array.isArray(rows)) throw new Error('Expected attempts');
      numbers.push(...rows.map(row => object(row).attemptNumber));
    }
    expect(numbers).to.deep.equal([4, 3, 2, 1]);
  });

  it('filters events and delivery attempts by the instants in offset date bounds', async function () {
    const dates = new URLSearchParams({
      startDate: '2026-01-01T10:00:01+10:00',
      endDate: '2025-12-31T19:00:02-05:00',
    });
    const events = await request(`events?eventType=${prefix}&${dates}`);
    expect(events.status).to.equal(200);
    expect(events.data.total).to.equal(2);
    const eventRows = events.data.rows;
    if (!Array.isArray(eventRows)) throw new Error('Expected events');
    expect(eventRows.map(row => object(row).eventId)).to.deep.equal([eventIds[2], eventIds[1]]);

    const attempts = await request(`delivery-status?eventId=${eventIds[0]}&${dates}`);
    expect(attempts.status).to.equal(200);
    expect(attempts.data.total).to.equal(2);
    const attemptRows = attempts.data.rows;
    if (!Array.isArray(attemptRows)) throw new Error('Expected attempts');
    expect(attemptRows.map(row => object(row).attemptNumber)).to.deep.equal([3, 2]);
  });

  it('masks custom credentials and leaves persisted config unchanged after invalid saves', async function () {
    const config = normalizeSiemConfiguration({
      destinations: [
        {
          id: prefix,
          adapterType: 'cef',
          enabled: false,
          endpointUrl: 'https://collector.example/ingest',
          token: 'test-token',
          headers: { 'X-Custom-Credential': 'test-secret' },
        },
      ],
    });
    attemptedSave = true;
    const saved = await request('config', 'PUT', config);
    expect(saved.status).to.equal(200);
    expect(JSON.stringify(saved.data)).not.to.include('test-secret');
    const before = await request('config');
    const invalid = await request('config', 'PUT', { redaction: { maxPayloadBytes: 256 } });
    expect(invalid.status).to.equal(400);
    expect((await request('config')).data).to.deep.equal(before.data);
    const destinations = before.data.destinations;
    if (!Array.isArray(destinations)) throw new Error('Expected destinations');
    const masked = object(destinations[0]);
    const moved = await request('config', 'PUT', {
      ...before.data,
      destinations: [{ ...masked, endpointUrl: 'https://other.example/ingest' }],
    });
    expect(moved.status).to.equal(400);
    expect((await request('config')).data).to.deep.equal(before.data);
  });
});
