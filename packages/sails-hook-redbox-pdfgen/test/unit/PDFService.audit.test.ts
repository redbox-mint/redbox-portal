const { Cause, Effect } = require('effect');
import sinon from 'sinon';
const { expect } = require('@researchdatabox/redbox-dev-tools/testing');
const {
  pdfDependencies,
  waitForAssertion,
  navigationResponse,
  navigationRequest,
} = require('../support/pdfFixture');



type StubAuditService = {
  startAudit: sinon.SinonStub;
  completeAudit: sinon.SinonStub;
  failAudit: sinon.SinonStub;
};

function installAuditServiceStub(): StubAuditService {
  let nextId = 0;
  const startAudit = sinon.stub().callsFake((oid: string, action: string, opts?: any) => {
    nextId += 1;
    return {
      redboxOid: oid,
      integrationName: opts?.integrationName ?? 'pdf',
      integrationAction: action,
      triggeredBy: opts?.triggeredBy,
      traceId: opts?.traceId ?? `trace-${nextId}`,
      spanId: `span-${nextId}`,
      parentSpanId: opts?.parentSpanId,
      startedAt: new Date().toISOString(),
      requestSummary: opts?.requestSummary,
      brandId: opts?.brandId,
    };
  });
  const completeAudit = sinon.stub();
  const failAudit = sinon.stub();
  const stub: StubAuditService = { startAudit, completeAudit, failAudit };
  return stub;
}

