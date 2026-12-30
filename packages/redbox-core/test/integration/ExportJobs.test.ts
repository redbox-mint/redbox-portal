import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { of } from 'rxjs';
import * as sinon from 'sinon';
import { createSinonStubLogger } from '../logger.test.js';
import { PathRules } from '../../src/authorization/PathRules.js';
import { EXPORT_GENERATE_JOB_NAME } from '../../src/config/agendaQueueJobs.js';
import { BrandingModel } from '../../src/model/storage/BrandingModel.js';
import { RecordTypeModel } from '../../src/model/storage/RecordTypeModel.js';
import { RoleModel } from '../../src/model/storage/RoleModel.js';
import { UserModel } from '../../src/model/storage/UserModel.js';
import type { ExportJobs } from '../../src/persistence/exports/ExportJobs.js';
import { Exports, type ExportInputs } from '../../src/records/Exports.js';
import { Services as Storage } from '../../src/storage/StorageManager.js';
import connectionString = require('mongodb-connection-string-url');
import type { ExportJobModel } from '../../src/model/storage/ExportJobModel.js';
import { cleanupPersistence, initializePersistence } from '../../src/persistence/runtime.js';
import { ensureExportPersistenceIndexes } from '../../src/persistence/exports/preflight.js';
import { initializeExportPersistence, getExportJobs } from '../../src/persistence/exports/runtime.js';

