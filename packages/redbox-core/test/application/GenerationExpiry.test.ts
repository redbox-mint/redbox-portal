import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import { ApplicationRuntime } from '../../src/application/Application';
import { portalGenerationExpiry } from '../../src/application/portal/generationExpiry';
import { definePersistenceGroup } from '../../src/persistence/groupRuntime';
import { persistenceStatus } from '../../src/persistence/runtime';
import type { GenerationOwner } from '../../src/persistence/generation-run/runtime';

function fixture(enabled = false) {
  const owner = { config: { generation: { enabled } }, log: { warn: sinon.stub() } };
  const repo = { expired: sinon.stub().resolves([]), settle: sinon.stub().resolves(null), repairRetention: sinon.stub().resolves() };
  const created = sinon.stub().resolves(repo);
  const group = definePersistenceGroup<typeof repo, GenerationOwner>('generation-run', created);
  const expiry = portalGenerationExpiry(owner);
  const activate = sinon.stub().resolves();
  const app = new ApplicationRuntime(owner, [{
    name: 'queue',
    create: () => ({ initialize: async () => {}, activate, close: async () => {} }),
  }], {
    preparePersistence: () => group.initializeOwned(owner),
    postBootstrap: [{ name: 'generation-retention', run: expiry.bootstrap }],
  });
  return { owner, repo, app, created, activate, deliver: expiry.jobs['generationrunservice.expireAbandonedRuns'] };
}

describe('portal generation expiry', () => {
  const apps: ApplicationRuntime[] = [];
  function create(enabled = false) {
    const f = fixture(enabled);
    apps.push(f.app);
    return f;
  }
  afterEach(async () => {
    for (const app of apps.splice(0)) await app.stop();
  });

  it('isolates owners and awaits enabled retention repair before activation', async () => {
    const first = create(true);
    const second = create();
    assert.equal(first.created.callCount, 0);
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    first.repo.repairRetention.callsFake(() => { started.resolve(); return release.promise; });
    const ready = first.app.initialize().then(() => first.app.activate());
    await started.promise;
    assert.equal(first.activate.callCount, 0);
    release.resolve();
    await ready;
    await second.app.initialize();
    assert.equal(first.created.firstCall.args[0], first.owner);
    assert.equal(first.activate.callCount, 1);
    assert.equal(second.repo.repairRetention.callCount, 0);
    await second.deliver();
    assert.equal(second.repo.expired.callCount, 1);
    assert.equal(first.repo.expired.callCount, 0);
  });

  it('settles disabled work with one cutoff, exact snapshots and no retry after lost races', async () => {
    const { app, repo, deliver } = create();
    await app.initialize();
    const commit = { status: 'committing', commitLeaseExpiresAt: new Date(0).toISOString() };
    const live = { status: 'committing', commitLeaseExpiresAt: '2999-01-01T00:00:00.000Z' };
    const invalid = { status: 'committing', commitLeaseExpiresAt: 'bad' };
    const running = { status: 'running' }, validating = { status: 'validating' };
    const cancel = { status: 'cancelRequested' }, queued = { status: 'queued' };
    const renewed = { status: 'committing' };
    const released = { status: 'completed', attemptCount: 3 }, failed = { status: 'failed', attemptCount: 7 };
    repo.expired.resolves([live, invalid, commit, running, validating, renewed, cancel, queued]);
    repo.settle.onCall(0).resolves(released);
    repo.settle.onCall(2).resolves(failed);
    await deliver();
    const cutoff = repo.expired.firstCall.args[0];
    assert.equal(new Date(cutoff).toISOString(), cutoff);
    assert.deepEqual(repo.settle.args, [
      [commit, cutoff, 'completed'], [released, cutoff, 'expired'],
      [running, cutoff, 'failed'], [failed, cutoff, 'expired'],
      [validating, cutoff, 'failed'], [renewed, cutoff, 'completed'],
      [cancel, cutoff, 'cancelled'], [queued, cutoff, 'expired'],
    ]);
    assert.equal(repo.settle.args[1][0], released);
    assert.equal(repo.settle.args[3][0], failed);
  });

  it('drains the second write during shutdown and rejects late deliveries', async () => {
    const { app, repo, owner, deliver } = create();
    await app.initialize();
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    repo.expired.resolves([{ status: 'running' }]);
    repo.settle.onCall(0).callsFake(async () => {
      started.resolve();
      await release.promise;
      return { status: 'failed' };
    });
    const pending = deliver();
    await started.promise;
    const closing = app.stop();
    await new Promise(resolve => setImmediate(resolve));
    assert(persistenceStatus(owner).operations > 0);
    await assert.rejects(deliver(), /Generation maintenance failed/);
    release.resolve();
    await pending;
    await closing;
    assert.equal(repo.expired.callCount, 1);
    assert.equal(repo.settle.callCount, 2);
    assert.equal(persistenceStatus(owner).operations, 0);
  });

  it('rolls back readiness when retention repair fails', async () => {
    const { app, repo, owner, activate } = create(true);
    repo.repairRetention.rejects(new Error('private-driver'));
    await assert.rejects(app.initialize(), (error: Error) => !error.stack?.includes('private-driver'));
    assert.equal(activate.callCount, 0);
    assert.equal(persistenceStatus(owner).ready, false);
    assert.equal(persistenceStatus(owner).operations, 0);
  });

  it('rejects delivery without retaining driver details or causes', async () => {
    const { app, repo, owner, deliver } = create();
    await app.initialize();
    repo.expired.rejects(new Error('private-driver'));
    await assert.rejects(deliver(), (error: Error) =>
      error.message === 'Generation maintenance failed' && !error.cause && !error.stack?.includes('private-driver'));
    assert.equal(owner.log.warn.callCount, 0);
  });
});
