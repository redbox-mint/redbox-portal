import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import { firstValueFrom } from 'rxjs';
import { Services } from '../../src/services/AsynchsService';
import { Services as Progress } from '../../src/progress/Asynchs';
import type { ProgressRepositories } from '../../src/persistence/progress/ProgressRepositories';
import { setupServiceTestGlobals, cleanupServiceTestGlobals, createMockSails } from './testHelper';

describe('AsynchsService', () => {
  const progress = {
    startProgress: sinon.stub(),
    reviseProgress: sinon.stub(),
    listProgress: sinon.stub(),
    removeProgress: sinon.stub(),
  };
  let service: Services.Asynchs;
  let acquire: sinon.SinonStub;
  beforeEach(() => {
    setupServiceTestGlobals(createMockSails());
    for (const method of Object.values(progress)) method.reset();
    const repositories: ProgressRepositories = {
      progress,
      workspaces: {
        registerWork: sinon.stub(),
        reviseStatus: sinon.stub(),
        listStatus: sinon.stub(),
        removeWork: sinon.stub(),
      },
    };
    acquire = sinon
      .stub(require('../../src/persistence/progress/runtime'), 'getProgressRepositories')
      .returns(repositories);
    service = new Services.Asynchs();
  });
  afterEach(() => {
    cleanupServiceTestGlobals();
    sinon.restore();
  });
  it('starts lazily and reuses one result for repeated subscriptions', async () => {
    const values = { name: 'test' };
    const row = { id: 'progress' };
    progress.startProgress.resolves(row);
    const observable = service.start(values);
    assert.equal(acquire.callCount, 0);
    assert.equal(progress.startProgress.callCount, 0);
    assert.deepEqual(await firstValueFrom(observable), row);
    assert.deepEqual(await firstValueFrom(observable), row);
    assert.equal(acquire.callCount, 1);
    assert.equal(progress.startProgress.callCount, 1);
    assert.equal(typeof progress.startProgress.firstCall.args[0].date_started, 'string');
  });
  it('retains supplied start date when completion is present', async () => {
    progress.startProgress.resolves({ id: 'progress' });
    await firstValueFrom(service.start({ date_started: '2023-01-01T12:00:00', date_completed: '2023-01-01T13:00:00' }));
    assert.equal(progress.startProgress.firstCall.args[0].date_started, '2023-01-01T12:00:00');
  });
  it('returns revision arrays and forwards criteria and values', async () => {
    const rows = [{ id: 'progress', status: 'running' }];
    progress.reviseProgress.resolves(rows);
    assert.deepEqual(await firstValueFrom(service.update({ id: 'progress' }, { status: 'running' })), rows);
    assert.deepEqual(progress.reviseProgress.firstCall.args, [{ id: 'progress' }, { status: 'running' }]);
  });
  it('finishes with a completion date and preserves supplied results', async () => {
    progress.reviseProgress.resolves([{ id: 'progress', status: 'finished' }]);
    await firstValueFrom(service.finish('progress', { metadata: { result: false } }));
    const [criteria, patch] = progress.reviseProgress.firstCall.args;
    assert.deepEqual(criteria, { id: 'progress' });
    assert.equal(patch.status, 'finished');
    assert.equal(typeof patch.date_completed, 'string');
    assert.deepEqual(patch.metadata, { result: false });
    await firstValueFrom(service.finish('progress'));
    assert.equal(progress.reviseProgress.callCount, 2);
  });
  it('returns reads and repository errors through its Observable', async () => {
    progress.listProgress.resolves([{ id: 'progress' }]);
    assert.deepEqual(await firstValueFrom(service.get({ status: 'running' })), [{ id: 'progress' }]);
    const failure = new Error('repository failure');
    progress.listProgress.rejects(failure);
    await assert.rejects(firstValueFrom(service.get({ id: 'progress' })), e => e === failure);
  });
  it('exports its existing service interface', () => {
    for (const name of ['start', 'update', 'finish', 'get'])
      assert.equal(typeof Reflect.get(service.exports(), name), 'function');
  });
});

describe('Injected progress service', () => {
  it('keeps cancelled, concurrent and repeated subscriptions on one write per owner and call', async () => {
    const create = () => {
      const reviseProgress = sinon.stub().resolves([]);
      const service = new Progress.Asynchs({ reviseProgress, startProgress: sinon.stub(), listProgress: sinon.stub() });
      return { service, reviseProgress };
    };
    const a = create(),
      b = create();
    const patch: Record<string, unknown> = { result: false };
    const work = a.service.finish('job', patch);
    assert.match(String(patch.date_completed), /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
    assert.equal(patch.status, 'finished');
    assert.equal(a.reviseProgress.callCount, 0);
    work.subscribe().unsubscribe();
    await Promise.all([firstValueFrom(work), firstValueFrom(work), firstValueFrom(b.service.finish('job'))]);
    await firstValueFrom(work);
    assert.equal(a.reviseProgress.callCount, 1);
    assert.equal(a.reviseProgress.firstCall.args[1], patch);
    assert.equal(b.reviseProgress.callCount, 1);
    await firstValueFrom(a.service.finish('job'));
    assert.equal(a.reviseProgress.callCount, 2);
  });

  it('shares synchronous failures without retrying on resubscription', async () => {
    const failure = new Error('unavailable');
    const startProgress = sinon.stub().throws(failure);
    const service = new Progress.Asynchs({ startProgress, reviseProgress: sinon.stub(), listProgress: sinon.stub() });
    const values = { date_started: 'old' };
    const work = service.start(values);
    assert.match(values.date_started, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/);
    for (let i = 0; i < 2; i++) await assert.rejects(firstValueFrom(work), reason => reason === failure);
    assert.equal(startProgress.callCount, 1);
  });
});
