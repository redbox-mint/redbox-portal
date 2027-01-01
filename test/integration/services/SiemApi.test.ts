const { portalFixture: fixture } = require('../../helpers/portalFixture.cjs');
import { fixtureRow, fixtureCreate, fixtureRemove, fixturePatch } from '../../helpers/persistenceFixtures';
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
  let originalConfig: ReturnType<typeof normalizeSiemConfiguration>;
  let adminId: string;
  let originalAdminToken: string | null;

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
    const config = fixture.services.AppConfigService.getAppConfigurationForBrand(brand.name);
    originalConfig = normalizeSiemConfiguration(Reflect.get(config, 'siem') ?? {});
    // Integration bootstrap supplies its token in legacy auth, which the modern
    // branding auth defaults shadow. Install it using the real bearer-key service.
    const configuredToken: unknown = _.get(config.auth, 'local.default.token');
    if (typeof configuredToken !== 'string' || !configuredToken) throw new Error('Missing integration admin token');
    const adminUsername: unknown = _.get(
      fixture.services.AppConfigService.getAppConfigurationForBrand(brand.name).auth,
      'local.default.adminUser'
    );
    if (typeof adminUsername !== 'string' || !adminUsername) throw new Error('Missing configured admin username');
    const admin = await fixtureRow('User', { username: adminUsername });
    if (!admin) throw new Error('Missing bootstrapped integration admin');
    adminId = admin.id;
    originalAdminToken = admin.token ?? null;
    await firstValueFrom(fixture.services.UsersService.setUserKey(adminId, configuredToken));
    token = configuredToken;
    for (const [index, eventId] of eventIds.entries()) {
      await fixtureCreate('SecurityEvent', {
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
      await fixtureCreate('SiemDeliveryAttempt', {
        eventId: eventIds[0],
        brandId: brand.id,
        destinationId: prefix,
        adapterType: 'cef',
        attemptNumber: index + 1,
        status: 'failed',
        startedAt: `2026-01-01T00:00:0${index}.000Z`,
      });
    }
    await fixtureCreate('SecurityEvent', {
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
    try {
      await fixtureRemove('SecurityEvent', { eventId: [...eventIds, `${prefix}-foreign`] });
      await fixtureRemove('SiemDeliveryAttempt', { eventId: eventIds[0] });
      await fixture.services.AppConfigService.createOrUpdateConfig(brand, 'siem', { ...originalConfig });
    } finally {
      if (adminId !== undefined) {
        // The stored value is already hashed; restore it without hashing it again.
        await fixturePatch('User', { id: adminId }, { token: originalAdminToken });
      }
    }
  });

  it('denies HTTP API access without a bearer token', async function () {
    const response = await fetch(`http://127.0.0.1:${fixture.config.port}/default/rdmp/api/siem/config`, {
      headers: { 'X-ReDBox-Api-Version': '2.0', 'Content-Type': 'application/json' },
    });
    expect(response.status).to.equal(401);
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
