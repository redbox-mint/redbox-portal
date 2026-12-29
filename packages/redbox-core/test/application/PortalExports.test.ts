import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import * as sinon from 'sinon';
import { of } from 'rxjs';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { portalExports } from '../../src/application/portal/exports';
import { ExportServiceError, EXPORT_HEARTBEAT_MS } from '../../src/exports/BackgroundExports';
import { ExportServiceError as AdapterError } from '../../src/services/ExportService';
import { BrandingModel } from '../../src/model/storage/BrandingModel';
import { UserModel } from '../../src/model/storage/UserModel';
import { RoleModel } from '../../src/model/storage/RoleModel';
import type { ExportJobModel } from '../../src/model/storage/ExportJobModel';
import * as persistence from '../../src/persistence/export-job/runtime';
import { cleanupPersistence, initializeOwnedPersistence, persistenceStatus, quiescePersistence } from '../../src/persistence/runtime';
import type { AgendaJobHandler } from '../../src/queues/AgendaQueue';

function fixture() {
  const owner = { config: {}, log: nothingLogger };
  initializeOwnedPersistence(owner);
  const brand = Object.assign(new BrandingModel(), { id: 'brand', name: 'default' });
  const role = Object.assign(new RoleModel(), { id: 'role', name: 'Librarians', branding: brand });
  const user = Object.assign(new UserModel(), { id: 'user', username: 'reader', roles: [role] });
  const context = { brand, user, portal: 'catalogue' };
  let row: ExportJobModel;
  const repository = {
    create: sinon.stub().callsFake((job: ExportJobModel) => { row = job; }),
    acknowledge: sinon.stub().resolves(), recent: sinon.stub().resolves([]),
    claim: sinon.stub().callsFake((_id, attemptId, _now, _deadline, objectKey) =>
      Object.assign(row, { attemptId, objectKey, status: 'running' })),
    attempt: sinon.stub().callsFake((_id, _attempt, status) => !status || row.status === status ? row : null),
    cancel: sinon.stub().callsFake(() => Object.assign(row, { status: 'cancelled' })),
    fail: sinon.stub().resolves(), markCleaned: sinon.stub().resolves(), renew: sinon.stub().resolves(false),
    publish: sinon.stub().resolves(false), expire: sinon.stub().resolves(), visitCleanup: sinon.stub().resolves(),
    prune: sinon.stub().resolves(), disks: sinon.stub().resolves([]), owned: sinon.stub().callsFake(() => row),
  };
  const resolve = sinon.stub(persistence, 'getExportJobRepository').returns(repository as unknown as ReturnType<typeof persistence.getExportJobRepository>);
  const disk = {
    putStream: sinon.stub().resolves(), getMetaData: sinon.stub().resolves({ contentLength: 1 }),
    exists: sinon.stub().resolves(true), delete: sinon.stub().resolves(), listAll: sinon.stub().resolves({ objects: [] }),
    getStream: sinon.stub().resolves(Readable.from(['x'])),
  };
  const disks = { bootstrap: sinon.stub().resolves(), disk: sinon.stub().returns(disk),
    getDiskConfig: sinon.stub().returns({ config: { visibility: 'private' } }) };
  const now = sinon.stub().resolves();
  const produce = sinon.stub().callsFake(() => Readable.from(['x']));
  const pathRules = { getRulesFromPath: sinon.stub().returns(null), canRead: sinon.stub().returns(false) };
  const data = {
    users: { get: () => ({ getUserWithId: () => of(user), getEffectiveUser: () => of(user) }) },
    reference: { branding: { get: () => ({ getBrandById: () => brand }) }, pathRules,
      types: { get: () => ({ get: () => of({}) }) } },
    disks: { get: () => disks }, queue: { get: () => ({ now }) }, records: { get: () => ({ exportAllPlans: produce }) },
  };
  const background = { diskName: 'private' };
  const { service, jobs } = portalExports(owner, { record: { export: { background } } } as Parameters<typeof portalExports>[1],
    data as unknown as Parameters<typeof portalExports>[2]);
  const create = () => service.createJob(context, { format: 'csv', recType: 'rdmp' }, 'records.csv');
  const touch = sinon.stub().resolves();
  const delivery = () => ({ attrs: { data: { jobId: row.jobId } }, touch }) as unknown as Parameters<AgendaJobHandler>[0];
  return { owner, context, role, repository, resolve, disk, disks, now, produce, pathRules, background, service, jobs,
    create, touch, delivery, row: () => row };
}

