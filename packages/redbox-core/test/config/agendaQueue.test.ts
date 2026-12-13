import { runInNewContext } from 'node:vm';
import { PermanentAuditWriteError } from '../../src/services/record-audit/writer';
let expect: Chai.ExpectStatic;
import('chai').then(mod => (expect = mod.expect));
import { agendaQueue, BRANDING_TYPEFACE_RECONCILE_JOB_NAME } from '../../src/config/agendaQueue.config';

describe('Agenda queue branding typeface reconciliation', function () {
  it('registers the daily orphan reconciliation job exactly once', function () {
    expect(BRANDING_TYPEFACE_RECONCILE_JOB_NAME).to.equal('BrandingTypefaceService-ReconcileAssets');
    const names = Object.keys(agendaQueue.jobs).filter(name => name === BRANDING_TYPEFACE_RECONCILE_JOB_NAME);
    expect(names).to.have.lengthOf(1);
    const job = agendaQueue.jobs[BRANDING_TYPEFACE_RECONCILE_JOB_NAME];
    expect(job.fnName).to.equal('brandingtypefaceservice.reconcileAssets');
    expect(job.backend).to.equal('mongodb');
    expect(job.schedule?.method).to.equal('every');
    expect(job.schedule?.intervalOrSchedule).to.equal('1 day');
    expect(job.schedule?.opts?.skipImmediate).to.equal(true);
    expect(job.options?.concurrency).to.equal(1);
    expect(job.options?.lockLimit).to.equal(1);
    expect(job.options?.lockLifetime).to.be.a('number').greaterThan(0);
  });

  it('invokes the tested reconciliation service method', function () {
    const { Services } = require('../../src/services/BrandingTypefaceService');
    const service = new Services.BrandingTypeface();
    expect(service.reconcileAssets).to.be.a('function');
    const exported = service.exports();
    expect(exported.reconcileAssets).to.be.a('function');
  });

  it('has no in-process timeout cleanup in the service', async function () {
    const source = require('fs').readFileSync(
      require('path').join(__dirname, '..', '..', 'src', 'services', 'BrandingTypefaceService.ts'),
      'utf8'
    );
    expect(source).to.not.contain('setTimeout');
    expect(source).to.not.contain('setInterval');
  });
});

describe('Agenda record audit recovery backoff', function () {
  it('stops retries for permanent failures from a separately loaded worker module', function () {
    const original = new PermanentAuditWriteError('Invalid audit');
    const failure = runInNewContext('Object.assign(new Error(message), { name })', {
      message: original.message,
      name: original.name,
    });
    expect(failure).not.to.be.instanceOf(PermanentAuditWriteError);
    const backoff = agendaQueue.jobs['RecordsService-RecoverRecordAudit'].options!.backoff!;
    expect(backoff({ attempt: 1, error: failure, jobName: '', jobData: {} })).to.equal(null);
    expect(backoff({ attempt: 1, error: new Error('Mongo unavailable'), jobName: '', jobData: {} })).to.equal(1000);
    expect(backoff({ attempt: 100, error: new Error('Mongo unavailable'), jobName: '', jobData: {} })).to.equal(300000);
  });
});

describe('Agenda standalone defaults', function () {
  it('keeps nested host settings and generation overrides separate from offline jobs', function () {
    const { agendaQueueDefaultJobs, createAgendaJobs } = require('../../src/config/agendaQueueJobs');
    const { agendaQueueDefaultOptions } = require('../../src/config/agendaQueueDefaults');
    expect(Object.keys(agendaQueueDefaultJobs)).to.have.length(25);
    expect(agendaQueueDefaultOptions).not.to.equal(agendaQueue.options);
    for (const [name, job] of Object.entries(agendaQueue.jobs)) {
      const offline = agendaQueueDefaultJobs[name];
      expect(offline.fnName).to.equal(job.fnName);
      if (job.options) expect(offline.options).not.to.equal(job.options);
      if (job.schedule) expect(offline.schedule).not.to.equal(job.schedule);
    }
    const custom = createAgendaJobs({ concurrency: 8, lockLifetimeMs: 45000 });
    const generation = 'GenerationRunService-Execute';
    expect(custom[generation].options).to.deep.equal({ concurrency: 8, lockLimit: 8, lockLifetime: 45000 });
    expect(agendaQueueDefaultJobs[generation].options).to.deep.equal({ concurrency: 2, lockLimit: 2, lockLifetime: 120000 });
  });
});