describe('PDFService Integration Audit', () => {
  let pdfService: any;
  let input: any;
  let mockPage: any;
  let mockBrowser: any;
  let auditStub: StubAuditService;

  beforeEach(async function () {
    this.timeout(10000);
    auditStub = installAuditServiceStub();
    input = pdfDependencies({ audit: auditStub });
    const { Services } = require('../../dist/extension.js');
    pdfService = new Services.PDF(input);
    await pdfService.initialize();
    await pdfService.activate();

    mockPage = {
      setRequestInterception: sinon.stub().resolves(),
      on: sinon.stub(),
      emulateMediaType: sinon.stub().resolves(),
      mainFrame: sinon.stub().returns({}),
      url: sinon.stub().callsFake(() => mockPage.goto.lastCall.args[0]),
      goto: sinon.stub().callsFake(async (url: string) => navigationResponse(url)),
      waitForNetworkIdle: sinon.stub().resolves(),
      waitForSelector: sinon.stub().resolves(),
      waitForFunction: sinon.stub().resolves(),
      pdf: sinon.stub().resolves(Buffer.from('mock pdf content')),
      close: sinon.stub().resolves(),
    };

    mockBrowser = {
      newPage: sinon.stub().resolves(mockPage),
      close: sinon.stub().resolves(),
      process: () => ({ kill: sinon.stub() }),
    };

    sinon.stub(pdfService, 'launchBrowser').resolves(mockBrowser);
  });

  afterEach(async () => {
    await pdfService?.close();
    sinon.restore();

  });

  function mockSavedVersion() {
    const record = { revision: 2, metaMetadata: { brandId: 1 } };
    const options = { retryDelayMs: 1, maxRetries: 1 };
    const key = { oid: 'oid', brandId: '1', revision: 2, rendition: 'pdf:pdf' };
    const update = sinon.stub().resolves({ matchedCount: 1 });
    const claim = sinon.stub().onFirstCall().resolves({ ...key, renderOptions: options }).onSecondCall().resolves(null);
    const register = sinon.stub().resolves(true);
    const read = sinon.stub().resolves([]);
    const { renditionJobOperations } = require('@researchdatabox/redbox-core/dist/persistence/rendition-job/PrismaRenditionJobRepository');
    const repository = renditionJobOperations({ updateOne: update, findOneAndUpdate: claim, insertOne: register }, read);
    const owner = Object.freeze({});
    const jobs = require('@researchdatabox/redbox-core/dist/record-rendition-job');
    const access = sinon.stub(require('@researchdatabox/redbox-core/dist/persistence/rendition-job/runtime'), 'getRenditionJobRepository')
      .callsFake((scope: unknown) => {
        expect(scope).to.equal(owner);
        return repository;
      });
    input.renditions = {
      register: (key: unknown, options: unknown) => jobs.registerRecordRenditionJob(key, options, owner),
      claim: (worker: string) => jobs.claimRecordRenditionJob(worker, owner),
      get: (key: unknown) => jobs.getRecordRenditionJob(key, owner),
    };
    input.wake = sinon.stub().resolves();
    input.records = { getMeta: sinon.stub().resolves(record) };
    input.datastreams.listDatastreams = sinon.stub().resolves([{ fileId: 'stored' }]);
    return { record, key, update, claim, register, read, access };
  }

  it('does not wake a duplicate job and drains accepted dispatch before closing', async () => {
    const register = sinon.stub().resolves(false);
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    input.renditions = { register, claim: sinon.stub().returns(pending) };
    input.wake = sinon.stub();
    await pdfService.queueSavedVersionPdf('oid', { revision: 2, metaMetadata: { brandId: 1 } }, {}, {}, 2);
    sinon.assert.calledOnce(register);
    sinon.assert.notCalled(input.wake);
    const dispatch = pdfService.processSavedVersionPdf();
    const closed = sinon.stub();
    const closing = pdfService.close().then(closed);
    await new Promise<void>(resolve => setImmediate(resolve));
    sinon.assert.notCalled(closed);
    release();
    await Promise.all([dispatch, closing]);
    sinon.assert.calledOnce(input.renditions.claim);
    sinon.assert.calledOnce(closed);
    await require('node:assert/strict').rejects(pdfService.processSavedVersionPdf(), /active application/);
  });

  it('persists distinct prefix jobs before wake-up and recovers when wake-up fails', async () => {
    const { record, claim, register, access } = mockSavedVersion();
    const now = sinon.stub().rejects(new Error('queue unavailable'));
    input.wake = now;
    try {
      await pdfService.queueSavedVersionPdf('oid', record, {}, {}, 1);
      sinon.assert.notCalled(register);
      sinon.assert.notCalled(now);

      for (const pdfPrefix of ['rdmp-pdf', 'archive-pdf']) {
        await pdfService.queueSavedVersionPdf('oid', record, {
          pdfOptions: { pdfPrefix },
          triggerCondition: '<%= user.roles.some(role => role.name === "Researcher") %>',
        }, { roles: [{ name: 'Researcher' }] }, 2);
        const key = { oid: 'oid', brandId: '1', revision: 2, rendition: `pdf:${pdfPrefix}` };
        sinon.assert.calledWithExactly(register, { ...key, status: 'queued', renderOptions: { pdfPrefix }, leaseUntil: 0 });
      }
      sinon.assert.callOrder(register, now);
      mockPage.$eval = sinon.stub().resolves('2');
      claim.onFirstCall().resolves({ ...register.firstCall.args[0], artifactId: '' });
      await pdfService.processSavedVersionPdf();
      expect(mockPage.pdf.calledOnce).to.equal(true);
      expect(input.datastreams.addDatastream.firstCall.args[1].fileId).to.match(/^rdmp-pdf-/);
    } finally {
      access.restore();
    }
  });

  it('persists the failed attempt and releases the claim during retry backoff', async () => {
    const { claim, key, update, access } = mockSavedVersion();
    try {
      mockPage.$eval = sinon.stub().resolves('2');
      mockPage.pdf.onFirstCall().rejects(new Error('temporary renderer failure'));
      await Promise.all([pdfService.processSavedVersionPdf(), pdfService.processSavedVersionPdf()]);
      expect(mockPage.pdf.callCount).to.equal(1);
      expect(update.firstCall.args[1].$inc).to.deep.equal({ attempts: 1 });
      expect(update.lastCall.args[1].$set.status).to.equal('retrying');
      expect(update.lastCall.args[1].$unset).to.deep.equal({ leaseId: '' });

      claim.resolves({ ...key, attempts: 1, renderOptions: { maxRetries: 1 } });
      mockPage.pdf.onSecondCall().rejects(new Error('renderer failure after restart'));
      await pdfService.processSavedVersionPdf();
      expect(mockPage.pdf.callCount).to.equal(2);
      expect(update.lastCall.args[1].$set.status).to.equal('failed');
    } finally {
      access.restore();
    }
  });

  it('adopts an already stored artifact after losing its publication lease', async () => {
    const { claim, key, update, access } = mockSavedVersion();
    try {
      mockPage.$eval = sinon.stub().resolves('2');
      update.withArgs(sinon.match.any, sinon.match.has('$set', sinon.match.has('status', 'ready')))
        .onFirstCall().resolves({ matchedCount: 0 }).onSecondCall().resolves({ matchedCount: 1 });

      await pdfService.processSavedVersionPdf();
      const fileId = input.datastreams.addDatastream.firstCall.args[1].fileId;
      expect(update.args.some(([, mutation]) => mutation.$set?.artifactId === fileId)).to.equal(true);
      claim.onSecondCall().resolves({ ...key, artifactId: fileId, attempts: 1 });
      await pdfService.processSavedVersionPdf();
      expect(mockPage.pdf.calledOnce).to.equal(true);
      expect(input.datastreams.addDatastream.calledOnce).to.equal(true);
      expect(update.lastCall.args[1].$set).to.deep.equal({ status: 'ready', fileId });
    } finally {
      access.restore();
    }
  });

  it('removes a late promotion after confirming the job was superseded', async () => {
    const { update, read, access } = mockSavedVersion();
    read.resolves([{ status: 'superseded' }]);
    input.datastreams.removeDatastream = sinon.stub().resolves();
    mockPage.$eval = sinon.stub().resolves('2');
    update.withArgs(sinon.match.any, sinon.match.has('$set', sinon.match.has('status', 'ready')))
      .resolves({ matchedCount: 0 });
    try {
      await pdfService.processSavedVersionPdf();
      const datastream = input.datastreams.addDatastream.firstCall.args[1];
      sinon.assert.calledOnceWithExactly(input.datastreams.removeDatastream, 'oid', sinon.match.has('fileId', datastream.fileId));
    } finally {
      access.restore();
    }
  });

  it('does not share staging or promotion across workers when ownership expires during a write', async () => {
    const { update, claim, key, access } = mockSavedVersion();
    mockPage.$eval = sinon.stub().resolves('2');
    const staging = { put: sinon.stub().resolves(), delete: sinon.stub().resolves() };
    input.stagingDisk = () => staging;
    let resumeWrite!: () => void;
    staging.put.onFirstCall().returns(new Promise<void>(resolve => { resumeWrite = resolve; }));
    const replacement = new pdfService.constructor(input);
    await replacement.initialize();
    await replacement.activate();
    sinon.stub(replacement, 'launchBrowser').resolves(mockBrowser);
    try {
      const first = pdfService.processSavedVersionPdf();
      await waitForAssertion(() => sinon.assert.calledOnce(staging.put));
      const abandoned = staging.put.firstCall.args[0];
      const oldLeaseId = update.firstCall.args[0].leaseId;
      update.withArgs(sinon.match({ leaseId: oldLeaseId }), sinon.match.has('$set', sinon.match.has('leaseUntil')))
        .resolves({ matchedCount: 0 });
      input.datastreams.listDatastreams.withArgs('oid', abandoned).resolves([]);
      input.datastreams.removeDatastream = sinon.stub().resolves();
      claim.onSecondCall().resolves({ ...key, attempts: 1, artifactId: abandoned });
      await replacement.processSavedVersionPdf();
      const published = staging.put.secondCall.args[0];
      expect(published).not.to.equal(abandoned);
      resumeWrite();
      await first;

      expect(input.datastreams.addDatastream.calledOnce).to.equal(true);
      expect(input.datastreams.addDatastream.firstCall.args[1].fileId).to.equal(published);
      sinon.assert.calledOnceWithExactly(staging.delete, abandoned);
      expect(input.datastreams.removeDatastream.firstCall.args[1].fileId).to.equal(abandoned);
    } finally {
      resumeWrite();
      await replacement.close();
      access.restore();
    }
  });

  it('publishes a recovered verified artifact as history after the record advances', async () => {
    const { claim, key, update, record, access } = mockSavedVersion();
    const fileId = 'plan-pdf-oid-1733000000000-12345678-1234-1234-1234-123456789abc.pdf';
    claim.onFirstCall().resolves({ ...key, artifactId: fileId, attempts: 1 });
    input.records.getMeta.resolves({ ...record, revision: 3 });
    try {
      await pdfService.processSavedVersionPdf();
      expect(mockPage.pdf.called).to.equal(false);
      expect(input.datastreams.addDatastream.called).to.equal(false);
      expect(update.lastCall.args[1].$set).to.deep.equal({ status: 'ready', fileId });
    } finally {
      access.restore();
    }
  });

  it('marks a job for a removed brand terminal', async () => {
    const { update, access } = mockSavedVersion();
    input.brandById = sinon.stub().returns(undefined);
    try {
      await pdfService.processSavedVersionPdf();
      expect(update.lastCall.args[1].$set.status).to.equal('failed');
      expect(mockPage.pdf.called).to.equal(false);
    } finally {
      access.restore();
    }
  });

  it('discards PDF bytes if the page represents a newer save', async () => {
    const { update, access } = mockSavedVersion();
    try {
      mockPage.$eval = sinon.stub().onFirstCall().resolves('2').onSecondCall().resolves('3');
      await pdfService.processSavedVersionPdf();
      expect(mockPage.pdf.calledOnce).to.equal(true);
      expect(input.datastreams.addDatastream.called).to.equal(false);
      expect(update.lastCall.args[1].$set.status).to.equal('superseded');
    } finally {
      access.restore();
    }
  });

  it('records a startAudit + completeAudit pair on successful PDF generation', async () => {
    const record = { metaMetadata: { brandId: 1 } };
    const options = {};

    const service: any = pdfService;
    await Effect.runPromise(service.attemptPDFGeneration('oid-success', record, options, { name: 'default' }, 1));

    expect(auditStub.startAudit.calledOnce).to.be.true;
    const [oid, action, opts] = auditStub.startAudit.getCall(0).args;
    expect(oid).to.equal('oid-success');
    expect(action).to.equal('generatePdf');
    expect(opts.integrationName).to.equal('pdf');
    expect(opts.triggeredBy).to.equal('createPDF');
    expect(opts.brandId).to.equal('1');
    expect(opts.requestSummary).to.deep.include({
      attempt: 1,
      url: 'http://localhost:1500/default/rdmp/record/view/oid-success',
      sourceUrlBase: '/default/rdmp/record/view',
      readinessStrategy: 'networkIdle',
    });

    expect(auditStub.completeAudit.calledOnce).to.be.true;
    expect(auditStub.failAudit.called).to.be.false;
    const [, completeDetails] = auditStub.completeAudit.getCall(0).args;
    expect(completeDetails.message).to.equal('PDF generated successfully.');
    expect(completeDetails.responseSummary).to.have.property('fileId');
    expect(String(completeDetails.responseSummary.fileId)).to.match(/oid-success.*\.pdf$/);
    expect(completeDetails.responseSummary.pdfBufferSize).to.be.greaterThan(0);
    expect(completeDetails.responseSummary.attempt).to.equal(1);
  });

  it('records duplicate suppression as a skipped audit outcome', async () => {
    const record = { metaMetadata: { brandId: 1 } };
    const options = {};
    const currentURL = 'http://localhost:1500/default/rdmp/record/view/oid-duplicate';
    const service: any = pdfService;

    service.processMap.add(currentURL);
    await Effect.runPromise(service.attemptPDFGeneration('oid-duplicate', record, options, { name: 'default' }, 1));

    expect(auditStub.startAudit.calledOnce).to.be.true;
    expect(auditStub.completeAudit.calledOnce).to.be.true;
    expect(auditStub.failAudit.called).to.be.false;
    expect(mockBrowser.newPage.called).to.be.false;

    const [, completeDetails] = auditStub.completeAudit.getCall(0).args;
    expect(completeDetails.message).to.equal(
      'PDF generation skipped because a duplicate request was already in progress.'
    );
    expect(completeDetails.responseSummary).to.deep.equal({
      outcome: 'duplicateSuppressed',
      attempt: 1,
    });
  });

  it('marks the parent audit as skipped when the initial attempt is a duplicate', async () => {
    const record = { metaMetadata: { brandId: 1 } };
    const options = {};
    const currentURL = 'http://localhost:1500/default/rdmp/record/view/oid-parent-duplicate';

    pdfService.processMap.add(currentURL);
    const observable = pdfService.createPDF('oid-parent-duplicate', record, options, {});
    await new Promise((resolve, reject) => {
      observable.subscribe({ next: resolve, error: reject });
    });

    let parentSkipped: any;
    await waitForAssertion(() => {
      parentSkipped = auditStub.completeAudit
        .getCalls()
        .find(
          (call: any) =>
            call.args[0]?.integrationAction === 'generatePdfTrigger' &&
            call.args[1]?.responseSummary?.finalStatus === 'skipped'
        );
      expect(parentSkipped).to.exist;
    });
    pdfService.processMap.delete(currentURL);

    expect(parentSkipped!.args[1].message).to.equal('PDF generation pipeline skipped.');
    expect(parentSkipped!.args[1].responseSummary).to.deep.equal({
      attemptsRun: 1,
      finalStatus: 'skipped',
    });
  });

  it('records a startAudit + failAudit pair when navigation fails', async () => {
    const record = { metaMetadata: { brandId: 1 } };
    const options = {};

    mockPage.goto.rejects(new Error('navigation kaboom'));

    const service: any = pdfService;
    const exit = await Effect.runPromiseExit(
      service.attemptPDFGeneration('oid-fail', record, options, { name: 'default' }, 1)
    );

    expect(exit._tag).to.equal('Failure');

    expect(auditStub.startAudit.calledOnce).to.be.true;
    expect(auditStub.completeAudit.called).to.be.false;
    expect(auditStub.failAudit.calledOnce).to.be.true;

    const [, failedError, failDetails] = auditStub.failAudit.getCall(0).args;
    expect(failedError._tag).to.equal('BrowserError');
    expect(failDetails.message).to.equal('PDF generation failed.');
    expect(failDetails.responseSummary).to.deep.include({
      errorTag: 'BrowserError',
      url: 'http://localhost:1500/default/rdmp/record/view/oid-fail',
      attempt: 1,
    });
    expect(failDetails.responseSummary.cause).to.equal('navigation kaboom');
  });

  it('records an audit failure for a login page that returns HTTP 200', async () => {
    const recordUrl = 'http://localhost:1500/default/rdmp/record/view/oid-login';
    const loginUrl = 'http://localhost:1500/default/rdmp/user/login';
    mockPage.goto.resolves(navigationResponse(loginUrl, 200, [recordUrl]));
    mockPage.url.returns(loginUrl);

    const exit = await Effect.runPromiseExit(
      pdfService.attemptPDFGeneration('oid-login', {}, {}, { name: 'default' }, 1)
    );

    expect(exit._tag).to.equal('Failure');
    expect(auditStub.failAudit.calledOnce).to.be.true;
    expect(auditStub.completeAudit.called).to.be.false;
    const [, error, details] = auditStub.failAudit.firstCall.args;
    expect(error._tag).to.equal('BrowserError');
    expect(details.responseSummary.cause).to.contain(loginUrl);
    expect(mockPage.pdf.called).to.be.false;
  });

  it('records an audit failure for a same-URL reload that returns HTTP 500', async () => {
    const recordUrl = 'http://localhost:1500/default/rdmp/record/view/oid-reload';
    mockPage.waitForNetworkIdle.callsFake(async () => {
      const request = navigationRequest(recordUrl, mockPage.mainFrame(), navigationResponse(recordUrl, 500));
      mockPage.on.withArgs('request').firstCall.args[1](request);
    });

    const exit = await Effect.runPromiseExit(
      pdfService.attemptPDFGeneration('oid-reload', {}, {}, { name: 'default' }, 1)
    );

    expect(exit._tag).to.equal('Failure');
    expect(auditStub.failAudit.calledOnce).to.be.true;
    expect(auditStub.completeAudit.called).to.be.false;
    const [, error, details] = auditStub.failAudit.firstCall.args;
    expect(error._tag).to.equal('BrowserError');
    expect(details.responseSummary.cause).to.equal('Record navigation returned HTTP 500');
    expect(mockPage.pdf.called).to.be.false;
    expect(input.stagingDisk().put.called).to.be.false;
    expect(input.datastreams.addDatastream.called).to.be.false;
  });

  it('records a child audit failure when readiness config validation fails', async () => {
    const record = { metaMetadata: { brandId: 1 } };
    const options = {
      readinessStrategy: 'selector',
      waitForSelector: '   ',
    };

    const service: any = pdfService;
    const exit = await Effect.runPromiseExit(
      service.attemptPDFGeneration('oid-invalid-readiness', record, options, { name: 'default' }, 1)
    );

    expect(exit._tag).to.equal('Failure');
    expect(auditStub.startAudit.calledOnce).to.be.true;
    expect(auditStub.completeAudit.called).to.be.false;
    expect(auditStub.failAudit.calledOnce).to.be.true;

    const [, failedError, failDetails] = auditStub.failAudit.getCall(0).args;
    expect(failedError._tag).to.equal('InvalidReadinessOptionError');
    expect(failDetails.message).to.equal('PDF generation failed.');
    expect(failDetails.responseSummary).to.deep.include({
      errorTag: 'InvalidReadinessOptionError',
      url: 'http://localhost:1500/default/rdmp/record/view/oid-invalid-readiness',
      attempt: 1,
    });
    expect(mockPage.goto.called).to.be.false;
  });

  it('marks the parent audit as failed when retries are exhausted with maxRetries set to zero', async () => {
    const record = { metaMetadata: { brandId: 1 } };
    const options = { maxRetries: 0, retryDelayMs: 1 };

    mockPage.goto.rejects(new Error('navigation kaboom'));

    const observable = pdfService.createPDF('oid-no-retries', record, options, {});
    await new Promise((resolve, reject) => {
      observable.subscribe({ next: resolve, error: reject });
    });

    let parentFailure: any;
    await waitForAssertion(() => {
      parentFailure = auditStub.failAudit
        .getCalls()
        .find((call: any) => call.args[0]?.integrationAction === 'generatePdfTrigger');
      expect(parentFailure).to.exist;
    });
    expect(parentFailure).to.exist;
    expect(parentFailure!.args[2].responseSummary.finalStatus).to.equal('failed');
    expect(parentFailure!.args[2].responseSummary.attemptsRun).to.equal(1);
    expect(
      auditStub.completeAudit
        .getCalls()
        .some(
          (call: any) =>
            call.args[1]?.message === 'PDF generation pipeline completed.' &&
            call.args[1]?.responseSummary?.finalStatus === 'failed'
        )
    ).to.be.false;
  });

  it('marks the parent audit as skipped when PDF generation is disabled by a missing token', async () => {
    const record = { metaMetadata: { brandId: 1 } };
    const options = { token: '' };

    const observable = pdfService.createPDF('oid-missing-token', record, options, {});
    await new Promise((resolve, reject) => {
      observable.subscribe({ next: resolve, error: reject });
    });

    let parentSkipped: any;
    await waitForAssertion(() => {
      parentSkipped = auditStub.completeAudit
        .getCalls()
        .find(
          (call: any) =>
            call.args[0]?.integrationAction === 'generatePdfTrigger' &&
            call.args[1]?.responseSummary?.finalStatus === 'skipped'
        );
      expect(parentSkipped).to.exist;
    });

    expect(parentSkipped!.args[1].message).to.equal('PDF generation pipeline skipped.');
    expect(parentSkipped!.args[1].responseSummary).to.deep.equal({
      attemptsRun: 1,
      finalStatus: 'skipped',
      errorTag: 'MissingTokenError',
    });
    expect(auditStub.failAudit.getCalls().some((call: any) => call.args[0]?.integrationAction === 'generatePdfTrigger'))
      .to.be.false;
  });

  it('inherits traceId and parentSpanId from a supplied parent context', async () => {
    const record = { metaMetadata: { brandId: 1 } };
    const options = {};
    const parentCtx = {
      redboxOid: 'oid-child',
      integrationName: 'pdf',
      integrationAction: 'generatePdfTrigger',
      traceId: 'trace-parent',
      spanId: 'span-parent',
      startedAt: new Date().toISOString(),
    };

    const service: any = pdfService;
    await Effect.runPromise(
      service.attemptPDFGeneration('oid-child', record, options, { name: 'default' }, 2, parentCtx)
    );

    expect(auditStub.startAudit.calledOnce).to.be.true;
    const [, , opts] = auditStub.startAudit.getCall(0).args;
    expect(opts.traceId).to.equal('trace-parent');
    expect(opts.parentSpanId).to.equal('span-parent');
    expect(opts.triggeredBy).to.equal('pdfRetry');
    expect(opts.requestSummary.attempt).to.equal(2);
  });

  it('emits a parent generatePdfTrigger audit and a child generatePdf audit on createPDF success', async () => {
    const record = { metaMetadata: { brandId: 1 } };
    const options = {};

    const observable = pdfService.createPDF('oid-parent-success', record, options, {});
    await new Promise((resolve, reject) => {
      observable.subscribe({ next: resolve, error: reject });
    });

    await waitForAssertion(() => {
      expect(auditStub.startAudit.callCount).to.equal(2);
      expect(auditStub.completeAudit.callCount).to.equal(2);
    });
    const [parentOid, parentAction, parentOpts] = auditStub.startAudit.getCall(0).args;
    const [childOid, childAction, childOpts] = auditStub.startAudit.getCall(1).args;

    expect(parentOid).to.equal('oid-parent-success');
    expect(parentAction).to.equal('generatePdfTrigger');
    expect(parentOpts.triggeredBy).to.equal('createPDF');
    expect(parentOpts.requestSummary).to.have.property('maxRetries');

    expect(childOid).to.equal('oid-parent-success');
    expect(childAction).to.equal('generatePdf');
    expect(childOpts.parentSpanId).to.equal('span-1');
    expect(childOpts.traceId).to.equal('trace-1');

    const finalParentResult = auditStub.completeAudit
      .getCalls()
      .find((call: any) => call.args[1]?.message === 'PDF generation pipeline completed.');
    expect(finalParentResult).to.exist;
    expect(finalParentResult!.args[1].responseSummary.finalStatus).to.equal('success');
    expect(finalParentResult!.args[1].responseSummary.attemptsRun).to.equal(1);
  });

  it('uses options.triggerSource for the parent triggeredBy when provided', async () => {
    const record = { metaMetadata: { brandId: 1 } };
    const options = { triggerSource: 'PDFService-CreatePDF-job' };

    const observable = pdfService.createPDF('oid-trigger-source', record, options, {});
    await new Promise((resolve, reject) => {
      observable.subscribe({ next: resolve, error: reject });
    });

    await waitForAssertion(() => {
      expect(auditStub.startAudit.called).to.be.true;
    });
    const [, , parentOpts] = auditStub.startAudit.getCall(0).args;
    expect(parentOpts.triggeredBy).to.equal('PDFService-CreatePDF-job');
  });

  it('records audit entries for each background retry under the same parent trace', async () => {
    const record = { metaMetadata: { brandId: 1 } };
    const options = { maxRetries: 1, retryDelayMs: 10 };

    mockPage.goto.onFirstCall().rejects(new Error('transient'));

    const observable = pdfService.createPDF('oid-retry', record, options, {});
    await new Promise((resolve, reject) => {
      observable.subscribe({ next: resolve, error: reject });
    });

    await waitForAssertion(() => {
      expect(auditStub.startAudit.callCount).to.equal(3);
      expect(auditStub.failAudit.callCount).to.equal(1);
      expect(auditStub.completeAudit.callCount).to.equal(2);
    }, 500);

    expect(auditStub.startAudit.getCall(0).args[1]).to.equal('generatePdfTrigger');
    expect(auditStub.startAudit.getCall(1).args[1]).to.equal('generatePdf');
    expect(auditStub.startAudit.getCall(2).args[1]).to.equal('generatePdf');

    // Both child attempts share the parent's traceId
    const parentTrace = auditStub.startAudit.getCall(0).returnValue.traceId;
    expect(auditStub.startAudit.getCall(1).args[2].traceId).to.equal(parentTrace);
    expect(auditStub.startAudit.getCall(2).args[2].traceId).to.equal(parentTrace);

    const parentFinal = auditStub.completeAudit
      .getCalls()
      .find((call: any) => call.args[1]?.message === 'PDF generation pipeline completed.');
    expect(parentFinal).to.exist;
    expect(parentFinal!.args[1].responseSummary.attemptsRun).to.equal(2);
    expect(parentFinal!.args[1].responseSummary.finalStatus).to.equal('success');
  });

  it('marks the parent audit as skipped when a retry attempt is a duplicate', async () => {
    const record = { metaMetadata: { brandId: 1 } };
    const options = { maxRetries: 1, retryDelayMs: 100 };
    const currentURL = 'http://localhost:1500/default/rdmp/record/view/oid-retry-duplicate';

    mockPage.goto.rejects(new Error('transient'));
    const observable = pdfService.createPDF('oid-retry-duplicate', record, options, {});
    await new Promise((resolve, reject) => {
      observable.subscribe({ next: resolve, error: reject });
    });

    await waitForAssertion(() => {
      expect(pdfService.retryTasks.size).to.equal(1);
    });
    pdfService.processMap.add(currentURL);

    let parentSkipped: any;
    await waitForAssertion(() => {
      parentSkipped = auditStub.completeAudit
        .getCalls()
        .find(
          (call: any) =>
            call.args[0]?.integrationAction === 'generatePdfTrigger' &&
            call.args[1]?.responseSummary?.finalStatus === 'skipped'
        );
      expect(parentSkipped).to.exist;
    });
    pdfService.processMap.delete(currentURL);

    expect(mockPage.goto.calledOnce).to.be.true;
    expect(parentSkipped!.args[1].responseSummary).to.deep.equal({
      attemptsRun: 2,
      finalStatus: 'skipped',
    });
  });

  it('fails the parent audit when a pending background retry is interrupted on shutdown', async () => {
    const record = { metaMetadata: { brandId: 1 } };
    const options = { maxRetries: 1, retryDelayMs: 500 };

    mockPage.goto.rejects(new Error('transient'));

    const observable = pdfService.createPDF('oid-shutdown-retry', record, options, {});
    await new Promise((resolve, reject) => {
      observable.subscribe({ next: resolve, error: reject });
    });

    await waitForAssertion(() => {
      expect(pdfService.retryTasks.size).to.equal(1);
    });

    await pdfService.shutdownPDFRetries();

    const parentFailure = auditStub.failAudit
      .getCalls()
      .find((call: any) => call.args[0]?.integrationAction === 'generatePdfTrigger');
    expect(parentFailure).to.exist;
    expect(parentFailure!.args[2].responseSummary).to.deep.equal({
      attemptsRun: 1,
      finalStatus: 'failed',
    });
    expect(mockPage.goto.calledOnce).to.be.true;
  });

  it('fails the child and parent audits when initial generation is interrupted on shutdown', async () => {
    const record = { metaMetadata: { brandId: 1 } };
    const options = {};
    let markNavigationStarted!: () => void;
    const navigationStarted = new Promise<void>((resolve) => {
      markNavigationStarted = resolve;
    });

    mockPage.goto.callsFake(() => {
      markNavigationStarted();
      return new Promise<never>(() => undefined);
    });

    const observable = pdfService.createPDF('oid-shutdown-initial', record, options, {});
    await new Promise((resolve, reject) => {
      observable.subscribe({ next: resolve, error: reject });
    });
    await navigationStarted;

    await pdfService.shutdownPDFRetries();

    expect(auditStub.startAudit.callCount).to.equal(2);
    expect(auditStub.completeAudit.called).to.be.false;
    expect(auditStub.failAudit.callCount).to.equal(2);

    const childFailure = auditStub.failAudit
      .getCalls()
      .find((call: any) => call.args[0]?.integrationAction === 'generatePdf');
    expect(childFailure).to.exist;
    expect(childFailure!.args[1].name).to.equal('PDFGenerationInterruptedError');
    expect(childFailure!.args[2]).to.deep.equal({
      message: 'PDF generation interrupted during service shutdown.',
      responseSummary: {
        errorTag: 'PDFGenerationInterruptedError',
        url: 'http://localhost:1500/default/rdmp/record/view/oid-shutdown-initial',
        attempt: 1,
      },
    });

    const parentFailure = auditStub.failAudit
      .getCalls()
      .find((call: any) => call.args[0]?.integrationAction === 'generatePdfTrigger');
    expect(parentFailure).to.exist;
    expect(parentFailure!.args[1].name).to.equal('PDFGenerationInterruptedError');
    expect(parentFailure!.args[2]).to.deep.equal({
      message: 'PDF generation pipeline failed.',
      responseSummary: {
        attemptsRun: 1,
        finalStatus: 'failed',
      },
    });
  });

  it('still generates a PDF when injected audit service is missing', async () => {
    input.audit = undefined;

    const record = { metaMetadata: { brandId: 1 } };
    const options = {};

    const service: any = pdfService;
    await Effect.runPromise(service.attemptPDFGeneration('oid-no-audit', record, options, { name: 'default' }, 1));

    // No throws, no audit calls, page.goto reached as normal
    expect(mockPage.goto.calledOnce).to.be.true;
    expect(auditStub.startAudit.called).to.be.false;
    expect(auditStub.completeAudit.called).to.be.false;
    expect(auditStub.failAudit.called).to.be.false;
  });

  it('still returns an Observable when the parent audit start throws', async () => {
    auditStub.startAudit.throws(new Error('audit start unavailable'));

    const record = { metaMetadata: { brandId: 1 } };
    const options = {};

    const observable = pdfService.createPDF('oid-parent-start-throws', record, options, {});
    await new Promise((resolve, reject) => {
      observable.subscribe({ next: resolve, error: reject });
    });

    await waitForAssertion(() => {
      expect(mockPage.goto.calledOnce).to.be.true;
      expect(auditStub.startAudit.called).to.be.true;
    });
  });

  it('still completes PDF generation when child audit completion throws', async () => {
    auditStub.completeAudit.throws(new Error('audit complete unavailable'));

    const record = { metaMetadata: { brandId: 1 } };
    const options = {};

    const service: any = pdfService;
    await Effect.runPromise(
      service.attemptPDFGeneration('oid-child-complete-throws', record, options, { name: 'default' }, 1)
    );

    expect(mockPage.goto.calledOnce).to.be.true;
    expect(auditStub.completeAudit.calledOnce).to.be.true;
  });

  it('preserves the original PDF failure when audit failure recording throws', async () => {
    auditStub.failAudit.throws(new Error('audit fail unavailable'));
    mockPage.goto.rejects(new Error('navigation kaboom'));

    const record = { metaMetadata: { brandId: 1 } };
    const options = {};

    const service: any = pdfService;
    const exit = await Effect.runPromiseExit(
      service.attemptPDFGeneration('oid-child-fail-throws', record, options, { name: 'default' }, 1)
    );

    expect(exit._tag).to.equal('Failure');
    if (exit._tag === 'Failure') {
      expect(Cause.squash(exit.cause)._tag).to.equal('BrowserError');
    }
    expect(auditStub.failAudit.calledOnce).to.be.true;
  });
});