describe('portal background exports', () => {
  afterEach(() => sinon.restore());

  it('uses the effective brand role, path rules, owner and portal for creation and cancellation', async () => {
    const f = fixture();
    assert.equal(AdapterError, ExportServiceError);
    await f.service.init();
    assert.equal(f.disks.disk.called, false);
    const dto = await f.create();
    assert.deepEqual(f.now.firstCall.args, ['ExportService-GenerateCsv', { jobId: dto.id }]);
    assert.ok(f.resolve.alwaysCalledWithExactly(f.owner));
    await f.service.listJobs(f.context);
    assert.deepEqual(f.repository.recent.firstCall.args[0], { brandId: 'brand', portal: 'catalogue', requestedByUserId: 'user' });
    await assert.rejects(f.service.cancelJob(f.context, dto.id), { status: 403 });
    f.pathRules.getRulesFromPath.returns([{}]);
    await assert.rejects(f.create(), { status: 403 });
    f.pathRules.canRead.returns(true);
    f.role.name = 'Admin';
    f.disks.getDiskConfig.throws(new Error('private details'));
    await assert.rejects(f.create(), { code: 'export-storage-unavailable' });
    assert.equal((await f.service.cancelJob(f.context, dto.id)).status, 'cancelled');
    await cleanupPersistence(f.owner);
  });

  it('returns on cancellation but drains late upload cleanup and a blocked heartbeat before releasing ownership', async () => {
    const clock = sinon.useFakeTimers();
    const f = fixture();
    f.role.name = 'Admin';
    const dto = await f.create();
    const write = Promise.withResolvers<void>();
    const heartbeat = Promise.withResolvers<void>();
    f.disk.putStream.returns(write.promise);
    f.touch.returns(heartbeat.promise);
    const delivery = f.delivery();
    const running = f.jobs['exportservice.generateCsvJob'](delivery);
    await clock.tickAsync(EXPORT_HEARTBEAT_MS);
    assert.equal(f.touch.firstCall.thisValue, delivery);
    assert.equal(typeof f.produce.firstCall.args[7], 'function');
    await f.service.cancelJob(f.context, dto.id);
    await clock.tickAsync(1000);
    await running;
    quiescePersistence(f.owner);
    await assert.rejects(f.jobs['exportservice.maintenanceJob'](delivery));
    let closed = false;
    const closing = cleanupPersistence(f.owner).then(() => { closed = true; });
    await clock.tickAsync(0);
    assert.equal(closed, false);
    write.resolve();
    await clock.tickAsync(0);
    assert.equal(f.repository.publish.called, false);
    assert.ok(f.disk.delete.calledOnceWithExactly(f.row().objectKey));
    assert.equal(closed, false);
    heartbeat.resolve();
    await closing;
    assert.equal(persistenceStatus(f.owner).operations, 0);
  });

  it('protects a winning publication and rechecks access while opening the download', async () => {
    const f = fixture();
    const dto = await f.create();
    f.repository.publish.callsFake((...args) => {
      Object.assign(f.row(), { status: 'ready', byteLength: 1, authorizationContext: args[6] });
      throw new Error('lost acknowledgement');
    });
    await f.jobs['exportservice.generateCsvJob'](f.delivery());
    assert.equal(f.disk.delete.called, false);
    f.disk.getStream.callsFake(async () => {
      f.role.name = 'Admin';
      return Readable.from(['x']);
    });
    await assert.rejects(f.service.openDownload(f.context, dto.id), { code: 'export-authorization-changed' });
    await cleanupPersistence(f.owner);
  });

  it('awaits maintenance and propagates failure without running later phases', async () => {
    const f = fixture();
    await f.create();
    const gate = Promise.withResolvers<void>();
    f.repository.expire.returns(gate.promise);
    const pending = f.jobs['exportservice.maintenanceJob'](f.delivery());
    assert.equal(f.repository.expire.calledOnce, true);
    gate.reject(new Error('expiry failed'));
    await assert.rejects(pending, { message: 'Background export worker failed.' });
    assert.equal(f.repository.prune.called, false);
    await cleanupPersistence(f.owner);
  });
});