for (const adapter of ['mongodb', 'postgresql']) {
  const url =
    adapter === 'mongodb' ? process.env.HTTP_PILOT_TEST_MONGO_URL : process.env.REDBOX_PRISMA_POSTGRESQL_TEST_URL;
  (url ? describe : describe.skip)(`Background export persistence (${adapter})`, function () {
    this.timeout(60_000);
    async function withJobs(work: (jobs: ExportJobs) => Promise<void>) {
      const connection = adapter === 'mongodb' ? new connectionString.default(url!) : new URL(url!);
      if (adapter === 'mongodb') connection.pathname = '/redbox_export_jobs_test';
      else assert.equal(connection.pathname, '/redbox_prisma_test');
      const app = {
        config: {
          datastores: {
            [adapter]: { url: connection.toString(), ...(adapter === 'postgresql' ? { groups: ['exports'] } : {}) },
          },
        },
        log: { warn() {} },
      };
      try {
        await initializePersistence(app);
        await ensureExportPersistenceIndexes(app);
        await initializeExportPersistence(app);
        await work(getExportJobs(app));
      } finally {
        await cleanupPersistence(app);
      }
    }

    it('isolates owners, claims once and visits every expired job while deleting earlier pages', async () => {
      await withJobs(async jobs => {
        const scope = { brandId: randomUUID(), portal: 'rdmp', requestedByUserId: randomUUID() };
        const row = (i: number): ExportJobModel => ({
          ...scope,
          jobId: scope.brandId + String(i).padStart(3, '0'),
          recordType: 'dataset',
          format: 'csv',
          modifiedBefore: null,
          modifiedAfter: null,
          status: 'queued',
          createdAt: 1000,
          enqueuedAt: i === 0 ? null : 1100,
          startedAt: null,
          completedAt: null,
          expiresAt: null,
          attemptId: null,
          heartbeatAt: null,
          deadlineAt: null,
          cleanupAfter: null,
          diskName: i === 0 ? 'exports' : 'archive',
          objectKey: null,
          byteLength: null,
          filename: 'records.csv',
          authorizationContext: null,
          errorCode: null,
          errorMessage: null,
          cleanedAt: null,
        });
        try {
          const first = row(0);
          await jobs.insert(first);
          await assert.rejects(jobs.insert(first));
          const key = { ...scope, jobId: first.jobId };
          assert.deepEqual(await jobs.findOne(key), first);
          assert.equal(await jobs.findOne({ ...key, requestedByUserId: 'another' }), null);
          const claims = await Promise.all(
            ['a', 'b'].map(attemptId =>
              jobs.updateOne({ ...key, status: 'queued' }, { status: 'running', attemptId, heartbeatAt: 1200 })
            )
          );
          assert.equal(claims.filter(Boolean).length, 1);
          const claim = claims.find(Boolean)!;
          assert.equal(claim.status, 'running');
          assert.equal(await jobs.updateOne({ ...key, attemptId: 'stale' }, { status: 'ready' }), null);
          await jobs.updateMany(
            { ...scope, status: 'running', $or: [{ heartbeatAt: { $lte: 1200 } }, { deadlineAt: { $lte: 1000 } }] },
            { status: 'failed' }
          );
          assert.equal((await jobs.findOne(key))?.status, 'failed');
          for (let i = 1; i <= 101; i++) await jobs.insert(row(i));
          assert.deepEqual(
            (await jobs.list({ ...scope, status: { $ne: 'deleted' } }, 2)).map(item => item.jobId),
            [row(101).jobId, row(100).jobId]
          );
          const disks = await jobs.distinctDiskNames();
          assert(disks.includes('archive') && disks.includes('exports'));
          await jobs.updateMany(
            { ...scope, status: 'queued', enqueuedAt: { $ne: null, $lte: 1100 } },
            { status: 'expired', cleanupAfter: 1500 }
          );
          const visited: string[] = [];
          for await (const job of jobs.cleanupCandidates({
            ...scope,
            status: { $in: ['expired', 'deleted'] },
            cleanedAt: null,
            cleanupAfter: { $lte: 1500 },
          })) {
            visited.push(job.jobId);
            await jobs.deleteMany({ ...scope, jobId: job.jobId });
          }
          assert.deepEqual(
            visited,
            Array.from({ length: 101 }, (_, i) => row(i + 1).jobId)
          );
          assert.equal((await jobs.list(scope, 20)).length, 1);
        } finally {
          await jobs.deleteMany(scope);
        }
      });
    });

    it('prepares private CSV bytes, checks current access and removes the expired artifact', async () => {
      await withJobs(async jobs => {
        const directory = await mkdtemp(join(tmpdir(), 'redbox-export-'));
        const brand = Object.assign(new BrandingModel(), { id: randomUUID(), name: 'default' });
        const role = Object.assign(new RoleModel(), { id: randomUUID(), name: 'Admin', branding: brand });
        const user = Object.assign(new UserModel(), { id: randomUUID(), username: 'owner', roles: [role] });
        const context = { brand, user, portal: 'rdmp' };
        try {
          const log = createSinonStubLogger(sinon);
          const disks = new Storage.StorageManager({
            config: {
              disks: {
                staging: { driver: 'fs', config: { root: join(directory, 'staging') } },
                primary: { driver: 'fs', config: { root: join(directory, 'primary') } },
                exports: { driver: 'fs', config: { root: join(directory, 'exports'), visibility: 'private' } },
              },
            },
            log,
          });
          await disks.initialize();
          const pathRules = new PathRules(async () => []);
          await pathRules.loadRules();
          const now = sinon.stub().resolves();
          const csv = '\uFEFF"title"\r\n"Waldenström"\r\n';
          let scans = 0;
          const input: ExportInputs = {
            config: { maxRecords: 20, background: { diskName: 'exports' } },
            accounts: { getEffectiveUser: id => of(id === user.id ? user : null) },
            types: { get: () => of(new RecordTypeModel()) },
            brandById: id => (id === brand.id ? brand : undefined),
            pathRules,
            jobs,
            disks,
            log,
            queue: { now },
            storage: {
              exportAllPlans(username, _roles, requestedBrand, format, _before, _after, type, checkActive) {
                scans++;
                assert.equal(username, user.username);
                assert.equal(requestedBrand, brand);
                assert.equal(format, 'csv');
                assert.equal(type, 'rdmp');
                assert(checkActive);
                return Readable.from(
                  (async function* () {
                    await checkActive();
                    yield csv;
                  })()
                );
              },
            },
          };
          const service = new Exports(input);
          const job = await service.createJob(context, { recType: 'rdmp', format: 'csv' }, 'records.csv');
          assert.equal(job.status, 'queued');
          assert(now.calledOnceWithExactly(EXPORT_GENERATE_JOB_NAME, { jobId: job.id }));
          assert.equal(scans, 0);
          await assert.rejects(service.openDownload(context, job.id), { status: 409, code: 'export-not-ready' });

          // Deliver the queued payload from two workers and read back through a fresh service instance.
          const delivery = { attrs: { data: { jobId: job.id } } };
          const worker = new Exports({ ...input, jobs });
          await Promise.all([service.generateCsvJob(delivery), worker.generateCsvJob(delivery)]);
          assert.equal(scans, 1);
          const ready = await worker.getJob(context, job.id);
          assert.equal(ready.status, 'ready');
          assert.equal(ready.byteLength, Buffer.byteLength(csv));
          const key = { jobId: job.id };
          const stored = await jobs.findOne(key);
          assert(stored?.objectKey && stored.attemptId);
          assert.equal(stored.objectKey, `exports/${job.id}/${stored.attemptId}.csv`);
          const disk = disks.disk(stored.diskName);
          assert(await disk.exists(stored.objectKey));
          assert.equal(await disks.primaryDisk().exists(stored.objectKey), false);
          const download = await worker.openDownload(context, job.id);
          assert.equal(download.filename, 'records.csv');
          assert.deepEqual(Buffer.concat(await download.stream.toArray()), Buffer.from(csv));

          user.roles = [
            role,
            Object.assign(new RoleModel(), { id: randomUUID(), name: 'Librarians', branding: brand }),
          ];
          await assert.rejects(service.openDownload(context, job.id), {
            status: 403,
            code: 'export-authorization-changed',
          });
          user.roles = [role];
          await jobs.updateOne({ ...key, status: 'ready' }, { expiresAt: Date.now() - 1 });
          await assert.rejects(service.openDownload(context, job.id), { status: 410, code: 'export-expired' });
          assert(await disk.exists(stored.objectKey));
          await service.maintenanceJob();
          assert.equal(await disk.exists(stored.objectKey), false);
          const expired = await jobs.findOne(key);
          assert.equal(expired?.status, 'expired');
          assert(expired.cleanedAt);
        } finally {
          try {
            await jobs.deleteMany({ brandId: brand.id });
          } finally {
            await rm(directory, { recursive: true, force: true });
          }
        }
      });
    });
  });
}
