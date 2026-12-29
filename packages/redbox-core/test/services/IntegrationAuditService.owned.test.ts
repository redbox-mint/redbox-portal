import axios, { AxiosError } from 'axios';
import { FigsharePublishing } from '../../src/configmodels/FigsharePublishing';
import { makeLiveClient, FigshareHttpError } from '../../src/services/figshare-v2/http';
import { createFigshareAudit } from '../../src/integrations/figshare/audit';
import { summarizeFigshareError } from '../../src/services/figshare-v2/error-summary';

const collaborators: any = {};
let fixture: any;
import * as sinon from 'sinon';
import { trace } from '@opentelemetry/api';
import { Services } from '../../src/queries/IntegrationAudits';
import { IntegrationAuditAction, IntegrationAuditName } from '../../src/model/storage/IntegrationAuditModel';
import { restoreRepositoryFixtures, createDomainFixture, installRepositoryFixtures } from './testHelper';
import {createSinonStubLogger} from "../logger.test";

let expect!: Chai.ExpectStatic;

describe('IntegrationAuditService', function () {
  let service: InstanceType<typeof Services.IntegrationAuditService>;
  let mockStorageService: Record<string, sinon.SinonStub>;
  let mockQueueService: Record<string, sinon.SinonStub>;
  let securityEventEmitter: sinon.SinonStub;
  let storageRejected: sinon.SinonStub;
  let originalSecurityEventService: unknown;

  beforeEach(function () {
    originalSecurityEventService = collaborators.SecurityEventService;
    storageRejected = sinon.stub();
    securityEventEmitter = sinon.stub().resolves();
    collaborators.SecurityEventService = { emitFromIntegrationAudit: securityEventEmitter };
    mockStorageService = {
      createIntegrationAudit: sinon.stub().resolves({ success: true, isSuccessful: () => true }),
      getIntegrationAudit: sinon.stub().resolves([{ redboxOid: 'oid-1' }]),
      countIntegrationAudit: sinon.stub().resolves(7),
    };
    mockQueueService = {
      now: sinon.stub(),
    };

    fixture = createDomainFixture({
      config: {
        storage: { serviceName: 'mongostorageservice' },
        environment: 'development',
      },
      collaborators: {
        mongostorageservice: mockStorageService,
      },
      log: createSinonStubLogger(sinon),
    });

    installRepositoryFixtures();
    collaborators.AgendaQueueService = mockQueueService;
    service = new Services.IntegrationAuditService({ storageRejected, storage: collaborators.RedboxJavaStorageService ?? fixture.collaborators[fixture.config.storage?.serviceName], log: fixture.log, get environment() { return fixture.config.environment; }, enqueue: (name, entry) => collaborators.AgendaQueueService.now(name, entry), emitSecurityEvent: async entry => await collaborators.SecurityEventService?.emitFromIntegrationAudit(entry) });

  });

  afterEach(async function () {
    await service.drain();
    if (originalSecurityEventService === undefined) delete collaborators.SecurityEventService;
    else collaborators.SecurityEventService = originalSecurityEventService;
    restoreRepositoryFixtures();
    delete collaborators.AgendaQueueService;
    sinon.restore();
  });

  it('keeps an unawaited start submission owned through close', async function () {
    let release!: () => void;
    const queued = new Promise<void>(resolve => { release = resolve; });
    mockQueueService.now.returns(queued);
    service.startAudit('fixture', IntegrationAuditAction.publishDoi);
    let closed = false;
    const closing = service.close().then(() => { closed = true; });
    try {
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(mockQueueService.now.calledOnce).to.equal(true);
      expect(closed).to.equal(false);
    } finally {
      release();
      await closing;
    }
    expect(closed).to.equal(true);
  });

  async function auditFigshareFailure(body: unknown, status?: number) {
    const config = new FigsharePublishing();
    config.connection.token = 'private-figshare-token';
    config.connection.retry.maxAttempts = 1;
    config.processing!.enabled = false;
    const ctx = service.startAudit('oid-1', IntegrationAuditAction.syncRecordWithFigshare);
    const adapter = sinon.stub(axios.defaults, 'adapter').value(async (request: any) => {
      throw new AxiosError('socket connection failed', 'ECONNRESET', request, {}, status == null ? undefined : {
        status, data: body, headers: { authorization: 'response-secret' }, config: request, statusText: 'Failure',
      });
    });
    let original: unknown;
    try {
      await makeLiveClient(config, { recordOid: 'oid-1' } as any).updateArticle('34989604', { title: 'request-payload-secret' });
    } catch (error) { original = error; }
    expect(original).to.be.instanceOf(FigshareHttpError);
    adapter.restore();
    const { failFigshareAudit } = createFigshareAudit(service);
      failFigshareAudit(ctx, new Error('outer wrapper', { cause: original }), {
        message: 'Figshare sync failed.', responseSummary: { articleId: '34989604', attempts: 1, category: `http:${status ?? 'transport'}` },
      });
    return mockQueueService.now.lastCall.args[1];
  }

  it('persists HTTP 404 category diagnostics through the HTTP wrapper and audit model', async function () {
    const explanation = 'Entity not found: Not allowed to set category Other engineering in article.';
    const entry = await auditFigshareFailure({ code: 'EntityNotFound', message: explanation }, 404);
    expect(entry.status).to.equal('failed');
    expect(entry.httpStatusCode).to.equal(404);
    expect(entry.errorDetail).to.contain(explanation);
    expect(entry.responseSummary.articleId).to.equal('34989604');
    expect(entry.responseSummary.error).to.deep.equal({ code: 'EntityNotFound', message: explanation, method: 'put', endpoint: '/account/articles/34989604' });
  });

  it('excludes credentials, headers, unrelated payloads and oversized response content', async function () {
    const entry = await auditFigshareFailure({
      code: 'BadRequest' + 'c'.repeat(200),
      message: 'Invalid category private-figshare-token Authorization: Basic abc123 password="two word secret" api_key=key-secret ' + 'x'.repeat(10000),
      token: 'body-secret', headers: { authorization: 'header-secret' }, payload: 'payload-secret',
    }, 400);
    const stored = JSON.stringify(entry);
    for (const secret of ['private-figshare-token', 'abc123', 'two word secret', 'key-secret', 'body-secret', 'header-secret', 'payload-secret', 'request-payload-secret', 'response-secret']) {
      expect(stored).not.to.contain(secret);
    }
    expect(entry.responseSummary.error.message.length).to.be.at.most(1000);
    expect(entry.responseSummary.error.code.length).to.be.at.most(100);
    expect(entry.errorDetail.length).to.be.at.most(1000);
    expect(stored.length).to.be.lessThan(4000);
  });

  it('redacts unquoted multiword credentials through structural delimiters or end of line', async function () {
    for (const message of [
      'password: open sesame',
      'password: open sesame, category rejected',
      'secret=hidden multiword value; category rejected',
      'credential: private phrase\ncategory rejected',
      'authorization: Bearer private credential phrase',
    ]) {
      const entry = await auditFigshareFailure({ message }, 400);
      const stored = JSON.stringify(entry);
      for (const secret of ['sesame', 'multiword value', 'private phrase', 'credential phrase']) {
        expect(stored).not.to.contain(secret);
      }
      expect(stored).to.contain('REDACTED');
      if (message.includes('category rejected')) expect(stored).to.contain('category rejected');
    }
  });

  it('excludes HTML inside JSON response messages while keeping status and code', async function () {
    const entry = await auditFigshareFailure({ code: 'ProxyError', message: '<html>private-proxy-page</html>' }, 502);
    expect(entry.httpStatusCode).to.equal(502);
    expect(entry.responseSummary.error.code).to.equal('ProxyError');
    expect(JSON.stringify(entry)).not.to.contain('private-proxy-page');
    expect(entry.errorDetail).to.contain('put /account/articles/34989604');
  });

  it('always supplies safe failure details for empty messages and tolerates nonstring endpoints', function () {
    const ctx = service.startAudit('oid-1', IntegrationAuditAction.syncRecordWithFigshare);
    const { failFigshareAudit } = createFigshareAudit(service);
      for (const error of [
        { message: '', responseBody: { payload: 'sensitive-data' } },
        { message: '   ', responseBody: { payload: 'sensitive-data' }, endpoint: 404 },
        Object.assign(new Error(''), { responseBody: { payload: 'sensitive-data' }, endpoint: {} }),
      ]) {
        failFigshareAudit(ctx, error, {});
        const entry = mockQueueService.now.lastCall.args[1];
        expect(entry.errorDetail).to.equal('Integration action failed.');
        expect(entry.message).to.equal('Integration action failed.');
        expect(JSON.stringify(entry)).not.to.contain('sensitive-data');
        expect(entry.responseSummary.error).not.to.have.property('endpoint');
      }
  });

  it('looks past incomplete wrapper metadata to preserve the underlying HTTP diagnostics', function () {
    const cause = new FigshareHttpError('Figshare request failed', {
      statusCode: 404, responseBody: { code: 'EntityNotFound', message: 'Category rejected' },
      method: 'put', endpoint: '/account/articles/34989604',
    });
    for (const metadata of [
      { statusCode: 0 }, { statusCode: '404' }, { statusCode: NaN },
      { responseBody: {} }, { responseBody: { payload: 'private' } },
      { method: '' }, { method: 'put', statusCode: 0, responseBody: {} },
    ]) {
      const summary = summarizeFigshareError(Object.assign(new Error('outer wrapper', { cause }), metadata));
      expect(summary.statusCode).to.equal(404);
      expect(summary.errorDetail).to.contain('Category rejected');
      expect(summary.responseSummary.code).to.equal('EntityNotFound');
      expect(summary.responseSummary.endpoint).to.equal('/account/articles/34989604');
      expect(JSON.stringify(summary)).not.to.contain('private');
    }
  });

  it('bounds cause traversal for cyclic and deeply nested wrappers', function () {
    const cyclic: any = { message: 'cycle', statusCode: 0 };
    cyclic.cause = cyclic;
    expect(summarizeFigshareError(cyclic).errorDetail).to.equal('cycle');
    let nested: Error = new Error('deepest');
    for (let depth = 0; depth < 20; depth++) nested = new Error('wrapper', { cause: nested });
    expect(summarizeFigshareError(nested).errorDetail).to.equal('wrapper');
  });

  it('sanitizes endpoints in the HTTP error constructor for all callers', function () {
    const error = new FigshareHttpError('request failed', {
      endpoint: 'https://user:password@example.org/account/articles/1?token=private#fragment',
    });
    expect(error.endpoint).to.equal('https://REDACTED@example.org/account/articles/1');
    const longEndpoint = new FigshareHttpError('request failed', { endpoint: '/' + 'x'.repeat(1000) });
    expect(longEndpoint.endpoint?.length).to.equal(500);
    const secretEndpoint = new FigshareHttpError('request failed', { endpoint: '/private-token/path', secrets: ['private-token'] });
    expect(secretEndpoint.endpoint).to.equal('/REDACTED/path');
    const malformed = new FigshareHttpError('request failed', { endpoint: 404 as any });
    expect(malformed.endpoint).to.equal(undefined);
  });

  it('retains transport diagnostics without inventing an HTTP status', async function () {
    const entry = await auditFigshareFailure(undefined);
    expect(entry.httpStatusCode).to.equal(undefined);
    expect(entry.responseSummary.error.code).to.equal('ECONNRESET');
    expect(entry.errorDetail).to.contain('socket connection failed');
    expect(entry.errorDetail).to.contain('put /account/articles/34989604');
  });

  it('handles plain text, HTML and missing response bodies', async function () {
    for (const body of ['Unauthorized', '<html>private-proxy-page</html>', undefined, ['unexpected'], { message: { unexpected: true } }]) {
      const entry = await auditFigshareFailure(body, 502);
      expect(entry.httpStatusCode).to.equal(502);
      expect(entry.errorDetail).to.contain('put /account/articles/34989604');
      if (body === 'Unauthorized') expect(entry.errorDetail).to.contain('Unauthorized');
      expect(JSON.stringify(entry)).not.to.contain('private-proxy-page');
    }
  });

  it('records ordinary exceptions and string failures without requiring a response', function () {
    const ctx = service.startAudit('oid-1', IntegrationAuditAction.syncRecordWithFigshare);
    const { failFigshareAudit } = createFigshareAudit(service);
      for (const error of [new Error('metadata mapping failed'), 'metadata mapping failed', null]) {
        failFigshareAudit(ctx, error, { message: 'Figshare sync failed.' });
        const entry = mockQueueService.now.lastCall.args[1];
        expect(entry.httpStatusCode).to.equal(undefined);
        expect(entry.errorDetail).to.equal(error == null ? 'Integration action failed.' : 'metadata mapping failed');
      }
  });

  it('queues a started audit using the active span context when present', function () {
    sinon.stub(trace, 'getActiveSpan').returns({
      spanContext: () => ({ traceId: 'a'.repeat(32), spanId: 'b'.repeat(16), traceFlags: 1 }),
    } as any);

    const ctx = service.startAudit('oid-1', IntegrationAuditAction.syncRecordWithFigshare, {
      brandId: 'brand-1',
      triggeredBy: 'manual',
      requestSummary: { authorization: 'Bearer secret', triggerSource: 'manual' },
    });

    expect(ctx.traceId).to.equal('a'.repeat(32));
    expect(ctx.spanId).to.equal('b'.repeat(16));
    expect(ctx.parentSpanId).to.equal(undefined);
    expect(mockQueueService.now.calledOnce).to.be.true;
    expect(mockQueueService.now.firstCall.args[0]).to.equal('IntegrationAuditService-StoreIntegrationAudit');
    expect(mockQueueService.now.firstCall.args[1].requestSummary.authorization).to.equal('REDACTED');
  });

  it('preserves safe audit summary values such as oids and titles', function () {
    sinon.stub(trace, 'getActiveSpan').returns(undefined);

    service.startAudit('dc6e5dfa39304d6fad666cb3ce484caf', IntegrationAuditAction.publishDoi, {
      integrationName: IntegrationAuditName.doi,
      requestSummary: {
        oid: 'dc6e5dfa39304d6fad666cb3ce484caf',
        title: 'datacite-validation-error',
        authorization: 'Bearer secret-token',
      },
    });

    const payload = mockQueueService.now.firstCall.args[1];
    expect(payload.requestSummary.oid).to.equal('dc6e5dfa39304d6fad666cb3ce484caf');
    expect(payload.requestSummary.title).to.equal('datacite-validation-error');
    expect(payload.requestSummary.authorization).to.equal('REDACTED');
  });

  it('records DOI integration metadata when requested', function () {
    sinon.stub(trace, 'getActiveSpan').returns(undefined);

    const ctx = service.startAudit('oid-1', IntegrationAuditAction.publishDoi, {
      integrationName: IntegrationAuditName.doi,
      requestSummary: { profile: 'dataPublication' },
    });

    expect(ctx.integrationName).to.equal(IntegrationAuditName.doi);
    expect(mockQueueService.now.firstCall.args[1].integrationName).to.equal(IntegrationAuditName.doi);
    expect(mockQueueService.now.firstCall.args[1].integrationAction).to.equal(IntegrationAuditAction.publishDoi);
  });

  it('generates fallback trace ids when there is no active span', function () {
    sinon.stub(trace, 'getActiveSpan').returns(undefined);

    const ctx = service.startAudit('oid-1', IntegrationAuditAction.syncRecordWithFigshare);

    expect(ctx.traceId).to.match(/^[a-f0-9]{32}$/);
    expect(ctx.spanId).to.match(/^[a-f0-9]{16}$/);
  });

  it('allows child audits to join an existing trace with a parent span', function () {
    sinon.stub(trace, 'getActiveSpan').returns(undefined);

    const ctx = service.startAudit('oid-1', IntegrationAuditAction.publishDoi, {
      integrationName: IntegrationAuditName.doi,
      traceId: 'a'.repeat(32),
      parentSpanId: 'b'.repeat(16),
    });

    expect(ctx.traceId).to.equal('a'.repeat(32));
    expect(ctx.parentSpanId).to.equal('b'.repeat(16));
    expect(ctx.spanId).to.match(/^[a-f0-9]{16}$/);
    expect(ctx.spanId).to.not.equal('b'.repeat(16));
  });

  it('persists directly in integrationtest and sanitizes failure details', function () {
    fixture.config.environment = 'integrationtest';
    sinon.stub(trace, 'getActiveSpan').returns(undefined);

    const ctx = service.startAudit('oid-1', IntegrationAuditAction.publishAfterUploadFilesJob, {
      requestSummary: { token: 'secret-token' },
    });
    service.failAudit(ctx, new Error('publish failed'), {
      responseSummary: { authorization: 'Bearer abc.def.ghi' },
    });

    expect(mockQueueService.now.called).to.be.false;
    expect(mockStorageService.createIntegrationAudit.calledTwice).to.be.true;
    const failurePayload = mockStorageService.createIntegrationAudit.secondCall.args[0];
    expect(failurePayload.status).to.equal('failed');
    expect(failurePayload.errorDetail).to.contain('publish failed');
    expect(failurePayload.responseSummary.authorization).to.equal('REDACTED');
  });

  it('keeps safe nested responseSummary fields while redacting actual credentials', function () {
    fixture.config.environment = 'integrationtest';
    sinon.stub(trace, 'getActiveSpan').returns(undefined);

    const ctx = service.startAudit('dc6e5dfa39304d6fad666cb3ce484caf', IntegrationAuditAction.publishDoi, {
      integrationName: IntegrationAuditName.doi,
    });
    service.failAudit(ctx, new Error('publish failed'), {
      responseSummary: {
        displayErrors: [
          {
            code: 'title-required',
            title: 'datacite-validation-error',
            meta: {
              oid: 'dc6e5dfa39304d6fad666cb3ce484caf',
              authorization: 'Bearer abc.def.ghi',
            },
          },
        ],
      },
    });

    const failurePayload = mockStorageService.createIntegrationAudit.secondCall.args[0];
    const displayError = failurePayload.responseSummary.displayErrors[0];
    expect(displayError.title).to.equal('datacite-validation-error');
    expect(displayError.meta.oid).to.equal('dc6e5dfa39304d6fad666cb3ce484caf');
    expect(displayError.meta.authorization).to.equal('REDACTED');
  });

  it('merges extra requestSummary details into the final audit row', function () {
    fixture.config.environment = 'integrationtest';
    sinon.stub(trace, 'getActiveSpan').returns(undefined);

    const ctx = service.startAudit('oid-1', IntegrationAuditAction.publishDoi, {
      integrationName: IntegrationAuditName.doi,
      requestSummary: {
        event: 'draft',
        forceRun: true,
      },
    });
    service.completeAudit(ctx, {
      message: 'DOI published successfully.',
      requestSummary: {
        requestBody: {
          data: {
            type: 'dois',
            attributes: {
              titles: [{ title: 'Visible title' }],
            },
          },
        },
        authorization: 'Bearer secret-token',
      },
      responseSummary: {
        doi: '10.1234/5678',
      },
    });

    const completionPayload = mockStorageService.createIntegrationAudit.secondCall.args[0];
    expect(completionPayload.requestSummary.event).to.equal('draft');
    expect(completionPayload.requestSummary.forceRun).to.equal(true);
    expect(completionPayload.requestSummary.requestBody.data.attributes.titles[0].title).to.equal('Visible title');
    expect(completionPayload.requestSummary.authorization).to.equal('REDACTED');
  });

  it('swallows persistence failures in storeIntegrationAudit', async function () {
    mockStorageService.createIntegrationAudit.rejects(new Error('storage exploded'));

    service.storeIntegrationAudit({
      attrs: {
        data: {
          redboxOid: 'oid-1',
          integrationName: 'figshare',
          integrationAction: 'syncRecordWithFigshare',
          status: 'started',
          traceId: 'trace-1',
          spanId: 'span-1',
          startedAt: '2025-01-01T00:00:00.000Z',
        },
      },
    });

    await new Promise((resolve) => setImmediate(resolve));
    expect(fixture.log.error.called).to.be.true;
  });

  it('swallows invalid queued payloads in storeIntegrationAudit', function () {
    service.storeIntegrationAudit({
      attrs: {
        data: {
          redboxOid: 'oid-1',
        },
      },
    });

    expect(mockStorageService.createIntegrationAudit.called).to.be.false;
    expect(fixture.log.error.called).to.be.true;
  });

  it('normalizes null optional fields before persisting queued payloads', async function () {
    service.storeIntegrationAudit({
      attrs: {
        data: {
          redboxOid: 'oid-1',
          brandId: 'brand-1',
          integrationName: 'doi',
          integrationAction: 'publishDoiTriggerSync',
          triggeredBy: 'publishDoiTriggerSync',
          message: null,
          errorDetail: null,
          httpStatusCode: null,
          parentSpanId: null,
          completedAt: null,
          durationMs: null,
          requestSummary: { event: 'draft' },
          responseSummary: null,
          status: 'started',
          traceId: 'dd400d83e198e46e940ec54acd8e430c',
          spanId: '44ea46d4a2d6bd14',
          startedAt: '2026-04-14T23:50:30.069Z',
        },
      },
    });

    await new Promise((resolve) => setImmediate(resolve));

    expect(mockStorageService.createIntegrationAudit.calledOnce).to.be.true;
    const payload = mockStorageService.createIntegrationAudit.firstCall.args[0];
    expect(payload.message).to.equal(undefined);
    expect(payload.errorDetail).to.equal(undefined);
    expect(payload.httpStatusCode).to.equal(undefined);
    expect(payload.parentSpanId).to.equal(undefined);
    expect(payload.completedAt).to.equal(undefined);
    expect(payload.durationMs).to.equal(undefined);
    expect(payload.responseSummary).to.equal(undefined);
  });

  it('bounds the storage failure log without forwarding response messages or details', async function () {
    mockStorageService.createIntegrationAudit.resolves({
      success: false,
      message: 'Invalid new record.',
      details: 'message cannot be null',
      isSuccessful: () => false,
    });

    fixture.config.environment = 'integrationtest';
    sinon.stub(trace, 'getActiveSpan').returns(undefined);

    service.startAudit('oid-1', IntegrationAuditAction.publishDoiTriggerSync, {
      integrationName: IntegrationAuditName.doi,
    });

    await new Promise((resolve) => setImmediate(resolve));

    sinon.assert.calledOnce(storageRejected);
    expect(storageRejected.firstCall.args[0]).to.include({
      message: 'Invalid new record.', details: 'message cannot be null',
    });
    expect(fixture.log.error.calledOnceWithExactly('IntegrationAuditService:: Failed to persist integration audit.')).to.be.true;
  });

  for (const response of [null, undefined, {}, { success: false }, { success: true, isSuccessful: () => false }]) {
    it(`does not notify or emit security events without confirmed persistence (${JSON.stringify(response)})`, async function () {
      mockStorageService.createIntegrationAudit.resolves(response);
      const logError = sinon.stub();
      Reflect.set(fixture.log, 'error', logError);
      service.storeIntegrationAudit({
        attrs: {
          data: {
            redboxOid: 'oid-1',
            integrationName: 'doi',
            integrationAction: 'createDoiRequest',
            status: 'success',
            traceId: 'a'.repeat(32),
            spanId: 'b'.repeat(16),
            startedAt: new Date().toISOString(),
          },
        },
      });
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(mockStorageService.createIntegrationAudit.calledOnce).to.be.true;
      expect(mockQueueService.now.called).to.be.false;
      expect(securityEventEmitter.called).to.be.false;
      expect(logError.calledWithMatch('Failed to persist integration audit.')).to.be.true;
      expect(logError.calledWithMatch('Failed to persist integration audit entry.')).to.be.false;
    });
  }

  for (const response of [{ success: true }, { success: false, isSuccessful: () => true }]) {
    it('notifies and emits only after a successful storage acknowledgement', async function () {
      mockStorageService.createIntegrationAudit.resolves(response);
      service.storeIntegrationAudit({
        attrs: {
          data: {
            redboxOid: 'oid-1',
            integrationName: 'doi',
            integrationAction: 'createDoiRequest',
            status: 'success',
            traceId: 'a'.repeat(32),
            spanId: 'b'.repeat(16),
            startedAt: new Date().toISOString(),
          },
        },
      });
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(mockQueueService.now.calledOnce).to.be.true;
      expect(securityEventEmitter.calledOnce).to.be.true;
    });
  }

  it('retains stored audits and notifications when the optional security event service is absent', async function () {
    delete collaborators.SecurityEventService;
    const logError = sinon.stub();
    Reflect.set(fixture.log, 'error', logError);
    service.storeIntegrationAudit({
      attrs: {
        data: {
          redboxOid: 'oid-1',
          integrationName: 'doi',
          integrationAction: 'createDoiRequest',
          status: 'success',
          traceId: 'a'.repeat(32),
          spanId: 'b'.repeat(16),
          startedAt: new Date().toISOString(),
        },
      },
    });
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(mockStorageService.createIntegrationAudit.calledOnce).to.be.true;
    expect(mockQueueService.now.calledOnce).to.be.true;
    expect(logError.called).to.be.false;
  });

  it('delegates audit-log retrieval to storage', async function () {
    const result = await service.getAuditLog({ oid: 'oid-1', page: 1, pageSize: 10 } as any);

    expect(mockStorageService.getIntegrationAudit.calledOnce).to.be.true;
    expect(mockStorageService.countIntegrationAudit.calledOnce).to.be.true;
    expect(result).to.deep.equal({ rows: [{ redboxOid: 'oid-1' }], total: 7 });
  });

  it('groups audit rows into traces with one event per span in started order', async function () {
    mockStorageService.countIntegrationAudit.resolves(11);
    mockStorageService.getIntegrationAudit.resolves([
      {
        id: 'event-11',
        redboxOid: 'oid-1',
        integrationName: 'doi',
        integrationAction: 'createDoiRequest',
        triggeredBy: 'publishDoiTriggerSync',
        status: 'started',
        traceId: 'trace-d',
        spanId: 'span-d3',
        parentSpanId: 'span-d2',
        startedAt: '2026-03-03T00:00:05.500Z',
      },
      {
        id: 'event-10',
        redboxOid: 'oid-1',
        integrationName: 'doi',
        integrationAction: 'createDoiRequest',
        triggeredBy: 'publishDoiTriggerSync',
        status: 'success',
        traceId: 'trace-d',
        spanId: 'span-d3',
        parentSpanId: 'span-d2',
        startedAt: '2026-03-03T00:00:05.500Z',
        completedAt: '2026-03-03T00:00:05.900Z',
        message: 'DataCite create DOI request completed.',
        responseSummary: { data: { id: '10.1234/5678' } },
      },
      {
        id: 'event-9',
        redboxOid: 'oid-1',
        integrationName: 'doi',
        integrationAction: 'publishDoi',
        triggeredBy: 'publishDoiTriggerSync',
        status: 'started',
        traceId: 'trace-d',
        spanId: 'span-d2',
        parentSpanId: 'span-d1',
        startedAt: '2026-03-03T00:00:05.000Z',
      },
      {
        id: 'event-8',
        redboxOid: 'oid-1',
        integrationName: 'doi',
        integrationAction: 'publishDoiTriggerSync',
        triggeredBy: 'publishDoiTriggerSync',
        status: 'started',
        traceId: 'trace-d',
        spanId: 'span-d1',
        startedAt: '2026-03-03T00:00:00.000Z',
      },
      {
        id: 'event-7',
        redboxOid: 'oid-1',
        integrationName: 'doi',
        integrationAction: 'publishDoi',
        triggeredBy: 'publishDoiTriggerSync',
        status: 'success',
        traceId: 'trace-d',
        spanId: 'span-d2',
        parentSpanId: 'span-d1',
        startedAt: '2026-03-03T00:00:05.000Z',
        completedAt: '2026-03-03T00:00:06.000Z',
        message: 'DOI published successfully.',
        responseSummary: { id: '10.1234/5678' },
      },
      {
        id: 'event-6',
        redboxOid: 'oid-1',
        integrationName: 'doi',
        integrationAction: 'publishDoiTriggerSync',
        triggeredBy: 'publishDoiTriggerSync',
        status: 'success',
        traceId: 'trace-d',
        spanId: 'span-d1',
        startedAt: '2026-03-03T00:00:00.000Z',
        completedAt: '2026-03-03T00:00:07.000Z',
        message: 'DOI trigger sync completed.',
      },
      {
        id: 'event-5',
        redboxOid: 'oid-1',
        integrationName: 'figshare',
        integrationAction: 'publishAfterUploadFilesJob',
        triggeredBy: 'admin',
        status: 'started',
        traceId: 'trace-b',
        spanId: 'span-b1',
        startedAt: '2026-03-02T00:00:00.000Z',
      },
      {
        id: 'event-4',
        redboxOid: 'oid-1',
        integrationName: 'figshare',
        integrationAction: 'publishAfterUploadFilesJob',
        triggeredBy: 'admin',
        status: 'failed',
        traceId: 'trace-a',
        spanId: 'span-a2',
        parentSpanId: 'span-a1',
        startedAt: '2026-03-01T00:00:02.000Z',
        completedAt: '2026-03-01T00:00:04.000Z',
      },
      {
        id: 'event-3',
        redboxOid: 'oid-1',
        integrationName: 'figshare',
        integrationAction: 'syncRecordWithFigshare',
        triggeredBy: 'admin',
        status: 'success',
        traceId: 'trace-a',
        spanId: 'span-a1',
        startedAt: '2026-03-01T00:00:00.000Z',
        completedAt: '2026-03-01T00:00:01.000Z',
      },
      {
        id: 'event-2',
        redboxOid: 'oid-1',
        integrationName: 'figshare',
        integrationAction: 'publishAfterUploadFilesJob',
        triggeredBy: 'admin',
        status: 'success',
        traceId: 'trace-c',
        spanId: 'span-c2',
        parentSpanId: 'missing-parent',
        startedAt: '2026-02-28T00:00:03.000Z',
        completedAt: '2026-02-28T00:00:05.000Z',
      },
      {
        id: 'event-1',
        redboxOid: 'oid-1',
        integrationName: 'figshare',
        integrationAction: 'syncRecordWithFigshare',
        triggeredBy: 'admin',
        status: 'success',
        traceId: 'trace-c',
        spanId: 'span-c1',
        startedAt: '2026-02-28T00:00:01.000Z',
        completedAt: '2026-02-28T00:00:02.000Z',
      },
    ]);

    const result = await service.getTraceAuditLog({ oid: 'oid-1', page: 1, pageSize: 10 } as any);

    expect(mockStorageService.countIntegrationAudit.calledOnce).to.be.true;
    expect(mockStorageService.getIntegrationAudit.calledOnce).to.be.true;
    expect(result.total).to.equal(4);
    expect(result.rows.map(row => row.traceId)).to.deep.equal(['trace-d', 'trace-b', 'trace-a', 'trace-c']);
    expect(result.rows[0].status).to.equal('success');
    expect(result.rows[0].actions).to.deep.equal(['publishDoiTriggerSync', 'publishDoi', 'createDoiRequest']);
    expect(result.rows[0].events.map(event => event.spanId)).to.deep.equal(['span-d1', 'span-d2', 'span-d3']);
    expect(result.rows[0].events[0].message).to.equal('DOI trigger sync completed.');
    expect(result.rows[0].events[0].status).to.equal('success');
    expect(result.rows[0].events[1].message).to.equal('DOI published successfully.');
    expect(result.rows[0].events[1].status).to.equal('success');
    expect(result.rows[0].events[1].responseSummary).to.deep.equal({ id: '10.1234/5678' });
    expect(result.rows[0].events[2].message).to.equal('DataCite create DOI request completed.');
    expect(result.rows[0].events[2].status).to.equal('success');
    expect(result.rows[0].events[2].depth).to.equal(2);
    expect(result.rows[0].events[2].responseSummary).to.deep.equal({ data: { id: '10.1234/5678' } });
    expect(result.rows[1].status).to.equal('started');
    expect(result.rows[2].status).to.equal('failed');
    expect(result.rows[2].actions).to.deep.equal(['syncRecordWithFigshare', 'publishAfterUploadFilesJob']);
    expect(result.rows[2].events.map(event => event.spanId)).to.deep.equal(['span-a1', 'span-a2']);
    expect(result.rows[3].events.map(event => event.spanId)).to.deep.equal(['span-c1', 'span-c2']);
    expect(result.rows[3].events[1].depth).to.equal(0);
  });

  it('filters and paginates traces by derived status', async function () {
    mockStorageService.countIntegrationAudit.resolves(4);
    mockStorageService.getIntegrationAudit.resolves([
      {
        redboxOid: 'oid-1',
        integrationAction: 'syncRecordWithFigshare',
        status: 'success',
        traceId: 'trace-1',
        spanId: 'span-1',
        startedAt: '2026-03-01T00:00:00.000Z',
      },
      {
        redboxOid: 'oid-1',
        integrationAction: 'syncRecordWithFigshare',
        status: 'failed',
        traceId: 'trace-2',
        spanId: 'span-2',
        startedAt: '2026-03-02T00:00:00.000Z',
      },
      {
        redboxOid: 'oid-1',
        integrationAction: 'syncRecordWithFigshare',
        status: 'success',
        traceId: 'trace-3',
        spanId: 'span-3',
        startedAt: '2026-03-03T00:00:00.000Z',
      },
      {
        redboxOid: 'oid-1',
        integrationAction: 'syncRecordWithFigshare',
        status: 'failed',
        traceId: 'trace-4',
        spanId: 'span-4',
        startedAt: '2026-03-04T00:00:00.000Z',
      },
    ]);

    const result = await service.getTraceAuditLog({ oid: 'oid-1', status: 'failed', page: 2, pageSize: 1 } as any);

    expect(result.total).to.equal(2);
    expect(result.rows).to.have.length(1);
    expect(result.rows[0].traceId).to.equal('trace-2');
  });

  it('returns only the selected brand and task action with one entry per trace', async function () {
    const root = {
      redboxOid: 'oid-1', brandId: 'brand-1', integrationName: 'storage', integrationAction: 'export',
      traceId: 'first', spanId: 'root', startedAt: '2026-03-01T00:00:00Z', status: 'started',
      requestSummary: { startedBy: 'editor' },
    };
    mockStorageService.countIntegrationAudit.resolves(5);
    mockStorageService.getIntegrationAudit.resolves([
      { ...root, status: 'success', message: 'Export finished', completedAt: '2026-03-01T00:02:00Z' },
      root,
      { ...root, traceId: 'second', startedAt: '2026-03-02T00:00:00Z' },
      { ...root, traceId: 'foreign', brandId: 'brand-2' },
      { ...root, spanId: 'child', parentSpanId: 'root', integrationAction: 'upload', status: 'failed' },
    ]);
    const result = await service.getStatusSummaryWithOutcomes({
      oid: 'oid-1', brandId: 'brand-1', integrationName: 'storage', integrationAction: 'export',
    }, {});
    expect(result.map(row => row.traceId)).to.deep.equal(['second', 'first']);
    expect(result[1]).to.include({
      status: 'success', startedBy: 'editor', updatedAt: '2026-03-01T00:02:00Z', message: 'Export finished',
    });
  });

  it('orders attempts by instant and retains the latest status of less active integrations', async function () {
    const common = { redboxOid: 'oid-1', integrationAction: 'export', status: 'failed' };
    const rows = [
      { ...common, integrationName: 'archive', traceId: 'archive', startedAt: '2026-03-01T00:00:00Z' },
      ...Array.from({ length: 10 }, (_, i) => ({
        ...common, integrationName: 'storage', traceId: `attempt-${i}`, startedAt: `2026-03-02T10:0${i}:00+10:00`,
      })),
      { ...common, integrationName: 'storage', traceId: 'retry', status: 'success', startedAt: '2026-03-02T01:00:00Z' },
    ];
    mockStorageService.countIntegrationAudit.resolves(rows.length);
    mockStorageService.getIntegrationAudit.resolves(rows);
    const result = await service.getStatusSummaryWithOutcomes({ oid: 'oid-1', integrationAction: 'export' }, {});
    expect(result[0]).to.include({ traceId: 'retry', status: 'success' });
    expect(result.map(row => row.traceId)).to.include('archive').and.not.include('attempt-0');
  });

  it('getStatusSummary filters by integrationName (single)', async function () {
    mockStorageService.countIntegrationAudit.resolves(4);
    mockStorageService.getIntegrationAudit.resolves([
      {
        redboxOid: 'oid-1',
        integrationName: 'figshare',
        integrationAction: 'syncRecordWithFigshare',
        status: 'success',
        traceId: 'trace-1',
        spanId: 'span-1',
        startedAt: '2026-03-01T00:00:00.000Z',
      },
      {
        redboxOid: 'oid-1',
        integrationName: 'doi',
        integrationAction: 'publishDoi',
        status: 'success',
        traceId: 'trace-2',
        spanId: 'span-2',
        startedAt: '2026-03-02T00:00:00.000Z',
      },
    ]);

    const result = await service.getStatusSummary({ oid: 'oid-1', integrationName: 'doi' } as any);

    expect(result).to.have.length(1);
    expect(result[0].integrationName).to.equal('doi');
  });

  it('getStatusSummary filters by integrationName (CSV multiple)', async function () {
    mockStorageService.countIntegrationAudit.resolves(4);
    mockStorageService.getIntegrationAudit.resolves([
      {
        redboxOid: 'oid-1',
        integrationName: 'figshare',
        integrationAction: 'syncRecordWithFigshare',
        status: 'success',
        traceId: 'trace-1',
        spanId: 'span-1',
        startedAt: '2026-03-01T00:00:00.000Z',
      },
      {
        redboxOid: 'oid-1',
        integrationName: 'doi',
        integrationAction: 'publishDoi',
        status: 'success',
        traceId: 'trace-2',
        spanId: 'span-2',
        startedAt: '2026-03-02T00:00:00.000Z',
      },
      {
        redboxOid: 'oid-1',
        integrationName: 'figshare',
        integrationAction: 'publishAfterUploadFilesJob',
        status: 'success',
        traceId: 'trace-3',
        spanId: 'span-3',
        startedAt: '2026-03-03T00:00:00.000Z',
      },
    ]);

    const result = await service.getStatusSummary({ oid: 'oid-1', integrationName: 'figshare,doi' } as any);

    expect(result).to.have.length(2);
    expect(result.map(r => r.integrationName).sort()).to.deep.equal(['doi', 'figshare']);
  });

  it('getStatusSummary returns empty for non-matching integrationName', async function () {
    mockStorageService.countIntegrationAudit.resolves(4);
    mockStorageService.getIntegrationAudit.resolves([
      {
        redboxOid: 'oid-1',
        integrationName: 'figshare',
        integrationAction: 'syncRecordWithFigshare',
        status: 'success',
        traceId: 'trace-1',
        spanId: 'span-1',
        startedAt: '2026-03-01T00:00:00.000Z',
      },
    ]);

    const result = await service.getStatusSummary({ oid: 'oid-1', integrationName: 'nonexistent' } as any);

    expect(result).to.have.length(0);
  });

  it('does not merge trace-less rows that share the same timestamp', async function () {
    mockStorageService.countIntegrationAudit.resolves(2);
    mockStorageService.getIntegrationAudit.resolves([
      {
        redboxOid: 'oid-1',
        integrationName: 'figshare',
        integrationAction: 'syncRecordWithFigshare',
        status: 'failed',
        startedAt: '2026-03-01T00:00:00.000Z',
        completedAt: '2026-03-01T00:00:01.000Z',
      },
      {
        redboxOid: 'oid-1',
        integrationName: 'figshare',
        integrationAction: 'syncRecordWithFigshare',
        status: 'success',
        startedAt: '2026-03-01T00:00:00.000Z',
        completedAt: '2026-03-01T00:00:02.000Z',
      },
    ]);

    const result = await service.getTraceAuditLog({ oid: 'oid-1' } as any);

    expect(result.total).to.equal(2);
    expect(result.rows).to.have.length(2);
    expect(result.rows.map(row => row.status).sort()).to.deep.equal(['failed', 'success']);
  });

  it('extractKeyResult reads doi from responseSummary.data.id (DataCite JSON:API mint shape)', async function () {
    mockStorageService.countIntegrationAudit.resolves(2);
    mockStorageService.getIntegrationAudit.resolves([
      {
        redboxOid: 'oid-1',
        integrationName: 'doi',
        integrationAction: 'publishDoi',
        status: 'success',
        traceId: 'trace-doi',
        spanId: 'span-1',
        startedAt: '2026-03-01T00:00:00.000Z',
        completedAt: '2026-03-01T00:00:01.000Z',
      },
      {
        redboxOid: 'oid-1',
        integrationName: 'doi',
        integrationAction: 'createDoiRequest',
        status: 'success',
        traceId: 'trace-doi',
        spanId: 'span-2',
        startedAt: '2026-03-01T00:00:00.000Z',
        completedAt: '2026-03-01T00:00:02.000Z',
        responseSummary: { data: { id: '10.1234/mint-test' } },
      },
    ]);

    const statusResult = await service.getStatusSummary({ oid: 'oid-1' } as any);
    expect(statusResult).to.have.length(1);
    expect(statusResult[0].keyResult?.doi).to.equal('10.1234/mint-test');
  });

  describe('DOI outcome after a metadata-only update', function () {
    function metadataOnlyUpdateRows(state: string) {
      return [
        {
          redboxOid: 'oid-1',
          integrationName: 'doi',
          integrationAction: 'updateDoi',
          status: 'success',
          traceId: 'trace-doi-refresh',
          spanId: 'span-1',
          startedAt: '2026-03-01T00:00:00.000Z',
          completedAt: '2026-03-01T00:00:02.000Z',
          requestSummary: { action: 'update', profile: 'dataPublication' },
        },
        {
          redboxOid: 'oid-1',
          integrationName: 'doi',
          integrationAction: 'updateDoiRequest',
          status: 'success',
          traceId: 'trace-doi-refresh',
          spanId: 'span-2',
          parentSpanId: 'span-1',
          startedAt: '2026-03-01T00:00:01.000Z',
          completedAt: '2026-03-01T00:00:02.000Z',
          requestSummary: { action: 'update', method: 'patch', path: '/dois/10.1234%2Fdraft' },
          responseSummary: { data: { id: '10.1234/draft', attributes: { state } } },
        },
      ];
    }

    it('reports a draft DOI on an embargoed record as draft-assigned', async function () {
      mockStorageService.countIntegrationAudit.resolves(2);
      mockStorageService.getIntegrationAudit.resolves(metadataOnlyUpdateRows('draft'));

      const result = await service.getStatusSummaryWithOutcomes(
        { oid: 'oid-1', integrationName: 'doi' } as any,
        { workflowStage: 'embargoed', citationDoi: '10.1234/draft' } as any
      );

      expect(result[0].keyResult?.doiState).to.equal('draft');
      expect(result[0].outcome?.state).to.equal('draft-assigned');
    });

    it('reports a findable DOI as published before the record reaches a published stage', async function () {
      mockStorageService.countIntegrationAudit.resolves(2);
      mockStorageService.getIntegrationAudit.resolves(metadataOnlyUpdateRows('findable'));

      const result = await service.getStatusSummaryWithOutcomes(
        { oid: 'oid-1', integrationName: 'doi' } as any,
        { workflowStage: 'draft', citationDoi: '10.1234/draft' } as any
      );

      expect(result[0].outcome?.state).to.equal('published');
    });

    it('does not report a registered DOI as published on a published record', async function () {
      mockStorageService.countIntegrationAudit.resolves(2);
      mockStorageService.getIntegrationAudit.resolves(metadataOnlyUpdateRows('registered'));

      const result = await service.getStatusSummaryWithOutcomes(
        { oid: 'oid-1', integrationName: 'doi' } as any,
        { workflowStage: 'published', citationDoi: '10.1234/draft' } as any
      );

      expect(result[0].keyResult?.event).to.equal(undefined);
      expect(result[0].outcome).to.deep.include({
        state: 'registered',
        severity: 'pending',
        labelKey: '@integration-status-outcome-doi-registered',
        helpKey: '@integration-status-outcome-doi-registered-help',
      });
    });
  });

  for (const event of ['register', 'hide']) {
    it(`reports a DOI state change with the ${event} event as registered on a published record`, async function () {
      mockStorageService.countIntegrationAudit.resolves(2);
      mockStorageService.getIntegrationAudit.resolves([
        {
          redboxOid: 'oid-1',
          integrationName: 'doi',
          integrationAction: 'changeDoiState',
          status: 'success',
          traceId: 'trace-doi-state',
          spanId: 'span-1',
          startedAt: '2026-03-01T00:00:00.000Z',
          completedAt: '2026-03-01T00:00:02.000Z',
          requestSummary: { doi: '10.1234/hidden', event },
          responseSummary: { changed: true, doi: '10.1234/hidden', event },
        },
        {
          redboxOid: 'oid-1',
          integrationName: 'doi',
          integrationAction: 'changeDoiStateRequest',
          status: 'success',
          traceId: 'trace-doi-state',
          spanId: 'span-2',
          parentSpanId: 'span-1',
          startedAt: '2026-03-01T00:00:01.000Z',
          completedAt: '2026-03-01T00:00:02.000Z',
          requestSummary: { doi: '10.1234/hidden', event, method: 'put', path: '/dois/10.1234%2Fhidden' },
          responseSummary: { changed: true, doi: '10.1234/hidden', event },
        },
      ]);

      const result = await service.getStatusSummaryWithOutcomes(
        { oid: 'oid-1', integrationName: 'doi' } as any,
        { workflowStage: 'published', citationDoi: '10.1234/hidden' } as any
      );

      expect(result[0].keyResult?.event).to.equal(event);
      expect(result[0].outcome?.state).to.equal('registered');
    });
  }

  it('extractKeyResult reads articleId from responseSummary (figshare shape)', async function () {
    mockStorageService.countIntegrationAudit.resolves(1);
    mockStorageService.getIntegrationAudit.resolves([
      {
        redboxOid: 'oid-1',
        integrationName: 'figshare',
        integrationAction: 'syncRecordWithFigshare',
        status: 'success',
        traceId: 'trace-fig',
        spanId: 'span-1',
        startedAt: '2026-03-01T00:00:00.000Z',
        completedAt: '2026-03-01T00:00:01.000Z',
        responseSummary: { articleId: '98765', phases: ['metadata sync'] },
      },
    ]);

    const statusResult = await service.getStatusSummary({ oid: 'oid-1' } as any);
    expect(statusResult).to.have.length(1);
    expect(statusResult[0].keyResult?.articleId).to.equal('98765');
  });

  it('applies a registered custom outcome mapper for an unknown integration name', async function () {
    service.registerOutcomeMapper('rda', (summary) => {
      if (summary.status === 'failed') {
        return { state: 'error', severity: 'error', labelKey: '@integration-status-outcome-rda-error' };
      }
      if (summary.status === 'success') {
        return { state: 'published', severity: 'success', labelKey: '@integration-status-outcome-rda-published' };
      }
      return { state: 'none', severity: 'none', labelKey: '@integration-status-outcome-rda-none' };
    });

    mockStorageService.countIntegrationAudit.resolves(2);
    mockStorageService.getIntegrationAudit.resolves([
      {
        redboxOid: 'oid-1',
        integrationName: 'rda',
        integrationAction: 'produceMetadataFiles',
        status: 'success',
        traceId: 'trace-rda',
        spanId: 'span-rda-1',
        startedAt: '2026-03-01T00:00:00.000Z',
        completedAt: '2026-03-01T00:00:03.000Z',
      },
      {
        redboxOid: 'oid-1',
        integrationName: 'rda',
        integrationAction: 'produceRIFCS',
        status: 'success',
        traceId: 'trace-rda',
        spanId: 'span-rda-2',
        parentSpanId: 'span-rda-1',
        startedAt: '2026-03-01T00:00:01.000Z',
        completedAt: '2026-03-01T00:00:02.000Z',
      },
    ]);

    const result = await service.getStatusSummaryWithOutcomes({ oid: 'oid-1', integrationName: 'rda' } as any, {} as any);

    expect(result).to.have.length(1);
    expect(result[0].integrationName).to.equal('rda');
    expect(result[0].outcome?.state).to.equal('published');
    expect(result[0].outcome?.severity).to.equal('success');
  });

  it('synthesizes a none tile for a registered integration name with no audit rows', async function () {
    service.registerOutcomeMapper('rda', (summary) => {
      if (summary.status === 'none') {
        return { state: 'none', severity: 'none', labelKey: '@integration-status-outcome-rda-none' };
      }
      return undefined;
    });

    mockStorageService.countIntegrationAudit.resolves(0);
    mockStorageService.getIntegrationAudit.resolves([]);

    const result = await service.getStatusSummaryWithOutcomes({ oid: 'oid-1', integrationName: 'rda' } as any, {} as any);

    expect(result).to.have.length(1);
    expect(result[0].integrationName).to.equal('rda');
    expect(result[0].synthesized).to.equal(true);
    expect(result[0].outcome?.state).to.equal('none');
  });

  it('allows a custom mapper to override the built-in DOI mapper without binding this', async function () {
    mockStorageService.countIntegrationAudit.resolves(0);
    mockStorageService.getIntegrationAudit.resolves([]);
    service.registerOutcomeMapper(' DOI ', function (this: unknown) {
      expect(this).to.equal(undefined);
      return { state: 'none', severity: 'none', labelKey: '@custom-doi' };
    });

    const result = await service.getStatusSummaryWithOutcomes({ oid: 'oid-1', integrationName: 'doi' } as any, {} as any);
    expect(result[0].outcome?.labelKey).to.equal('@custom-doi');
  });

  it('only synthesizes constructor after explicit registration and uses the last mapper', async function () {
    mockStorageService.countIntegrationAudit.resolves(0);
    mockStorageService.getIntegrationAudit.resolves([]);
    const params = { oid: 'oid-1', integrationName: 'constructor,unregistered' } as any;

    expect(await service.getStatusSummaryWithOutcomes(params, {} as any)).to.have.length(0);

    service.registerOutcomeMapper('constructor', () => undefined);
    service.registerOutcomeMapper(' Constructor ', () => ({
      state: 'none',
      severity: 'none',
      labelKey: '@integration-status-outcome-custom-none',
    }));

    const result = await service.getStatusSummaryWithOutcomes(params, {} as any);
    expect(result).to.have.length(1);
    expect(result[0].integrationName).to.equal('constructor');
    expect(result[0].outcome?.labelKey).to.equal('@integration-status-outcome-custom-none');
  });

  it('does not synthesize a tile for an unregistered integration name', async function () {
    mockStorageService.countIntegrationAudit.resolves(0);
    mockStorageService.getIntegrationAudit.resolves([]);

    const result = await service.getStatusSummaryWithOutcomes({ oid: 'oid-1', integrationName: 'unregistered' } as any, {} as any);

    expect(result).to.have.length(0);
  });

  it('filters traces by integration name before pagination', async function () {
    mockStorageService.countIntegrationAudit.resolves(4);
    mockStorageService.getIntegrationAudit.resolves([
      {
        redboxOid: 'oid-1',
        integrationName: 'figshare',
        integrationAction: 'syncRecordWithFigshare',
        status: 'success',
        traceId: 'trace-1',
        spanId: 'span-1',
        startedAt: '2026-03-01T00:00:00.000Z',
      },
      {
        redboxOid: 'oid-1',
        integrationName: 'doi',
        integrationAction: 'publishDoi',
        status: 'success',
        traceId: 'trace-2',
        spanId: 'span-2',
        startedAt: '2026-03-02T00:00:00.000Z',
      },
      {
        redboxOid: 'oid-1',
        integrationName: 'figshare',
        integrationAction: 'publishAfterUploadFilesJob',
        status: 'success',
        traceId: 'trace-3',
        spanId: 'span-3',
        startedAt: '2026-03-03T00:00:00.000Z',
      },
    ]);

    const result = await service.getTraceAuditLog({ oid: 'oid-1', integrationName: 'fig', page: 1, pageSize: 10 } as any);

    expect(result.total).to.equal(2);
    expect(result.rows.map(row => row.traceId)).to.deep.equal(['trace-3', 'trace-1']);
  });

  it('filters traces by comma-separated integration names', async function () {
    mockStorageService.countIntegrationAudit.resolves(3);
    mockStorageService.getIntegrationAudit.resolves([
      {
        redboxOid: 'oid-1',
        integrationName: 'doi',
        integrationAction: 'publishDoi',
        status: 'success',
        traceId: 'trace-doi',
        spanId: 'span-doi',
        startedAt: '2026-03-01T00:00:00.000Z',
      },
      {
        redboxOid: 'oid-1',
        integrationName: 'figshare',
        integrationAction: 'syncRecordWithFigshare',
        status: 'success',
        traceId: 'trace-figshare',
        spanId: 'span-figshare',
        startedAt: '2026-03-02T00:00:00.000Z',
      },
      {
        redboxOid: 'oid-1',
        integrationName: 'rda',
        integrationAction: 'syncRda',
        status: 'success',
        traceId: 'trace-rda',
        spanId: 'span-rda',
        startedAt: '2026-03-03T00:00:00.000Z',
      },
    ]);

    const result = await service.getTraceAuditLog({ oid: 'oid-1', integrationName: 'doi,figshare', page: 1, pageSize: 10 } as any);

    expect(result.total).to.equal(2);
    expect(result.rows.map(row => row.integrationName).sort()).to.deep.equal(['doi', 'figshare']);
  });

  describe('persistEntry - notification enqueue', function () {
    let mockStorageService: Record<string, sinon.SinonStub>;
    let mockQueueService: Record<string, sinon.SinonStub>;

    beforeEach(function () {
      mockStorageService = {
        createIntegrationAudit: sinon.stub().resolves({ success: true, isSuccessful: () => true }),
        getIntegrationAudit: sinon.stub().resolves([]),
        countIntegrationAudit: sinon.stub().resolves(0),
      };
      mockQueueService = {
        now: sinon.stub(),
      };

      fixture = createDomainFixture({
        config: {
          storage: { serviceName: 'mongostorageservice' },
          environment: 'development',
        },
        collaborators: {
          mongostorageservice: mockStorageService,
        },
        log: createSinonStubLogger(sinon),
      });

      installRepositoryFixtures();
      collaborators.AgendaQueueService = mockQueueService;
      service = new Services.IntegrationAuditService({ storage: collaborators.RedboxJavaStorageService ?? fixture.collaborators[fixture.config.storage?.serviceName], log: fixture.log, get environment() { return fixture.config.environment; }, enqueue: (name, entry) => collaborators.AgendaQueueService.now(name, entry), emitSecurityEvent: async entry => await collaborators.SecurityEventService?.emitFromIntegrationAudit(entry) });

    });

    afterEach(async function () {
    await service.drain();
      restoreRepositoryFixtures();
      delete collaborators.AgendaQueueService;
      sinon.restore();
    });

    it('enqueues IntegrationNotificationService-Dispatch for failed status', async function () {
      const auditData = {
        redboxOid: 'oid-1',
        integrationName: 'figshare',
        integrationAction: 'syncRecordWithFigshare',
        status: 'failed',
        traceId: 'a'.repeat(32),
        spanId: 'b'.repeat(16),
        startedAt: new Date().toISOString(),
      };
      service.storeIntegrationAudit({ attrs: { data: auditData } });
      await new Promise(resolve => setImmediate(resolve));

      expect(mockQueueService.now.calledOnce).to.be.true;
      expect(mockQueueService.now.firstCall.args[0]).to.equal('IntegrationNotificationService-Dispatch');
    });

    it('enqueues IntegrationNotificationService-Dispatch for success status', async function () {
      const auditData = {
        redboxOid: 'oid-1',
        integrationName: 'figshare',
        integrationAction: 'syncRecordWithFigshare',
        status: 'success',
        traceId: 'a'.repeat(32),
        spanId: 'b'.repeat(16),
        startedAt: new Date().toISOString(),
      };
      service.storeIntegrationAudit({ attrs: { data: auditData } });
      await new Promise(resolve => setImmediate(resolve));

      expect(mockQueueService.now.calledOnce).to.be.true;
      expect(mockQueueService.now.firstCall.args[0]).to.equal('IntegrationNotificationService-Dispatch');
    });

    it('does not enqueue notification for started status', async function () {
      const auditData = {
        redboxOid: 'oid-1',
        integrationName: 'figshare',
        integrationAction: 'syncRecordWithFigshare',
        status: 'started',
        traceId: 'a'.repeat(32),
        spanId: 'b'.repeat(16),
        startedAt: new Date().toISOString(),
      };
      service.storeIntegrationAudit({ attrs: { data: auditData } });
      await new Promise(resolve => setImmediate(resolve));

      expect(mockQueueService.now.called).to.be.false;
    });

    it('does not break persistEntry when enqueue throws', async function () {
      mockQueueService.now.throws(new Error('Queue unavailable'));

      const auditData = {
        redboxOid: 'oid-1',
        integrationName: 'figshare',
        integrationAction: 'syncRecordWithFigshare',
        status: 'failed',
        traceId: 'a'.repeat(32),
        spanId: 'b'.repeat(16),
        startedAt: new Date().toISOString(),
      };
      service.storeIntegrationAudit({ attrs: { data: auditData } });
      await new Promise(resolve => setImmediate(resolve));

      expect(mockStorageService.createIntegrationAudit.called).to.be.true;
      expect(fixture.log.error.called).to.be.true;
    });

    it('does not leak an unhandled rejection when enqueue rejects asynchronously', async function () {
      // AgendaQueueService.now is async; an unknown job rejects the returned promise.
      // The audit service must handle that rejection rather than let it escape and crash.
      const unhandled: unknown[] = [];
      const onUnhandled = (reason: unknown) => unhandled.push(reason);
      process.on('unhandledRejection', onUnhandled);
      try {
        mockQueueService.now.rejects(new Error(`Unknown job 'IntegrationNotificationService-Dispatch'`));

        const auditData = {
          redboxOid: 'oid-1',
          integrationName: 'figshare',
          integrationAction: 'syncRecordWithFigshare',
          status: 'failed',
          traceId: 'a'.repeat(32),
          spanId: 'b'.repeat(16),
          startedAt: new Date().toISOString(),
        };
        service.storeIntegrationAudit({ attrs: { data: auditData } });
        // Allow the rejected enqueue promise and its handler to settle.
        await new Promise(resolve => setImmediate(resolve));
        await new Promise(resolve => setImmediate(resolve));

        expect(mockStorageService.createIntegrationAudit.called).to.be.true;
        expect(fixture.log.error.called).to.be.true;
        expect(unhandled).to.have.length(0);
      } finally {
        process.removeListener('unhandledRejection', onUnhandled);
      }
    });
  });
});
  before(async function () {
    ({ expect } = await import('chai'));
  });