describe('export worker privacy and failure ownership', () => {
  afterEach(() => sinon.restore());

  function safeFailure(error: unknown) {
    assert.ok(error instanceof Error);
    assert.equal(error.message, 'Background export worker failed.');
    assert.equal('cause' in error, false);
    assert.deepEqual(Object.keys(error), []);
    assert.doesNotMatch(String(error.stack), /private-sentinel/);
    return true;
  }

  it('keeps claim and expiry errors inside the domain while both deliveries reject safely', async () => {
    const f = fixture();
    await f.create();
    const backend = new Error('private-sentinel', { cause: 'private-sentinel' });
    f.repository.claim.rejects(backend);
    f.repository.expire.rejects(backend);
    const delivery = f.delivery();
    await assert.rejects(f.service.maintenanceJob(), error => error === backend);
    await assert.rejects(f.jobs['exportservice.maintenanceJob'](delivery), safeFailure);
    await assert.rejects(f.jobs['exportservice.generateCsvJob'](delivery), safeFailure);
    assert.equal(f.repository.prune.called, false);
    assert.equal(f.produce.called, false);
    await cleanupPersistence(f.owner);
  });

  it('uses admitted retention when the disk disappears and an async warning rejects during enqueue', async () => {
    const f = fixture();
    const warn = sinon.stub().rejects(new Error('private-sentinel'));
    f.owner.log = { ...f.owner.log, warn };
    f.now.callsFake(async () => {
      f.disks.getDiskConfig.throws(new Error('private-sentinel'));
      throw new Error('private-sentinel');
    });
    await assert.rejects(f.create(), { code: 'export-enqueue-failed' });
    assert.ok(warn.calledOnce);
    const [, target, now, expiry, , code] = f.repository.fail.firstCall.args;
    assert.deepEqual(target, { status: 'queued' });
    assert.equal(expiry - now, 86400000);
    assert.equal(code, 'export-enqueue-failed');
    await cleanupPersistence(f.owner);
  });

  it('drains late cleanup despite a throwing warning and failed failure recording, without touching a newer attempt', async () => {
    const clock = sinon.useFakeTimers();
    const f = fixture();
    const warn = sinon.stub().throws(new Error('private-sentinel'));
    f.owner.log = { ...f.owner.log, warn };
    f.role.name = 'Admin';
    const dto = await f.create();
    const write = Promise.withResolvers<void>();
    const deletion = Promise.withResolvers<void>();
    f.disk.putStream.returns(write.promise);
    f.disk.delete.returns(deletion.promise);
    f.repository.fail.rejects(new Error('private-sentinel'));
    const running = f.jobs['exportservice.generateCsvJob'](f.delivery());
    const rejected = assert.rejects(running, safeFailure);
    await clock.tickAsync(0);
    const { attemptId, objectKey } = f.row();
    await f.service.cancelJob(f.context, dto.id);
    f.disks.getDiskConfig.throws(new Error('private-sentinel'));
    await clock.tickAsync(1000);
    await rejected;
    assert.ok(warn.calledOnce);
    assert.ok(f.repository.fail.calledOnce);
    const [, target, now, expiry] = f.repository.fail.firstCall.args;
    assert.deepEqual(target, { status: 'running', attemptId });
    assert.equal(expiry - now, 86400000);
    f.disks.getDiskConfig.resetBehavior();
    f.disks.getDiskConfig.returns({ config: { visibility: 'private' } });
    const newer = { ...f.row(), status: 'ready', attemptId: 'newer', objectKey: 'exports/newer.csv' };
    f.repository.attempt.callsFake((_id, attempt) => attempt === newer.attemptId ? newer : null);
    let closed = false;
    const closing = cleanupPersistence(f.owner).then(() => { closed = true; });
    await clock.tickAsync(0);
    assert.equal(closed, false);
    write.resolve();
    await clock.tickAsync(0);
    assert.equal(closed, false);
    assert.ok(f.disk.delete.calledOnceWithExactly(objectKey));
    assert.equal(f.repository.publish.called, false);
    deletion.resolve();
    await closing;
    assert.equal(f.repository.markCleaned.firstCall.args[1], attemptId);
    assert.equal(persistenceStatus(f.owner).operations, 0);
  });

  it('does not leak a rejected asynchronous warning after a late cleanup lookup fails', async () => {
    const clock = sinon.useFakeTimers();
    const f = fixture();
    const warn = sinon.stub().rejects(new Error('private-sentinel'));
    f.owner.log = { ...f.owner.log, warn };
    f.role.name = 'Admin';
    const dto = await f.create();
    const write = Promise.withResolvers<void>();
    f.disk.putStream.returns(write.promise);
    const running = f.jobs['exportservice.generateCsvJob'](f.delivery());
    await clock.tickAsync(0);
    await f.service.cancelJob(f.context, dto.id);
    await clock.tickAsync(1000);
    await running;
    f.repository.attempt.rejects(new Error('private-sentinel'));
    write.resolve();
    await clock.tickAsync(0);
    await cleanupPersistence(f.owner);
    assert.ok(warn.calledTwice);
    assert.equal(f.repository.fail.calledOnce, true);
    assert.equal(f.repository.publish.called, false);
  });
});

