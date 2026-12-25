import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sinon from 'sinon';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import type { Job } from 'agenda';
import { createPortalApplication } from '../../src/application/portal/application';
import { Services } from '../../src/branding/BrandingTypeface';
import { brandingInput } from '../helpers/brandingInputs';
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

  it('invokes and awaits reconciliation on the registering portal only', async function () {
    const directory = await mkdtemp(join(tmpdir(), 'agenda-typeface-'));
    const sandbox = sinon.createSandbox();
    try {
      // Resolve the production job table without starting persistence or processors.
      const installed = join(directory, 'node_modules/test-storage');
      await mkdir(installed, { recursive: true });
      await writeFile(join(directory, 'package.json'), JSON.stringify({ dependencies: { 'test-storage': '1.0.0' } }));
      await writeFile(join(installed, 'package.json'), JSON.stringify({ main: 'index.cjs', redbox: { extension: '.' } }));
      await writeFile(join(installed, 'index.cjs'), `
        exports.registerRedboxExtension = () => ({
          apiVersion: 1, modules: [{ name: 'storage', create() { throw Error('Must not initialize'); } }]
        });
        exports.inspectPrismaStagedStorage = exports.ensurePrismaStagedStorageIndexes = async () => [];
      `);

      async function fixture() {
        const portal = await createPortalApplication({
          appPath: directory,
          log: nothingLogger,
          env: { REDBOX_SESSION_SECRET: 'typeface-reconciliation-test-secret-at-least-32' },
        });
        const listAll = sandbox.stub().resolves({ objects: [] });
        const input = brandingInput(portal.owner, { listAll });
        const service = new Services.BrandingTypeface({
          ...input,
          repository: { ...input.repository, listBrands: async () => [], listHistories: async () => [] },
        });
        const reconcile = sandbox.spy(service, 'reconcileAssets');
        const resolve = sandbox.stub(portal.data.reference.typeface, 'get').returns(service);
        const job = portal.config.agendaQueue.jobs[BRANDING_TYPEFACE_RECONCILE_JOB_NAME];
        assert.equal(job.fnName, agendaQueue.jobs[BRANDING_TYPEFACE_RECONCILE_JOB_NAME].fnName);
        const run = portal.jobs[job.fnName];
        assert.equal(typeof run, 'function');
        return { run, resolve, reconcile, listAll };
      }

      const first = await fixture();
      const second = await fixture();
      const delivery = { attrs: { name: BRANDING_TYPEFACE_RECONCILE_JOB_NAME } } as Job;
      await first.run(delivery);
      sinon.assert.calledOnce(first.resolve);
      sinon.assert.calledOnceWithExactly(first.reconcile);
      sinon.assert.calledOnceWithExactly(first.listAll, 'branding-fonts/', { recursive: true });
      sinon.assert.notCalled(second.resolve);
      sinon.assert.notCalled(second.reconcile);
      const failure = new Error('typeface listing failed');
      second.listAll.rejects(failure);
      await assert.rejects(second.run(delivery), error => error === failure);
      sinon.assert.calledOnce(second.resolve);
      sinon.assert.calledOnceWithExactly(second.reconcile);
      sinon.assert.calledOnce(second.listAll);
      sinon.assert.calledOnce(first.reconcile);
    } finally {
      sandbox.restore();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('has no in-process timeout cleanup in the service', async function () {
    const source = require('fs').readFileSync(
      require('path').join(__dirname, '..', '..', 'src', 'branding', 'BrandingTypeface.ts'),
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
