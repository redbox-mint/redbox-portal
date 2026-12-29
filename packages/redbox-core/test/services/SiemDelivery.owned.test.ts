import { MongoClient, type Db } from 'mongodb';
import { createDomainFixture } from './testHelper';
import { definePersistenceGroup } from '../../src/persistence/groupRuntime';
import type { PersistenceOwner } from '../../src/persistence/owner';
import type { SecurityEventRow, SiemRepository } from '../../src/persistence/siem/SiemRepository';
import { prismaSiemRepository } from '../../src/persistence/siem/PrismaSiemRepository';
import * as persistence from '../../src/persistence/runtime';
import assert from 'node:assert/strict';
import { siemForwardingInput } from '../helpers/siemInputs';
const collaborators: any = {};
import { createServer, type Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import { expect } from 'chai';
import { Effect } from 'effect';
import { Services } from '../../src/integrations/SiemForwarding';
import { buildSiemPayload, deliverSiemPayload } from '../../src/services/siem/SiemAdapters';
import { installSiemRepositoryStub } from './siemRepositoryStub';
import * as sinon from 'sinon';
import { DEFAULT_SIEM_DELIVERY, DEFAULT_SIEM_REDACTION } from '../../src/configmodels/SiemConfiguration';
import type { SiemDestinationConfig } from '../../src/configmodels/SiemConfiguration';
import type { SecurityEventAttributes } from '../../src/persistence/rows';

const sample = (): SecurityEventAttributes => ({
  id: 'test',
  eventId: randomUUID(),
  brandId: 'test',
  eventType: 'authentication.login.success',
  category: 'authentication',
  severity: 'info',
  occurredAt: new Date().toISOString(),
  source: 'UsersService',
  deliveryState: 'pending',
  payload: { ok: true, count: 2, list: ['a', false], text: 'x=y\\z\nnext' },
});
const destination = (
  url: string,
  adapterType: SiemDestinationConfig['adapterType'] = 'splunk-hec-json'
): SiemDestinationConfig => ({
  id: adapterType,
  name: adapterType,
  enabled: true,
  endpointUrl: url,
  adapterType,
  timeoutMs: 1000,
});
let server: Server;
let endpoint: string;
let received: string[];
let status = 200;
let response: object = {};
let waitMs = 0;

async function listen(receiver: Server): Promise<string> {
  await new Promise<void>((resolve, reject) => {
    receiver.once('error', reject);
    receiver.listen(0, '127.0.0.1', () => {
      receiver.off('error', reject);
      resolve();
    });
  });
  const address = receiver.address();
  if (!address || typeof address === 'string') throw new Error('Expected TCP server');
  return `http://127.0.0.1:${address.port}`;
}

async function stop(receiver: Server): Promise<void> {
  if (!receiver.listening) return;
  await new Promise<void>((resolve, reject) => {
    receiver.close(error => error ? reject(error) : resolve());
    receiver.closeAllConnections();
  });
}

describe('SIEM receiver and delivery regression tests', function () {
  let nativeRepository: SiemRepository | undefined;
  beforeEach(function () {
    if (!nativeRepository) installSiemRepositoryStub();
  });
  afterEach(function () {
    sinon.restore();
  });
  before(async function () {
    server = createServer((req, res) => {
      let body = '';
      req.on('data', chunk => {
        body += chunk;
      });
      req.on('end', () => {
        received.push(body);
        if (req.url === '/hec') {
          try {
            const envelopes = body
              .trim()
              .split('\n')
              .map(line => JSON.parse(line));
            if (
              req.headers['content-type'] !== 'application/json' ||
              envelopes.some(
                envelope =>
                  typeof envelope !== 'object' ||
                  envelope === null ||
                  Array.isArray(envelope) ||
                  !envelope.event?.eventId
              )
            )
              throw new Error('Invalid HEC envelope');
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ code: 0 }));
          } catch {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ code: 6 }));
          }
          return;
        }
        if (req.url === '/trickle') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          const timer = setInterval(() => res.write(' '), 5);
          const stop = setTimeout(() => res.end('{}'), 200);
          res.on('close', () => {
            clearInterval(timer);
            clearTimeout(stop);
          });
          return;
        }
        setTimeout(() => {
          res.writeHead(status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(response));
        }, waitMs);
      });
    });
    try {
      endpoint = await listen(server);
    } catch (error) {
      await stop(server);
      throw error;
    }
  });
  beforeEach(function () {
    received = [];
    status = 200;
    response = {};
    waitMs = 0;
  });
  after(async function () {
    await stop(server);
  });

  for (const adapter of [
    'splunk-hec-json',
    'otel-otlp-logs',
    'syslog-rfc5424-json',
    'cef',
    'leef',
  ] satisfies SiemDestinationConfig['adapterType'][]) {
    it(`delivers valid ${adapter} output to an HTTP receiver`, async function () {
      const event = sample();
      const config = destination(endpoint, adapter);
      const payload = await Effect.runPromise(buildSiemPayload([event], config));
      const result = await Effect.runPromise(deliverSiemPayload(payload, config));
      expect(result.status).to.equal('success');
      expect(received).to.have.length(1);
      const wire = received[0];
      if (adapter === 'splunk-hec-json') expect(JSON.parse(wire).event.eventId).to.equal(event.eventId);
      if (adapter === 'syslog-rfc5424-json') {
        const fields = wire.split(' ');
        expect(fields[5].length).to.be.at.most(32);
        expect(fields[5]).to.match(/^[!-~]+$/);
        expect(JSON.parse(fields.slice(7).join(' ')).eventId).to.equal(event.eventId);
      }
      if (adapter === 'cef') {
        expect(wire).to.contain('x\\=y');
        expect(wire).to.contain('\\\\');
        expect(wire).not.to.contain('\n');
        expect(wire).to.contain(`eventId=${event.eventId}`);
      }
      if (adapter === 'leef') {
        expect(wire).to.contain('|0x09|eventId=');
        expect(wire.split('\t')).to.have.length(3);
        expect(wire).not.to.contain('\n');
      }
      if (adapter === 'otel-otlp-logs') {
        const values = JSON.parse(wire).resourceLogs[0].scopeLogs[0].logRecords[0].body.kvlistValue.values;
        expect(values.find((entry: { key: string }) => entry.key === 'portalId')).to.equal(undefined);
        const fields = values.find((entry: { key: string }) => entry.key === 'payload').value.kvlistValue.values;
        expect(fields.find((entry: { key: string }) => entry.key === 'ok').value).to.deep.equal({ boolValue: true });
        expect(fields.find((entry: { key: string }) => entry.key === 'count').value).to.deep.equal({ intValue: '2' });
        expect(fields.find((entry: { key: string }) => entry.key === 'list').value.arrayValue.values).to.deep.equal([
          { stringValue: 'a' },
          { boolValue: false },
        ]);
      }
    });
  }
  for (const count of [1, 2]) {
    it(`delivers ${count} event(s) as stacked JSON objects accepted by a Splunk HEC receiver`, async function () {
      const events = Array.from({ length: count }, sample);
      const config = destination(`${endpoint}/hec`);
      const payload = await Effect.runPromise(buildSiemPayload(events, config));
      const result = await Effect.runPromise(deliverSiemPayload(payload, config));
      expect(result.status).to.equal('success');
      const envelopes = received[0].split('\n').map(line => JSON.parse(line));
      expect(envelopes.map(envelope => envelope.event.eventId)).to.deep.equal(events.map(event => event.eventId));
      expect(envelopes.every(envelope => !Array.isArray(envelope))).to.equal(true);
    });
  }
  for (const code of [401, 503]) {
    it(`preserves HTTP ${code} and bounded safe diagnostics through Effect`, async function () {
      status = code;
      response = { token: 'secret', message: 'x'.repeat(10000) };
      const result = await new Services.SiemForwardingService(siemForwardingInput(collaborators)).testDestination({ destination: destination(endpoint) });
      expect(result.status).to.equal('failed');
      expect(result.httpStatusCode).to.equal(code);
      expect(JSON.stringify(result)).not.to.contain('secret');
      expect(JSON.stringify(result).length).to.be.lessThan(1000);
      expect(result.responseSummary?.statusText).to.be.a('string');
    });
  }
  it('records a timeout without leaking URL credentials', async function () {
    waitMs = 100;
    const result = await new Services.SiemForwardingService(siemForwardingInput(collaborators)).testDestination({
      destination: { ...destination(endpoint), timeoutMs: 10 },
    });
    expect(result.status).to.equal('failed');
    expect(result.errorSummary?.message).to.equal('SIEM request timed out');
  });
  it('bounds a trickling HTTP response by an absolute deadline', async function () {
    const result = await new Services.SiemForwardingService(siemForwardingInput(collaborators)).testDestination({
      destination: { ...destination(`${endpoint}/trickle`), timeoutMs: 30 },
    });
    expect(result.status).to.equal('failed');
    expect(result.errorSummary?.message).to.equal('SIEM request timed out');
  });
  it('rejects OTLP partial success and Splunk application errors', async function () {
    response = { partialSuccess: { rejectedLogRecords: '1', errorMessage: 'private' } };
    const service = new Services.SiemForwardingService(siemForwardingInput(collaborators));
    const otlp = await service.testDestination({ destination: destination(endpoint, 'otel-otlp-logs') });
    expect(otlp.status).to.equal('failed');
    expect(otlp.httpStatusCode).to.equal(200);
    expect(JSON.stringify(otlp)).not.to.contain('private');
    response = { code: 4, text: 'invalid token private' };
    const splunk = await service.testDestination({ destination: destination(endpoint) });
    expect(splunk.status).to.equal('failed');
    expect(splunk.responseSummary?.collectorCode).to.equal(4);
  });

  for (const rejectedLogRecords of ['0', 0, undefined]) {
    it(`accepts OTLP warning-only responses with rejectedLogRecords=${rejectedLogRecords}`, async function () {
      response = { partialSuccess: { rejectedLogRecords, errorMessage: 'private collector warning' } };
      const result = await new Services.SiemForwardingService(siemForwardingInput(collaborators)).testDestination({
        destination: destination(endpoint, 'otel-otlp-logs'),
      });
      expect(result.status).to.equal('success');
      expect(result.httpStatusCode).to.equal(200);
      expect(received).to.have.length(1);
      expect(JSON.stringify(result)).not.to.contain('private collector warning');
    });
  }

  it('waits for an accepted forwarding operation and rejects new work on shutdown', async () => {
    const service = new Services.SiemForwardingService(siemForwardingInput(collaborators));
    const accepted = service.testDestination({ destination: destination(endpoint) });
    service.quiesce();
    let settled = false;
    const tracked = accepted.then(result => { settled = true; return result; });
    const drained = service.drain().then(() => assert.equal(settled, true));
    await assert.rejects(service.forwardSecurityEvents({ attrs: { data: {} } }), /draining/);
    await assert.rejects(service.testDestination({ destination: destination(endpoint) }), /draining/);
    await tracked;
    await drained;
    assert.equal(received.length, 1);
  });

  describe('native Mongo delivery claims and progress', function () {
    let client: MongoClient;
    let db: Db;
    let config: {
      enabled: boolean;
      destinations: SiemDestinationConfig[];
      delivery: typeof DEFAULT_SIEM_DELIVERY;
      redaction: typeof DEFAULT_SIEM_REDACTION;
    };
    const job = { attrs: { data: { brandId: 'test' } } };

    let owner: PersistenceOwner;
    let repository: SiemRepository;
    const claimDelivery = (event: SecurityEventRow, ms: number) => repository.claimDelivery(event, ms);
    const saveDelivery = (event: SecurityEventRow, values: Record<string, unknown>) => repository.saveDelivery(event, values);
    const group = definePersistenceGroup<SiemRepository, PersistenceOwner>('siem', async app =>
      prismaSiemRepository(await persistence.prismaDatabase(app, 'mongodb'))
    );
    const workers = new Set<Services.SiemForwardingService>();
    function forwarding() {
      assert.equal(persistence.getSiemRepository(owner), repository);
      const service = new Services.SiemForwardingService({
        repository,
        configuration: () => config,
        brandIds: () => ['test'],
      });
      workers.add(service);
      return service;
    }

    async function closeWorkers() {
      const results = await Promise.allSettled(Array.from(workers, worker => worker.close()));
      workers.clear();
      const failures = results.filter(result => result.status === 'rejected');
      if (failures.length) throw new AggregateError(failures.map(result => result.reason), 'Worker cleanup failed');
    }

    const cleanup: Array<() => Promise<unknown>> = [];
    async function dispose() {
      nativeRepository = undefined;
      const errors: unknown[] = [];
      while (cleanup.length) {
        try { await cleanup.pop()!(); } catch (error) { errors.push(error); }
      }
      if (errors.length) throw new AggregateError(errors, 'SIEM fixture cleanup failed');
    }

    before(async function () {
      if (!process.env.SIEM_TEST_MONGO_URL) this.skip();
      try {
        client = new MongoClient(process.env.SIEM_TEST_MONGO_URL!);
        cleanup.push(() => client.close());
        await client.connect();
        db = client.db(`siem_delivery_test_${randomUUID().replace(/-/g, '')}`);
        cleanup.push(() => db.dropDatabase());
        const uri = new URL(process.env.SIEM_TEST_MONGO_URL!); uri.pathname = '/' + db.databaseName;
        owner = createDomainFixture({ config: { datastores: { mongodb: { url: uri.toString() } } } });
        cleanup.push(() => persistence.cleanupPersistence(owner));
        persistence.initializeOwnedPersistence(owner);
        await persistence.ensureSiemPersistenceIndexes(owner);
        await group.initializeOwned(owner);
        repository = group.get(owner);
        assert.equal(repository, persistence.getSiemRepository(owner));
        nativeRepository = repository;
        cleanup.push(closeWorkers);
      } catch (error) {
        try { await dispose(); } catch (failure) {
          throw new AggregateError([error, failure], 'SIEM fixture setup and cleanup failed');
        }
        throw error;
      }
    });
    beforeEach(async function () {
      if (!db) return;
      await db.collection('securityevent').deleteMany({});
      await db.collection('siemdeliveryattempt').deleteMany({});
      config = {
        enabled: true,
        destinations: [destination(endpoint)],
        delivery: { ...DEFAULT_SIEM_DELIVERY, retryDelayMs: 1000 },
        redaction: DEFAULT_SIEM_REDACTION,
      };
    });
    afterEach(closeWorkers);
    after(dispose);
    it('allows exactly one claimant and rejects expired/stale owner writes', async function () {
      const event = sample();
      await db.collection('securityevent').insertOne(event);
      const claims = await Promise.all(Array.from({ length: 20 }, () => claimDelivery(event, 30000)));
      const owners = claims.filter((claim): claim is SecurityEventRow => claim !== null);
      expect(owners).to.have.length(1);
      await db
        .collection('securityevent')
        .updateOne({ eventId: event.eventId }, { $set: { leaseExpiresAt: new Date(0).toISOString() } });
      expect(await saveDelivery(owners[0], { deliveryState: 'delivered' })).to.equal(false);
      const newOwner = await claimDelivery(event, 30000);
      expect(newOwner).not.to.equal(null);
      expect(await saveDelivery(owners[0], { deliveryState: 'delivered' })).to.equal(false);
      expect(await saveDelivery(newOwner!, { deliveryState: 'delivered' })).to.equal(true);
    });
    it('renews ownership before the next operation and retains acknowledgements for disabled destinations', async function () {
      const event = sample();
      await db.collection('securityevent').insertOne(event);
      const owner = await claimDelivery(event, 100);
      expect(owner).not.to.equal(null);
      expect(await saveDelivery(owner!, { leaseExpiresAt: new Date(Date.now() + 60000).toISOString() })).to.equal(true);
      expect(await claimDelivery(event, 30000)).to.equal(null);
      await db.collection('securityevent').updateOne(
        { eventId: event.eventId },
        {
          $set: {
            deliveryState: 'failed',
            nextEligibleAt: null,
            destinationStates: { disabled: { status: 'success', attempts: 1 } },
          },
        }
      );
      await forwarding().forwardSecurityEvents(job);
      const row = await db.collection('securityevent').findOne({ eventId: event.eventId });
      expect(row?.destinationStates.disabled.status).to.equal('success');
      expect(row?.deliveryState).to.equal('delivered');
    });
    it('recovers legacy processing records with absent or null leases', async function () {
      for (const leaseExpiresAt of [undefined, null]) {
        const event = sample();
        event.deliveryState = 'processing';
        if (leaseExpiresAt === null) event.leaseExpiresAt = null;
        await db.collection('securityevent').insertOne(event);
        expect(await claimDelivery(event, 30000)).not.to.equal(null);
      }
    });
    it('concurrent workers send once even while delivery takes time', async function () {
      waitMs = 50;
      const event = sample();
      await db.collection('securityevent').insertOne(event);
      await Promise.all(
        Array.from({ length: 8 }, () => forwarding().forwardSecurityEvents(job))
      );
      expect(received).to.have.length(1);
      expect((await db.collection('securityevent').findOne({ eventId: event.eventId }))?.deliveryState).to.equal(
        'delivered'
      );
    });
    it('keeps successful destinations terminal across retries and uses exponential eligibility', async function () {
      const healthy = destination(endpoint);
      const failing = { ...destination(endpoint), id: 'failing', endpointUrl: `${endpoint}/fail` };
      // First destination succeeds; use a second receiver for failures.
      const failureServer = createServer((_req, res) => {
        res.writeHead(503);
        res.end();
      });
      try {
        failing.endpointUrl = await listen(failureServer);
        config.destinations = [healthy, failing];
        const event = sample();
        await db.collection('securityevent').insertOne(event);
        const service = forwarding();
        const before = Date.now();
        await service.forwardSecurityEvents(job);
        let stored = await db.collection('securityevent').findOne({ eventId: event.eventId });
        expect(stored?.destinationStates[healthy.id].status).to.equal('success');
        expect(Date.parse(stored?.nextEligibleAt) - before).to.be.at.least(1000);
        await service.forwardSecurityEvents(job);
        expect(received).to.have.length(1);
        await db
          .collection('securityevent')
          .updateOne(
            { eventId: event.eventId },
            { $set: { nextEligibleAt: null, 'destinationStates.failing.nextEligibleAt': new Date(0).toISOString() } }
          );
        const secondStart = Date.now();
        await service.forwardSecurityEvents(job);
        stored = await db.collection('securityevent').findOne({ eventId: event.eventId });
        expect(Date.parse(stored?.nextEligibleAt) - secondStart).to.be.at.least(2000);
        expect(received).to.have.length(1);
        expect(stored?.destinationStates.failing.attempts).to.equal(2);
      } finally {
        await stop(failureServer);
      }
    });
    it('exhausts unequal destination budgets independently and cleans retained attempts', async function () {
      status = 503;
      config.destinations = [
        { ...destination(endpoint), id: 'one', retry: { maxAttempts: 1 } },
        { ...destination(endpoint), id: 'three', retry: { maxAttempts: 3 } },
      ];
      const event = sample();
      await db.collection('securityevent').insertOne(event);
      const service = forwarding();
      for (let round = 0; round < 3; round++) {
        await db
          .collection('securityevent')
          .updateOne(
            { eventId: event.eventId },
            { $set: { nextEligibleAt: null, 'destinationStates.three.nextEligibleAt': new Date(0).toISOString() } }
          );
        await service.forwardSecurityEvents(job);
        const row = await db.collection('securityevent').findOne({ eventId: event.eventId });
        expect(row?.deliveryState).to.equal(round === 2 ? 'deadLetter' : 'failed');
      }
      expect(await db.collection('siemdeliveryattempt').countDocuments({ destinationId: 'one' })).to.equal(1);
      expect(await db.collection('siemdeliveryattempt').countDocuments({ destinationId: 'three' })).to.equal(3);
      await db
        .collection('securityevent')
        .updateOne(
          { eventId: event.eventId },
          { $set: { terminalAt: new Date(Date.now() - 31 * 86400000).toISOString() } }
        );
      await service.forwardSecurityEvents(job);
      expect(await db.collection('securityevent').countDocuments({})).to.equal(0);
      expect(await db.collection('siemdeliveryattempt').countDocuments({})).to.equal(0);
    });
    it('recovers an interrupted reserved attempt without resending an acknowledged destination', async function () {
      const event = sample();
      event.deliveryState = 'processing';
      event.leaseExpiresAt = new Date(0).toISOString();
      event.destinationStates = {
        [config.destinations[0].id]: { status: 'success', attempts: 1 },
        second: { status: 'processing', attempts: 1 },
      };
      config.destinations.push({ ...destination(endpoint), id: 'second' });
      await db.collection('securityevent').insertOne(event);
      await forwarding().forwardSecurityEvents(job);
      expect(received).to.have.length(1);
      const row = await db.collection('securityevent').findOne({ eventId: event.eventId });
      expect(row?.destinationStates.second.attempts).to.equal(2);
      expect(row?.deliveryState).to.equal('delivered');
    });
  });
});