describe('export source ownership before download handoff', () => {
  afterEach(() => sinon.restore());

  async function ready() {
    const f = fixture();
    const dto = await f.create();
    f.repository.publish.callsFake((...args) => {
      Object.assign(f.row(), { status: 'ready', byteLength: 1, authorizationContext: args[6] });
      return true;
    });
    await f.jobs['exportservice.generateCsvJob'](f.delivery());
    assert.equal(f.row().status, 'ready');
    return { ...f, id: dto.id };
  }

  it('waits for a silent delayed destroy error and preserves the post-open access rejection', async () => {
    const f = await ready();
    const destroying = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const read = sinon.spy();
    const source = new Readable({
      emitClose: false,
      read,
      destroy(_error, done) {
        destroying.resolve();
        void release.promise.then(() => done(new Error('private-cleanup-sentinel')));
      },
    });
    const destroy = sinon.spy(source, 'destroy');
    f.disk.getStream.callsFake(async () => {
      f.role.name = 'Admin';
      return source;
    });
    let settled = false;
    const opening = f.service.openDownload(f.context, f.id).finally(() => { settled = true; });
    const rejected = assert.rejects(opening, error => {
      assert.ok(error instanceof ExportServiceError);
      assert.equal(error.status, 403);
      assert.equal(error.code, 'export-authorization-changed');
      assert.doesNotMatch(String(error.stack) + JSON.stringify(error), /private-cleanup-sentinel/);
      assert.equal('cause' in error, false);
      return true;
    });
    await destroying.promise;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(settled, false);
    assert.equal(read.called, false);
    assert.ok(source.listenerCount('error') > 0);
    release.resolve();
    await rejected;
    assert.equal(source.closed, true);
    assert.equal(destroy.calledOnce, true);
    assert.equal(source.listenerCount('error'), 0);
    await cleanupPersistence(f.owner);
  });

  it('keeps the deletion code through a synchronous cleanup error without advancing the timeout clock', async () => {
    const f = await ready();
    sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const source = new Readable({
      read() { assert.fail('A rejected download must not be consumed'); },
      destroy(_error, done) { done(new Error('private-cleanup-sentinel')); },
    });
    const destroy = sinon.spy(source, 'destroy');
    f.disk.getStream.callsFake(async () => {
      f.row().status = 'deleted';
      return source;
    });
    await assert.rejects(f.service.openDownload(f.context, f.id), { status: 404, code: 'export-not-found' });
    assert.ok(destroy.calledOnce);
    assert.equal(source.listenerCount('error'), 0);
    await cleanupPersistence(f.owner);
  });

  it('hands an authorized untouched stream to the caller and removes only its own observer', async () => {
    const f = await ready();
    const source = Readable.from(['x']);
    const observer = sinon.spy();
    source.on('error', observer);
    f.disk.getStream.resolves(source);
    const artifact = await f.service.openDownload(f.context, f.id);
    assert.equal(artifact.stream, source);
    assert.equal(source.destroyed, false);
    assert.equal(source.readableDidRead, false);
    assert.deepEqual(source.listeners('error'), [observer]);
    const chunks = [];
    for await (const value of artifact.stream) chunks.push(value);
    assert.deepEqual(chunks, ['x']);
    assert.equal(observer.called, false);
    await cleanupPersistence(f.owner);
  });
});
