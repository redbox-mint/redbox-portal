import * as sinon from 'sinon';
import { GenerationError } from '../../src/model/generation';
import { httpRecordPagesFixture } from '../helpers/httpRecordPagesFixture';

let expect: Chai.ExpectStatic;
before(async () => {
  expect = (await import('chai')).expect;
});

describe('Browser generation metadata compatibility', () => {
  let f: Awaited<ReturnType<typeof httpRecordPagesFixture>>;
  const create = '/default/portal/record/form/rdmp?apiVersion=2.0&edit=';
  const selected = create + 'true&generationRunId=selected';
  const session = { runId: 'selected' };
  const launches = [{ bindingKey: 'create' }];
  const service = () => ({
    resolveTargetSession: sinon.stub().resolves(session),
    resolveCreateLaunches: sinon.stub().resolves(launches),
    resolveActions: sinon.stub().resolves([]),
  });
  let generation: ReturnType<typeof service>;
  beforeEach(async () => {
    f = await httpRecordPagesFixture();
    generation = service();
    f.generation.service = generation;
  });
  afterEach(async () => {
    await f?.close();
    sinon.restore();
  });

  for (const run of ['selected', '%20selected%20']) {
    it('uses the trimmed target and the same actor for session and launches with ' + run, async () => {
      const result = await f.request(create + 'true&generationRunId=' + run);
      expect(result.status).to.equal(200);
      expect(result.body.meta).to.deep.include({
        generationEnabled: true, generationSession: session, generationLaunches: launches,
      });
      sinon.assert.calledOnce(generation.resolveTargetSession);
      const [actor, ...args] = generation.resolveTargetSession.firstCall.args;
      expect(args).to.deep.equal(['selected', 'rdmp', f.form.name]);
      sinon.assert.calledOnceWithExactly(generation.resolveCreateLaunches, actor, 'rdmp', f.form.name);
    });
  }

  it('keeps ordinary launches independent of target sessions', async () => {
    const result = await f.request(create + 'true');
    expect(result.status).to.equal(200);
    expect(result.body.meta.generationLaunches).to.deep.equal(launches);
    expect(result.body.meta).not.to.have.property('generationSession');
    sinon.assert.notCalled(generation.resolveTargetSession);
  });

  it('offers the selected session without launches for a read-only target', async () => {
    const result = await f.request(create + 'false&generationRunId=selected');
    expect(result.status).to.equal(200);
    expect(result.body.meta.generationSession).to.deep.equal(session);
    expect(result.body.meta).not.to.have.property('generationLaunches');
    sinon.assert.notCalled(generation.resolveCreateLaunches);
  });

  for (const failure of ['absent', 'launch', 'edit', 'view']) {
    it('delivers an ordinary form without optional controls on ' + failure, async () => {
      const warn = sinon.spy();
      Object.assign(f.delivery, { warn });
      const stored = failure === 'edit' || failure === 'view';
      if (failure === 'absent') delete f.generation.service;
      if (failure === 'launch') generation.resolveCreateLaunches.rejects(new Error('private failure'));
      if (stored) generation.resolveActions.rejects(new GenerationError('GENERATION_SOURCE_FORBIDDEN', 'private failure'));
      const result = await f.request(stored
        ? '/default/portal/record/form/auto/oid-1?apiVersion=2.0&edit=' + (failure === 'edit')
        : create + 'true');
      expect(result.status).to.equal(200);
      expect(result.body.data).to.deep.equal(f.form.configuration);
      expect(result.body.meta.generationEnabled).to.equal(false);
      for (const key of ['runtimeActions', 'generationLaunches', 'generationSession'])
        expect(result.body.meta).not.to.have.property(key);
      expect(result.text).not.to.contain('private failure');
      if (failure === 'absent') sinon.assert.notCalled(warn);
      else sinon.assert.calledOnceWithExactly(warn, 'Generation controls unavailable');
      if (stored) sinon.assert.calledOnce(generation.resolveActions);
      if (failure === 'launch') sinon.assert.calledOnce(generation.resolveCreateLaunches);
    });
  }

  for (const failure of ['target', 'launch']) {
    it('withholds partial explicit sessions after a ' + failure + ' failure', async () => {
      const lookup = failure === 'target' ? generation.resolveTargetSession : generation.resolveCreateLaunches;
      lookup.rejects(new Error('private failure'));
      const result = await f.request(selected);
      sinon.assert.calledOnce(generation.resolveTargetSession);
      expect(generation.resolveCreateLaunches.callCount).to.equal(failure === 'target' ? 0 : 1);
      expect(result.status).to.equal(500);
      expect(result.body).not.to.have.property('data');
      expect(result.body.meta).to.deep.equal({});
      expect(result.text).not.to.contain('private failure');
    });
  }
});
